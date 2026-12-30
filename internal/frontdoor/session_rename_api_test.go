package frontdoor

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func TestWorkspaceStoreRenameSessionUpdatesRolesSkipsCollisionsAndRollsBackOnFault(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := newWorkspaceStore(filepath.Join(dir, "workspaces.json"))
	if err != nil {
		t.Fatal(err)
	}
	wsOne, err := store.create("Alpha", WorkspaceNode{
		Kind:      "split",
		Direction: "row",
		Weights:   []int{50, 50},
		Children: []WorkspaceNode{
			{Kind: "leaf", Session: &WorkspaceSession{Realm: "local", Server: "default", Name: "worker-old"}, OnMissing: "offer", Role: "reviewer"},
			{Kind: "leaf", Session: &WorkspaceSession{Realm: "local", Server: "default", Name: "other"}, OnMissing: "offer"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Beta already has both worker-old and worker-new (stale missing leaf): must be skipped, never corrupted.
	wsTwo, err := store.create("Beta", WorkspaceNode{
		Kind:      "split",
		Direction: "row",
		Weights:   []int{50, 50},
		Children: []WorkspaceNode{
			{Kind: "leaf", Session: &WorkspaceSession{Realm: "local", Server: "default", Name: "worker-old"}, OnMissing: "offer"},
			{Kind: "leaf", Session: &WorkspaceSession{Realm: "local", Server: "default", Name: "worker-new"}, OnMissing: "offer"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Gamma does not reference worker-old: must stay at revision 1.
	wsThree, err := store.create("Gamma", workspaceLeaf("unrelated"))
	if err != nil {
		t.Fatal(err)
	}

	updated, skipped, err := store.renameSession("local", "default", "worker-old", "worker-new")
	if err != nil {
		t.Fatalf("renameSession: %v", err)
	}
	if len(updated) != 1 || updated[0].WorkspaceID != wsOne.WorkspaceID || updated[0].Revision != wsOne.Revision+1 {
		t.Fatalf("unexpected updated workspaces: %+v", updated)
	}
	if updated[0].Tree.Children[0].Session.Name != "worker-new" || updated[0].Tree.Children[0].Role != "reviewer" {
		t.Fatalf("renamed leaf or role lost: %+v", updated[0].Tree.Children[0])
	}
	if len(skipped) != 1 || skipped[0].WorkspaceID != wsTwo.WorkspaceID || skipped[0].Revision != wsTwo.Revision {
		t.Fatalf("unexpected skipped workspaces: %+v", skipped)
	}

	// Reload from disk to confirm both workspaces.json and workspace-metadata.json sidecar persisted cleanly.
	reloaded, err := newWorkspaceStore(filepath.Join(dir, "workspaces.json"))
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	items, err := reloaded.list()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]WorkspaceRecord{}
	for _, rec := range items {
		byID[rec.WorkspaceID] = rec
	}
	if byID[wsOne.WorkspaceID].Tree.Children[0].Session.Name != "worker-new" || byID[wsOne.WorkspaceID].Tree.Children[0].Role != "reviewer" {
		t.Fatalf("reloaded Alpha mismatch: %+v", byID[wsOne.WorkspaceID])
	}
	if byID[wsTwo.WorkspaceID].Revision != wsTwo.Revision || byID[wsThree.WorkspaceID].Revision != wsThree.Revision {
		t.Fatalf("unrelated or skipped revision moved: beta=%d gamma=%d", byID[wsTwo.WorkspaceID].Revision, byID[wsThree.WorkspaceID].Revision)
	}

	// Faulty persist must fail cleanly, roll back in-memory state, AND keep
	// on-disk workspace + metadata sidecar roles intact on reopen!
	reloaded.file.maxBytes = 16
	_, _, err = reloaded.renameSession("local", "default", "worker-new", "worker-final")
	if err == nil {
		t.Fatal("expected persist error when store cap exceeded")
	}
	if reloaded.records[wsOne.WorkspaceID].Tree.Children[0].Session.Name != "worker-new" {
		t.Fatalf("in-memory workspace was not rolled back after oversized persist error: %+v", reloaded.records[wsOne.WorkspaceID])
	}
	if reloaded.records[wsOne.WorkspaceID].Revision != wsOne.Revision+1 {
		t.Fatalf("in-memory revision was not rolled back: got %d want %d", reloaded.records[wsOne.WorkspaceID].Revision, wsOne.Revision+1)
	}
	reopenedAfterFault, err := newWorkspaceStore(filepath.Join(dir, "workspaces.json"))
	if err != nil {
		t.Fatalf("reopen after oversized persist failure: %v", err)
	}
	reopenedItems, err := reopenedAfterFault.list()
	if err != nil {
		t.Fatal(err)
	}
	foundRole := false
	for _, rec := range reopenedItems {
		if rec.WorkspaceID == wsOne.WorkspaceID {
			if rec.Tree.Children[0].Session.Name != "worker-new" || rec.Tree.Children[0].Role != "reviewer" {
				t.Fatalf("on-disk workspace or role corrupted after oversized persist failure: %+v", rec.Tree.Children[0])
			}
			foundRole = true
		}
	}
	if !foundRole {
		t.Fatal("workspace Alpha missing after reopen")
	}
}

func TestSessionRenameAPISyncsWorkspacesAliasesAndComposer(t *testing.T) {
	auth := ephemeralTestAuthority("r", "s", "$42")
	siblingAuth := ephemeralTestAuthority("r", "s", "$43")
	var lastCtrl proto.Control

	socket, drain := stubCreateBroker(t, func(ctrl proto.Control) proto.Control {
		lastCtrl = ctrl
		if ctrl.Type != proto.ControlSessionRename {
			return proto.Control{Type: "error", Code: "unexpected"}
		}
		switch ctrl.Name {
		case "taken":
			return proto.Control{Type: proto.ControlSessionRenameRefused, Code: "name_taken"}
		case "ephem":
			return proto.Control{Type: proto.ControlSessionRenameRefused, Code: "is_ephemeral"}
		case "bad:name":
			return proto.Control{Type: proto.ControlSessionRenameRefused, Code: "invalid_name"}
		default:
			return proto.Control{
				Type:        proto.ControlSessionRenameOk,
				ServerLabel: "s",
				OldName:     "worker-old",
				Name:        ctrl.Name,
				SessionID:   auth.SessionID,
				Authority:   ctrl.Authority,
			}
		}
	})

	stateDir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	cfg := config.Front{
		Realms:             []config.Realm{{Name: "r", Socket: socket, BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true}},
		HandleTTLSeconds:   60,
		HandleCapacity:     16,
		AliasStorePath:     filepath.Join(stateDir, "aliases.json"),
		WorkspaceStorePath: filepath.Join(stateDir, "workspaces.json"),
	}
	srv := newServer(cfg, ".", "127.0.0.1:8080")
	// Seed workspaces, aliases (target + sibling), and session metadata.
	ws, err := srv.workspaces.create("Project", WorkspaceNode{
		Kind:      "split",
		Direction: "row",
		Weights:   []int{50, 50},
		Children: []WorkspaceNode{
			{Kind: "leaf", Session: &WorkspaceSession{Realm: "r", Server: "s", Name: "worker-old"}, OnMissing: "offer"},
			{Kind: "leaf", Session: &WorkspaceSession{Realm: "r", Server: "s", Name: "sibling"}, OnMissing: "offer"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.aliases.create("Advisor", aliasSession{Authority: auth, Name: "worker-old"}); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.aliases.create("Sibling", aliasSession{Authority: siblingAuth, Name: "sibling"}); err != nil {
		t.Fatal(err)
	}
	role := "planner"
	if _, err := srv.sessionMetadata.put("r", "s", "worker-old", &auth, nil, &role, nil, nil, true); err != nil {
		t.Fatal(err)
	}
	handle, err := srv.handles.mint(auth, "", "alias")
	if err != nil {
		t.Fatal(err)
	}
	h := srv.handler()

	// Refusal mappings.
	for _, tc := range []struct {
		body       string
		wantStatus int
		wantCode   string
	}{
		{`{"handle":"unknown","name":"worker-new"}`, http.StatusGone, "session_gone"},
		{`{"handle":"` + handle + `","name":"taken"}`, http.StatusConflict, "name_taken"},
		{`{"handle":"` + handle + `","name":"ephem"}`, http.StatusForbidden, "is_ephemeral"},
		{`{"handle":"` + handle + `","name":"bad:name"}`, http.StatusBadRequest, "invalid_name"},
	} {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/sessions/rename", bytes.NewBufferString(tc.body))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.wantStatus {
			t.Fatalf("body=%s status=%d want=%d resp=%q", tc.body, w.Code, tc.wantStatus, w.Body.String())
		}
		var errBody map[string]string
		if err := json.Unmarshal(w.Body.Bytes(), &errBody); err != nil || errBody["code"] != tc.wantCode {
			t.Fatalf("body=%s errBody=%v want=%q", tc.body, errBody, tc.wantCode)
		}
	}

	// Successful rename rewrites workspace, preserves sibling alias, and updates target alias + metadata.
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/sessions/rename", bytes.NewBufferString(`{"handle":"`+handle+`","name":"worker-new"}`))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("rename status=%d body=%q", w.Code, w.Body.String())
	}
	var resp struct {
		Realm               string            `json:"realm"`
		Server              string            `json:"server"`
		OldName             string            `json:"old_name"`
		Name                string            `json:"name"`
		SessionID           string            `json:"session_id"`
		UpdatedWorkspaces   []WorkspaceRecord `json:"updated_workspaces"`
		SkippedWorkspaces   []json.RawMessage `json:"skipped_workspaces"`
		WorkspaceSyncFailed bool              `json:"workspace_sync_failed"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if lastCtrl.Type != proto.ControlSessionRename || lastCtrl.Name != "worker-new" {
		t.Fatalf("unexpected broker control: %+v", lastCtrl)
	}
	if resp.OldName != "worker-old" || resp.Name != "worker-new" || resp.SessionID != "$42" || resp.WorkspaceSyncFailed {
		t.Fatalf("unexpected rename response: %+v", resp)
	}
	if len(resp.UpdatedWorkspaces) != 1 || resp.UpdatedWorkspaces[0].WorkspaceID != ws.WorkspaceID || resp.UpdatedWorkspaces[0].Tree.Children[0].Session.Name != "worker-new" {
		t.Fatalf("workspace was not rewritten: %+v", resp.UpdatedWorkspaces)
	}
	aliases := srv.aliases.list()
	if len(aliases) != 2 {
		t.Fatalf("expected both aliases preserved, got %+v", aliases)
	}
	for _, a := range aliases {
		if a.State != "active" {
			t.Fatalf("alias lost active state after single-session reconcile: %+v", a)
		}
		if a.DisplayAlias == "Advisor" && a.SessionName != "worker-new" {
			t.Fatalf("target alias name did not update: %+v", a)
		}
		if a.DisplayAlias == "Sibling" && a.SessionName != "sibling" {
			t.Fatalf("sibling alias disturbed: %+v", a)
		}
	}
	meta, ok, err := srv.sessionMetadata.lookup("r", "s", "worker-new", &auth)
	if err != nil || !ok || meta.Name != "worker-new" || meta.Role != "planner" {
		t.Fatalf("session metadata did not follow rename: meta=%+v ok=%v err=%v", meta, ok, err)
	}
	drain()
}

func TestSessionRenameAPIRecoversWorkspaceSyncAfterLostBrokerReplyOrNoopRetry(t *testing.T) {
	auth := ephemeralTestAuthority("r", "s", "$55")
	socket, drain := stubCreateBroker(t, func(ctrl proto.Control) proto.Control {
		switch ctrl.Type {
		case proto.ControlSessionRename:
			// Simulate an idempotent retry after a previous lost reply where tmux already holds the new name.
			return proto.Control{
				Type:        proto.ControlSessionRenameOk,
				ServerLabel: "s",
				OldName:     ctrl.Name,
				Name:        ctrl.Name,
				SessionID:   auth.SessionID,
				Authority:   ctrl.Authority,
			}
		default:
			return proto.Control{Type: "error", Code: "unexpected"}
		}
	})
	stateDir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	cfg := config.Front{
		Realms:             []config.Realm{{Name: "r", Socket: socket, BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true}},
		HandleTTLSeconds:   60,
		HandleCapacity:     16,
		WorkspaceStorePath: filepath.Join(stateDir, "workspaces.json"),
	}
	srv := newServer(cfg, ".", "127.0.0.1:8080")
	ws, err := srv.workspaces.create("Recovery", WorkspaceNode{
		Kind:      "leaf",
		Session:   &WorkspaceSession{Realm: "r", Server: "s", Name: "worker-old"},
		OnMissing: "offer",
	})
	if err != nil {
		t.Fatal(err)
	}
	// Seed frontdoor's known name for this authority before the lost reply.
	srv.keepSessionName(auth, "worker-old")
	handle, err := srv.handles.mint(auth, "", "alias")
	if err != nil {
		t.Fatal(err)
	}
	h := srv.handler()
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/sessions/rename", strings.NewReader(`{"handle":"`+handle+`","name":"worker-new"}`))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%q", w.Code, w.Body.String())
	}
	var resp struct {
		OldName           string            `json:"old_name"`
		Name              string            `json:"name"`
		UpdatedWorkspaces []WorkspaceRecord `json:"updated_workspaces"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.OldName != "worker-old" || resp.Name != "worker-new" {
		t.Fatalf("expected remembered old_name to drive workspace sync, got %+v", resp)
	}
	if len(resp.UpdatedWorkspaces) != 1 || resp.UpdatedWorkspaces[0].WorkspaceID != ws.WorkspaceID || resp.UpdatedWorkspaces[0].Tree.Session.Name != "worker-new" {
		t.Fatalf("workspace was not synced on noop retry: %+v", resp.UpdatedWorkspaces)
	}

	// Configured workspace store that is unavailable must report workspace_sync_failed: true.
	srv.workspaceErr = os.ErrPermission
	srv.keepSessionName(auth, "worker-new")
	reqFail := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/sessions/rename", strings.NewReader(`{"handle":"`+handle+`","name":"worker-three"}`))
	wFail := httptest.NewRecorder()
	h.ServeHTTP(wFail, reqFail)
	if wFail.Code != http.StatusOK {
		t.Fatalf("status=%d body=%q", wFail.Code, wFail.Body.String())
	}
	var failResp struct {
		WorkspaceSyncFailed bool `json:"workspace_sync_failed"`
	}
	if err := json.Unmarshal(wFail.Body.Bytes(), &failResp); err != nil {
		t.Fatal(err)
	}
	if !failResp.WorkspaceSyncFailed {
		t.Fatalf("expected workspace_sync_failed=true when configured workspace store is unavailable, got %+v", failResp)
	}
	drain()
}
