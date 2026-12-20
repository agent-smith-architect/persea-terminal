package frontdoor

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"

	"persea-terminal/internal/proto"
)

func TestAgentOverviewDescribeAndPinnedSnapshot(t *testing.T) {
	t.Parallel()
	dir, brokerSock, _ := startRealBrokerForAgentTest(t)
	s, _ := newAgentTestFrontServer(t, dir, brokerSock)
	h := s.handler()
	uid := uint32(os.Geteuid())

	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	if csrfRec.Code != http.StatusNoContent {
		t.Fatalf("csrf failed: %d", csrfRec.Code)
	}
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	csrf := csrfCookieObj.Value

	ovRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/overview", nil, csrfCookieObj, csrf, nil)
	if ovRec.Code != http.StatusOK {
		t.Fatalf("overview failed: %d %s", ovRec.Code, ovRec.Body.String())
	}
	var ov struct {
		Realms []struct {
			Name    string `json:"name"`
			Servers []struct {
				Label    string                 `json:"label"`
				Sessions []agentSessionOverview `json:"sessions"`
			} `json:"servers"`
		} `json:"realms"`
	}
	if err := json.Unmarshal(ovRec.Body.Bytes(), &ov); err != nil {
		t.Fatal(err)
	}
	var first agentSessionOverview
	for _, r := range ov.Realms {
		for _, srv := range r.Servers {
			if len(srv.Sessions) > 0 {
				first = srv.Sessions[0]
				break
			}
		}
	}
	if first.Reference == "" {
		t.Fatalf("expected non-empty incarnation-pinned reference in overview: %+v", first)
	}

	// 1. Describe resolves live reference and emits a shell-safe pinned read command.
	descRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/describe?ref="+url.QueryEscape(first.Reference), nil, csrfCookieObj, csrf, nil)
	if descRec.Code != http.StatusOK {
		t.Fatalf("describe failed: %d %s", descRec.Code, descRec.Body.String())
	}
	var desc struct {
		Status            string         `json:"status"`
		ConversationMatch bool           `json:"conversation_match"`
		Terminal          map[string]any `json:"terminal"`
		Reference         string         `json:"reference"`
		SnapshotCommand   string         `json:"snapshot_command"`
	}
	if err := json.Unmarshal(descRec.Body.Bytes(), &desc); err != nil {
		t.Fatal(err)
	}
	if desc.Status != "live" || !desc.ConversationMatch || !strings.Contains(desc.SnapshotCommand, "persea-terminal agent read persea:v1:") {
		t.Fatalf("unexpected describe response: %+v", desc)
	}

	// 2. Pinned snapshot endpoint succeeds for matching live reference.
	snapRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/snapshot?ref="+url.QueryEscape(first.Reference)+"&lines=20", nil, csrfCookieObj, csrf, nil)
	if snapRec.Code != http.StatusOK {
		t.Fatalf("pinned snapshot failed: %d %s", snapRec.Code, snapRec.Body.String())
	}

	// 3. Conversation mismatch: describe suppresses snapshot_command & reference, and pinned snapshot refuses with 409.
	decodedRef, err := proto.DecodeAgentSessionRef(first.Reference)
	if err != nil {
		t.Fatal(err)
	}
	decodedRef.AgentKind = "antigravity"
	decodedRef.AgentID = "00000000-0000-4000-8000-000000000099"
	changedRef, err := proto.EncodeAgentSessionRef(decodedRef)
	if err != nil {
		t.Fatal(err)
	}
	changedRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/describe?ref="+url.QueryEscape(changedRef), nil, csrfCookieObj, csrf, nil)
	if changedRec.Code != http.StatusOK {
		t.Fatalf("describe changed failed: %d %s", changedRec.Code, changedRec.Body.String())
	}
	var changedDesc struct {
		Status            string `json:"status"`
		ConversationMatch bool   `json:"conversation_match"`
		Reference         string `json:"reference"`
		SnapshotCommand   string `json:"snapshot_command"`
	}
	if err := json.Unmarshal(changedRec.Body.Bytes(), &changedDesc); err != nil {
		t.Fatal(err)
	}
	if changedDesc.Status != "conversation_changed" || changedDesc.ConversationMatch || changedDesc.SnapshotCommand != "" || changedDesc.Reference != "" {
		t.Fatalf("changed conversation must suppress actionable read command and replacement ref: %+v", changedDesc)
	}
	changedSnapRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/snapshot?ref="+url.QueryEscape(changedRef)+"&lines=20", nil, csrfCookieObj, csrf, nil)
	if changedSnapRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 conversation_changed on pinned snapshot, got %d %s", changedSnapRec.Code, changedSnapRec.Body.String())
	}

	// 4. Stale incarnation: describe returns session_ended and pinned snapshot returns 410 stale_target.
	staleRefStruct := decodedRef
	staleRefStruct.Authority.SessionCreated++
	staleRef, err := proto.EncodeAgentSessionRef(staleRefStruct)
	if err != nil {
		t.Fatal(err)
	}
	staleRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/describe?ref="+url.QueryEscape(staleRef), nil, csrfCookieObj, csrf, nil)
	if staleRec.Code != http.StatusOK {
		t.Fatalf("describe stale failed: %d %s", staleRec.Code, staleRec.Body.String())
	}
	var staleDesc struct {
		Status          string `json:"status"`
		SnapshotCommand string `json:"snapshot_command"`
	}
	if err := json.Unmarshal(staleRec.Body.Bytes(), &staleDesc); err != nil {
		t.Fatal(err)
	}
	if staleDesc.Status != "session_ended" || staleDesc.SnapshotCommand != "" {
		t.Fatalf("expected session_ended with no snapshot_command, got: %+v", staleDesc)
	}
	staleSnapRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/snapshot?ref="+url.QueryEscape(staleRef), nil, csrfCookieObj, csrf, nil)
	if staleSnapRec.Code != http.StatusGone {
		t.Fatalf("expected 410 stale_target on pinned snapshot, got %d", staleSnapRec.Code)
	}

	// 5. Evidence incomplete check when metadata is truncated under wire pressure.
	if st, match := evaluateConversationMatch(decodedRef, nil, true); st != "evidence_incomplete" || match {
		t.Fatalf("expected evidence_incomplete when agentTruncated=true, got %s %v", st, match)
	}

	// 6. Malformed ref rejected with 400.
	if badRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/describe?ref=not-a-ref", nil, csrfCookieObj, csrf, nil); badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for malformed describe ref, got %d", badRec.Code)
	}
	if badSnap := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/snapshot?ref=not-a-ref", nil, csrfCookieObj, csrf, nil); badSnap.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for malformed snapshot ref, got %d", badSnap.Code)
	}
}
