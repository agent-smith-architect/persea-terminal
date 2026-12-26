//go:build linux

package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func writeFakeProc(t *testing.T, procRoot string, pid, ppid, pgrp int, ttyNr uint64, tpgid int, comm string, start uint64, cwd string, fdLinks map[string]string) {
	t.Helper()
	dir := filepath.Join(procRoot, strconv.Itoa(pid))
	if err := os.MkdirAll(filepath.Join(dir, "fd"), 0o755); err != nil {
		t.Fatalf("mkdir fake proc %d: %v", pid, err)
	}
	// /proc/<pid>/stat: pid (comm) state ppid pgrp session tty_nr tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice num_threads itrealvalue starttime
	stat := fmt.Sprintf("%d (%s) S %d %d %d %d %d 0 0 0 0 0 0 0 0 0 20 0 1 0 %d 0 0\n",
		pid, comm, ppid, pgrp, pgrp, ttyNr, tpgid, start)
	if err := os.WriteFile(filepath.Join(dir, "stat"), []byte(stat), 0o644); err != nil {
		t.Fatalf("write fake stat %d: %v", pid, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "comm"), []byte(comm+"\n"), 0o644); err != nil {
		t.Fatalf("write fake comm %d: %v", pid, err)
	}
	if cwd != "" {
		if err := os.Symlink(cwd, filepath.Join(dir, "cwd")); err != nil {
			t.Fatalf("symlink fake cwd %d: %v", pid, err)
		}
	}
	for fdName, target := range fdLinks {
		if err := os.Symlink(target, filepath.Join(dir, "fd", fdName)); err != nil {
			t.Fatalf("symlink fake fd %s: %v", fdName, err)
		}
	}
}

func TestDiscoverAntigravityPresenceLock(t *testing.T) {
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	homeDir := filepath.Join(root, "home")
	projectDir := filepath.Join(root, "project")
	presenceDir := filepath.Join(homeDir, ".gemini", "antigravity-cli", "presence")
	for _, d := range []string{procRoot, presenceDir, projectDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	uid := uint32(os.Geteuid())
	const ttyNr = 34817
	uuid1 := "bf2d070e-473e-4cb9-b8d4-431580f5e1c2"
	uuid2 := "a32391d0-8c0c-4473-ada0-e9b648b943fc"
	lock1 := filepath.Join(presenceDir, uuid1+".lock")
	lock2 := filepath.Join(presenceDir, uuid2+".lock")
	if err := os.WriteFile(lock1, []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock2, []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Shell pane PID 100 -> foreground agy PID 200 holding unique presence lock.
	writeFakeProc(t, procRoot, 100, 1, 100, ttyNr, 200, "bash", 1000, projectDir, nil)
	writeFakeProc(t, procRoot, 200, 100, 200, ttyNr, 200, "agy", 2000, projectDir, map[string]string{
		"12": lock1,
	})
	// Second pane PID 101 -> agy PID 201 holding TWO presence locks (ambiguous -> must refuse).
	writeFakeProc(t, procRoot, 101, 1, 101, ttyNr+1, 201, "bash", 1001, projectDir, nil)
	writeFakeProc(t, procRoot, 201, 101, 201, ttyNr+1, 201, "agy", 2001, projectDir, map[string]string{
		"12": lock1,
		"13": lock2,
	})
	// Third pane PID 102 -> agy PID 202 holding a deleted presence lock (must refuse).
	writeFakeProc(t, procRoot, 102, 1, 102, ttyNr+2, 202, "bash", 1002, projectDir, nil)
	writeFakeProc(t, procRoot, 202, 102, 202, ttyNr+2, 202, "agy", 2002, projectDir, map[string]string{
		"12": lock1 + " (deleted)",
	})

	env := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     homeDir,
		expectedUID: uid,
	}
	got := discoverBatchAgents(context.Background(), env, []discoveryCandidate{
		{Key: "p1", PaneID: "%1", PanePID: 100, Kind: "antigravity"},
		{Key: "p2", PaneID: "%2", PanePID: 101, Kind: "antigravity"},
		{Key: "p3", PaneID: "%3", PanePID: 102, Kind: "antigravity"},
	}, nil).Matched
	d1, ok := got["p1"]
	if !ok {
		t.Fatalf("expected p1 antigravity discovery, got %+v", got)
	}
	if d1.ID != uuid1 || d1.Source != proto.AgentWitnessSourceProcess || d1.PID != 200 || d1.Start != 2000 {
		t.Fatalf("unexpected p1 discovery: %+v", d1)
	}
	if _, ok := got["p2"]; ok {
		t.Fatalf("ambiguous 2-lock antigravity pane must not resolve: %+v", got["p2"])
	}
	if _, ok := got["p3"]; ok {
		t.Fatalf("deleted antigravity lock must not resolve: %+v", got["p3"])
	}
}

func TestDiscoverClaudeSessionFileAndStrictValidation(t *testing.T) {
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	homeDir := filepath.Join(root, "home")
	projectDir := filepath.Join(root, "proj")
	sessionsDir := filepath.Join(homeDir, ".claude", "sessions")
	for _, d := range []string{procRoot, sessionsDir, projectDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	uid := uint32(os.Geteuid())
	const ttyNr = 34820
	writeFakeProc(t, procRoot, 300, 1, 300, ttyNr, 301, "bash", 1000, projectDir, nil)
	writeFakeProc(t, procRoot, 301, 300, 301, ttyNr, 301, "claude", 55555, projectDir, nil)

	// Valid interactive session file matching PID + procStart + tmux pane (real Claude emits procStart as string).
	validJSON := fmt.Sprintf(`{"pid":301,"procStart":"55555","sessionId":"74847b98-5699-4790-976b-1aaa84c1e8d1","cwd":%q,"kind":"interactive","tmux":"session:@1.%%19","name":"Auth refactor","status":"working","updatedAt":1797000000000}`, projectDir)
	if err := os.WriteFile(filepath.Join(sessionsDir, "301.json"), []byte(validJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	// Non-interactive background session file -> must reject.
	writeFakeProc(t, procRoot, 310, 1, 310, ttyNr+1, 311, "bash", 1001, projectDir, nil)
	writeFakeProc(t, procRoot, 311, 310, 311, ttyNr+1, 311, "claude", 55556, projectDir, nil)
	bgJSON := fmt.Sprintf(`{"pid":311,"procStart":"55556","sessionId":"11111111-1111-4111-8111-111111111111","cwd":%q,"kind":"background","tmux":"session:@1.%%20"}`, projectDir)
	if err := os.WriteFile(filepath.Join(sessionsDir, "311.json"), []byte(bgJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	// Wrong procStart (PID recycled) -> must reject.
	writeFakeProc(t, procRoot, 320, 1, 320, ttyNr+2, 321, "bash", 1002, projectDir, nil)
	writeFakeProc(t, procRoot, 321, 320, 321, ttyNr+2, 321, "claude", 99999, projectDir, nil)
	recycledJSON := fmt.Sprintf(`{"pid":321,"procStart":"12345","sessionId":"22222222-2222-4222-8222-222222222222","cwd":%q,"kind":"interactive","tmux":"session:@1.%%21"}`, projectDir)
	if err := os.WriteFile(filepath.Join(sessionsDir, "321.json"), []byte(recycledJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	env := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     homeDir,
		expectedUID: uid,
	}
	got := discoverBatchAgents(context.Background(), env, []discoveryCandidate{
		{Key: "c1", PaneID: "%19", PanePID: 300, Kind: "claude"},
		{Key: "c2", PaneID: "%20", PanePID: 310, Kind: "claude"},
		{Key: "c3", PaneID: "%21", PanePID: 320, Kind: "claude"},
	}, nil).Matched
	d1, ok := got["c1"]
	if !ok {
		t.Fatalf("expected c1 claude discovery, got %+v", got)
	}
	if d1.ID != "74847b98-5699-4790-976b-1aaa84c1e8d1" || d1.Title != "Auth refactor" || d1.State != proto.AgentStateWorking || d1.Source != proto.AgentWitnessSourceProcess {
		t.Fatalf("unexpected c1 discovery: %+v", d1)
	}
	if _, ok := got["c2"]; ok {
		t.Fatalf("background claude session must not resolve: %+v", got["c2"])
	}
	if _, ok := got["c3"]; ok {
		t.Fatalf("recycled PID claude session must not resolve: %+v", got["c3"])
	}
}

func TestCodexDaemonWebSocketAndMatchingRules(t *testing.T) {
	// Use a short socket dir under /tmp to stay well within AF_UNIX 108-byte limit.
	sockRoot, err := os.MkdirTemp("/tmp", "ptcx-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockRoot) })

	homeDir := sockRoot
	procRoot := filepath.Join(sockRoot, "proc")
	projA := filepath.Join(sockRoot, "a")
	projB := filepath.Join(sockRoot, "b")
	projDup := filepath.Join(sockRoot, "dup")
	controlDir := filepath.Join(homeDir, ".codex", "app-server-control")
	for _, d := range []string{procRoot, projA, projB, projDup, controlDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	sockPath := filepath.Join(controlDir, "app-server-control.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	defer ln.Close()

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			for {
				_, msg, err := conn.ReadMessage()
				if err != nil {
					return
				}
				var req struct {
					ID     any             `json:"id"`
					Method string          `json:"method"`
					Params json.RawMessage `json:"params"`
				}
				if err := json.Unmarshal(msg, &req); err != nil {
					return
				}
				switch req.Method {
				case "initialize":
					_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": map[string]any{"serverInfo": map[string]any{"name": "fake-codex"}}})
				case "initialized":
					// notification
				case "thread/loaded/list":
					_ = conn.WriteJSON(map[string]any{
						"jsonrpc": "2.0",
						"id":      req.ID,
						"result": map[string]any{
							"data": []string{"01a2991c-0001-7000-8000-000000000001", "01a2991c-0002-7000-8000-000000000002", "01a2991c-0003-7000-8000-000000000003", "01a2991c-0004-7000-8000-000000000004"},
						},
					})
				case "thread/read":
					var p struct {
						ThreadID     string `json:"threadId"`
						IncludeTurns bool   `json:"includeTurns"`
					}
					_ = json.Unmarshal(req.Params, &p)
					if p.IncludeTurns {
						t.Errorf("thread/read must pass includeTurns=false")
					}
					threads := map[string]any{
						"01a2991c-0001-7000-8000-000000000001": map[string]any{
							"id":           "01a2991c-0001-7000-8000-000000000001",
							"cwd":          projA,
							"name":         "Check parser agent",
							"ephemeral":    false,
							"threadSource": "user",
							"forkedFromId": "01a2991c-0000-7000-8000-000000000000",
							"updatedAt":    1797000010,
							"status":       map[string]any{"type": "active", "activeFlags": []string{"waiting_for_approval"}},
						},
						"01a2991c-0002-7000-8000-000000000002": map[string]any{
							"id":             "01a2991c-0002-7000-8000-000000000002",
							"cwd":            projB,
							"name":           "Refactor auth",
							"ephemeral":      false,
							"threadSource":   "user",
							"parentThreadId": "01a2991c-0001-7000-8000-000000000001",
							"updatedAt":      1797000020,
							"status":         map[string]any{"type": "idle", "activeFlags": []string{}},
						},
						"01a2991c-0003-7000-8000-000000000003": map[string]any{
							"id":           "01a2991c-0003-7000-8000-000000000003",
							"cwd":          projDup,
							"name":         "Dup thread",
							"ephemeral":    false,
							"threadSource": "user",
							"updatedAt":    1797000030,
							"status":       map[string]any{"type": "idle"},
						},
						"01a2991c-0004-7000-8000-000000000004": map[string]any{
							"id":           "01a2991c-0004-7000-8000-000000000004",
							"cwd":          projB,
							"name":         "Ephemeral worker",
							"ephemeral":    true,
							"threadSource": "user",
							"updatedAt":    1797000040,
							"status":       map[string]any{"type": "active"},
						},
					}
					_ = conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": map[string]any{"thread": threads[p.ThreadID]}})
				}
			}
		}),
	}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Shutdown(context.Background())

	uid := uint32(os.Geteuid())
	const baseTTY = 34900
	// Pane 1: Pass 1 exact (cwd + OSC title "<name> | <dir>") -> matches thread 1 with attention + fork!
	writeFakeProc(t, procRoot, 400, 1, 400, baseTTY, 401, "bash", 1000, projA, nil)
	writeFakeProc(t, procRoot, 401, 400, 401, baseTTY, 401, "codex", 2000, projA, nil)
	// Pane 2: Pass 2 unique cwd with generic title "codex" -> matches thread 2 (ephemeral thread 4 ignored!) with spawn!
	writeFakeProc(t, procRoot, 410, 1, 410, baseTTY+1, 411, "bash", 1001, projB, nil)
	writeFakeProc(t, procRoot, 411, 410, 411, baseTTY+1, 411, "codex", 2001, projB, nil)
	// Panes 3 & 4: Two codex panes in same projDup with generic titles -> ambiguous, MUST NOT match either!
	writeFakeProc(t, procRoot, 420, 1, 420, baseTTY+2, 421, "bash", 1002, projDup, nil)
	writeFakeProc(t, procRoot, 421, 420, 421, baseTTY+2, 421, "codex", 2002, projDup, nil)
	writeFakeProc(t, procRoot, 430, 1, 430, baseTTY+3, 431, "bash", 1003, projDup, nil)
	writeFakeProc(t, procRoot, 431, 430, 431, baseTTY+3, 431, "codex", 2003, projDup, nil)

	env := agentDiscoveryEnv{
		procRoot:         procRoot,
		homeDir:          homeDir,
		expectedUID:      uid,
		queryCodexDaemon: queryCodexDaemonThreads,
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	batchRes := discoverBatchAgents(ctx, env, []discoveryCandidate{
		{Key: "cx1", PaneID: "%1", PanePID: 400, Kind: "codex", PaneTitle: "Check parser agent | a"},
		{Key: "cx2", PaneID: "%2", PanePID: 410, Kind: "codex", PaneTitle: "codex"},
		{Key: "cx3", PaneID: "%3", PanePID: 420, Kind: "codex", PaneTitle: "codex"},
		{Key: "cx4", PaneID: "%4", PanePID: 430, Kind: "codex", PaneTitle: "codex"},
	}, nil)
	got := batchRes.Matched
	if !batchRes.Unavailable["cx3"] || !batchRes.Unavailable["cx4"] {
		t.Fatalf("expected ambiguous cx3/cx4 marked Unavailable so open visits do not flap, got %+v", batchRes.Unavailable)
	}
	d1, ok := got["cx1"]
	if !ok {
		t.Fatalf("expected cx1 match, got %+v", got)
	}
	if d1.ID != "01a2991c-0001-7000-8000-000000000001" || d1.State != proto.AgentStateAttention || d1.ParentAgentID != "01a2991c-0000-7000-8000-000000000000" || d1.LineageKind != proto.AgentLineageFork || d1.Source != proto.AgentWitnessSourceInferred {
		t.Fatalf("unexpected cx1 discovery: %+v", d1)
	}
	d2, ok := got["cx2"]
	if !ok {
		t.Fatalf("expected cx2 match, got %+v", got)
	}
	if d2.ID != "01a2991c-0002-7000-8000-000000000002" || d2.State != proto.AgentStateIdle || d2.ParentAgentID != "01a2991c-0001-7000-8000-000000000001" || d2.LineageKind != proto.AgentLineageSpawn {
		t.Fatalf("unexpected cx2 discovery: %+v", d2)
	}
	if _, ok := got["cx3"]; ok {
		t.Fatalf("ambiguous cx3 must not bind: %+v", got["cx3"])
	}
	if _, ok := got["cx4"]; ok {
		t.Fatalf("ambiguous cx4 must not bind: %+v", got["cx4"])
	}

	// Conflicting pane title in Pass 2 must refuse binding even when CWD is unique!
	conflict := discoverBatchAgents(ctx, env, []discoveryCandidate{
		{Key: "cxConflict", PaneID: "%5", PanePID: 410, Kind: "codex", PaneTitle: "Completely different task | b"},
	}, nil)
	if _, ok := conflict.Matched["cxConflict"]; ok {
		t.Fatalf("conflicting pane title must refuse Pass 2 binding: %+v", conflict.Matched["cxConflict"])
	}

	// Wave 1 P1-1: Braille spinners and "[ ! ] Action Required" prefixes MUST still match!
	spinnerRes := discoverBatchAgents(ctx, env, []discoveryCandidate{
		{Key: "cxSpin", PaneID: "%1", PanePID: 400, Kind: "codex", PaneTitle: "⠋ Check parser agent | a"},
		{Key: "cxAttn", PaneID: "%2", PanePID: 410, Kind: "codex", PaneTitle: "[ ! ] Action Required | Refactor auth | b"},
	}, nil)
	if spinnerRes.Matched["cxSpin"].ID != "01a2991c-0001-7000-8000-000000000001" {
		t.Fatalf("spinner prefix broke Codex match: %+v", spinnerRes)
	}
	if spinnerRes.Matched["cxAttn"].ID != "01a2991c-0002-7000-8000-000000000002" {
		t.Fatalf("[ ! ] Action Required prefix broke Codex match: %+v", spinnerRes)
	}

	// Wave 1 P1-1: Sticky PID binding keeps thread matched even when title turns into bare "[ ! ] Action Required"!
	stickyRes := discoverBatchAgents(ctx, env, []discoveryCandidate{
		{Key: "cx1", PaneID: "%1", PanePID: 400, Kind: "codex", PaneTitle: "[ ! ] Action Required"},
	}, map[string]stickyCodexBinding{
		"cx1": {PID: 401, Start: 2000, ThreadID: "01a2991c-0001-7000-8000-000000000001"},
	})
	if stickyRes.Matched["cx1"].ID != "01a2991c-0001-7000-8000-000000000001" || stickyRes.Matched["cx1"].State != proto.AgentStateAttention {
		t.Fatalf("sticky PID binding failed during bare Action Required title: %+v", stickyRes)
	}

	// P1-3a: single-pane Codex probe must NEVER infer without the full pane universe.
	if _, outcome := discoverSinglePaneAgent(ctx, env, "%2", 410, "codex", "codex", false); outcome != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for single-pane codex probe, got %v", outcome)
	}

	// P1-3b: live hook-backed Codex marker reserves its thread ID from unresolved peers.
	reserved := discoverBatchAgents(ctx, env, []discoveryCandidate{
		{Key: "cxHook", PaneID: "%9", PanePID: 410, Kind: "codex", LiveMarker: &proto.AgentMarker{Kind: "codex", ID: "01a2991c-0002-7000-8000-000000000002"}},
		{Key: "cxUnresolved", PaneID: "%2", PanePID: 410, Kind: "codex", PaneTitle: "codex"},
	}, nil).Matched
	if _, ok := reserved["cxUnresolved"]; ok {
		t.Fatalf("unresolved Codex pane stole thread already reserved by live hook marker: %+v", reserved["cxUnresolved"])
	}

	// P1-3c: two distinct CWDs sharing >256 prefix characters must NEVER collide!
	longBase := filepath.Join(sockRoot, "long", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd")
	longA := filepath.Join(longBase, "dirA")
	longB := filepath.Join(longBase, "dirB")
	if err := os.MkdirAll(longA, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(longB, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFakeProc(t, procRoot, 440, 1, 440, baseTTY+4, 441, "bash", 1004, longA, nil)
	writeFakeProc(t, procRoot, 441, 440, 441, baseTTY+4, 441, "codex", 2004, longA, nil)
	envLong := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     homeDir,
		expectedUID: uid,
		queryCodexDaemon: func(context.Context, string, uint32) ([]codexLoadedThread, bool) {
			return []codexLoadedThread{{
				ID:      "01a2991c-0099-7000-8000-000000000099",
				CWD:     longB[:256],
				NormCWD: evalCleanPath(longB),
				Name:    "Long dir B",
				State:   proto.AgentStateIdle,
			}}, true
		},
	}
	if gotLong := discoverBatchAgents(ctx, envLong, []discoveryCandidate{{Key: "cxLong", PaneID: "%8", PanePID: 440, Kind: "codex", PaneTitle: "codex"}}, nil).Matched; len(gotLong) != 0 {
		t.Fatalf("distinct >256-char CWDs collided: %+v", gotLong)
	}

	// P2-3: mismatched pane TPGID vs candidate TPGID must refuse foreground match.
	writeFakeProc(t, procRoot, 450, 1, 450, baseTTY+5, 450, "bash", 1005, projB, nil) // pane TPGID is 450 (bash)
	writeFakeProc(t, procRoot, 451, 450, 451, baseTTY+5, 451, "codex", 2005, projB, nil)
	if gotMismatch := discoverBatchAgents(ctx, env, []discoveryCandidate{{Key: "cxTPGID", PaneID: "%10", PanePID: 450, Kind: "codex", PaneTitle: "codex"}}, nil).Matched; len(gotMismatch) != 0 {
		t.Fatalf("mismatched pane/candidate TPGID must not match: %+v", gotMismatch)
	}
}

func TestCodexDaemonWebSocketPostHandshakeDeadline(t *testing.T) {
	// P1-1 regression: Gorilla WebSocket clears netConn deadline after handshake;
	// a daemon that stalls after handshake MUST abort within codexDaemonBudget.
	sockRoot, err := os.MkdirTemp("/tmp", "ptcx-dl-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockRoot) })
	controlDir := filepath.Join(sockRoot, ".codex", "app-server-control")
	if err := os.MkdirAll(controlDir, 0o755); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", filepath.Join(controlDir, "app-server-control.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			_, _, _ = conn.ReadMessage()
			time.Sleep(1500 * time.Millisecond)
		}),
	}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Shutdown(context.Background())

	start := time.Now()
	threads, ok := queryCodexDaemonThreads(context.Background(), sockRoot, uint32(os.Geteuid()))
	elapsed := time.Since(start)
	if ok || len(threads) != 0 {
		t.Fatalf("expected stalled daemon to fail, got ok=%v threads=%+v", ok, threads)
	}
	if elapsed > 850*time.Millisecond {
		t.Fatalf("post-handshake WebSocket read ignored codexDaemonBudget deadline: elapsed=%v", elapsed)
	}
}

func TestStripAgentV2FieldsForV1Compatibility(t *testing.T) {
	// P1-4a: process/inferred witness with synthetic proc- gen must be demoted to command-only detected for V1!
	occ := &proto.AgentOccupant{
		Kind:          "codex",
		ID:            "01a2991c-0001-7000-8000-000000000001",
		Presence:      proto.AgentPresenceReported,
		ParentAgentID: "01a2991c-0000-7000-8000-000000000000",
		LineageKind:   proto.AgentLineageFork,
	}
	w := &proto.AgentWitness{
		PaneID:       "%1",
		MarkerGen:    "proc-401-2000",
		Evidence:     proto.AgentWitnessCorroborated,
		Source:       proto.AgentWitnessSourceInferred,
		ProcessPID:   401,
		ProcessStart: 2000,
		ReadEligible: false,
	}
	outOcc, outW := stripAgentV2Fields(occ, w, "codex")
	if outOcc == nil || outOcc.Presence != proto.AgentPresenceDetected || outOcc.ID != "" {
		t.Fatalf("expected V1 demotion to detected without ID, got %+v", outOcc)
	}
	if outW == nil || outW.MarkerGen != "" || outW.Evidence != proto.AgentWitnessAbsent {
		t.Fatalf("expected V1 synthetic generation stripped to absent, got %+v", outW)
	}

	// P1-4b: hook-backed witness retains V1 fields while clearing V2-only fields.
	hookOcc := &proto.AgentOccupant{
		Kind:          "claude",
		ID:            "conv-hook-1",
		Presence:      proto.AgentPresenceReported,
		ParentAgentID: "conv-parent-0",
		LineageKind:   proto.AgentLineageFork,
	}
	hookW := &proto.AgentWitness{
		PaneID:       "%2",
		MarkerGen:    "gen-abc",
		Evidence:     proto.AgentWitnessCorroborated,
		Source:       proto.AgentWitnessSourceHook,
		ProcessPID:   500,
		ProcessStart: 3000,
		ReadEligible: true,
	}
	outHookOcc, outHookW := stripAgentV2Fields(hookOcc, hookW, "claude")
	if outHookOcc.ID != "conv-hook-1" || outHookOcc.ParentAgentID != "" || outHookOcc.LineageKind != "" {
		t.Fatalf("expected hook occupant preserved minus V2 lineage, got %+v", outHookOcc)
	}
	if outHookW.MarkerGen != "gen-abc" || outHookW.Source != "" || outHookW.ProcessPID != 0 || outHookW.ReadEligible {
		t.Fatalf("expected hook witness V1 preserved minus V2 fields, got %+v", outHookW)
	}
}

func TestStagedRefJSONSevenDayRetentionInReapAndAccount(t *testing.T) {
	// P2-1 regression: reapAndAccount must keep file-*.json for 7d while reaping img-*.png at 6h.
	dir := filepath.Join(t.TempDir(), "stage")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	stager, err := newImageStager(dir)
	if err != nil {
		t.Fatal(err)
	}
	stager.now = func() time.Time { return now }

	imgPath := filepath.Join(dir, "img-0123456789abcdef0123456789abcdef.png")
	refPath := filepath.Join(dir, "file-0123456789abcdef0123456789abcdef.json")
	if err := os.WriteFile(imgPath, []byte("png"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(refPath, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	sevenHoursAgo := now.Add(-7 * time.Hour)
	_ = os.Chtimes(imgPath, sevenHoursAgo, sevenHoursAgo)
	_ = os.Chtimes(refPath, sevenHoursAgo, sevenHoursAgo)

	if _, _, err := stager.reapAndAccount(0, false); err != nil {
		t.Fatalf("reapAndAccount at +7h: %v", err)
	}
	if _, err := os.Stat(imgPath); !os.IsNotExist(err) {
		t.Fatalf("expected 7h-old image reaped, err=%v", err)
	}
	if _, err := os.Stat(refPath); err != nil {
		t.Fatalf("expected 7h-old ref JSON preserved under 7d TTL, err=%v", err)
	}

	eightDaysAgo := now.Add(-8 * 24 * time.Hour)
	_ = os.Chtimes(refPath, eightDaysAgo, eightDaysAgo)
	if _, _, err := stager.reapAndAccount(0, false); err != nil {
		t.Fatalf("reapAndAccount at +8d: %v", err)
	}
	if _, err := os.Stat(refPath); !os.IsNotExist(err) {
		t.Fatalf("expected 8d-old ref JSON reaped, err=%v", err)
	}
}

func TestSupersededHookMarkerFailsClosedAndMissingMetadataUnavailable(t *testing.T) {
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	homeDir := filepath.Join(root, "home")
	projectDir := filepath.Join(root, "proj")
	sessionsDir := filepath.Join(homeDir, ".claude", "sessions")
	presenceDir := filepath.Join(homeDir, ".gemini", "antigravity-cli", "presence")
	for _, d := range []string{procRoot, sessionsDir, presenceDir, projectDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	uid := uint32(os.Geteuid())
	const ttyNr = 34950
	writeFakeProc(t, procRoot, 700, 1, 700, ttyNr, 701, "bash", 1000, projectDir, nil)
	writeFakeProc(t, procRoot, 701, 700, 701, ttyNr, 701, "claude", 77001, projectDir, nil)
	writeFakeProc(t, procRoot, 710, 1, 710, ttyNr+1, 711, "bash", 1001, projectDir, nil)
	writeFakeProc(t, procRoot, 711, 710, 711, ttyNr+1, 711, "agy", 77002, projectDir, nil)

	env := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     homeDir,
		expectedUID: uid,
	}
	// Missing <pid>.json for a live foreground claude while ~/.claude/sessions exists
	// must return discoveryUnavailable (fail closed for guarded reconciliation).
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%1", 700, "claude", "", false); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for live claude missing <pid>.json, got %v", out)
	}
	// Live foreground agy with zero open presence locks while presence dir exists
	// must also return discoveryUnavailable.
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%2", 710, "antigravity", "", false); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for live agy missing lock, got %v", out)
	}

	// Superseded marker generation registry must immediately reject stale genA
	// even if successor B's metadata later disappears.
	srv := &Server{}
	srv.recordSupersededMarkerGen("%9", "gen-A")
	if !srv.isSupersededMarkerGen("%9", "gen-A") {
		t.Fatal("expected (%9, gen-A) to be marked superseded")
	}
	if srv.isSupersededMarkerGen("%9", "gen-B") || srv.isSupersededMarkerGen("%10", "gen-A") {
		t.Fatal("unrelated pane/gen must not be marked superseded")
	}
	code, _, err := srv.verifyAgentPaneOccupancy(
		config.TmuxServer{Label: "default"},
		proto.Authority{SessionID: "$1", UID: uid},
		"%9",
		"gen-A",
		"claude",
		"conv-A",
		false,
	)
	if code != "conversation_changed" || err == nil {
		t.Fatalf("expected superseded gen-A rejected with conversation_changed, got code=%q err=%v", code, err)
	}

	// Verify ring bound evicts oldest entries cleanly without unbounded growth.
	for i := 0; i < maxSupersededAgentGens+10; i++ {
		srv.recordSupersededMarkerGen("%9", fmt.Sprintf("gen-ring-%d", i))
	}
	if srv.isSupersededMarkerGen("%9", "gen-A") {
		t.Fatal("expected oldest superseded generation evicted after ring cap")
	}
	if !srv.isSupersededMarkerGen("%9", fmt.Sprintf("gen-ring-%d", maxSupersededAgentGens+9)) {
		t.Fatal("expected newest superseded generation retained")
	}

	// R3 P1 regression: nested same-provider foreground processes MUST return
	// discoveryUnavailable (NOT discoveryNotPresent), so guarded snapshots fail
	// closed instead of accepting a stale hook marker!
	writeFakeProc(t, procRoot, 720, 1, 720, ttyNr+2, 721, "bash", 1002, projectDir, nil)
	writeFakeProc(t, procRoot, 721, 720, 721, ttyNr+2, 721, "claude", 77010, projectDir, nil)
	writeFakeProc(t, procRoot, 722, 721, 721, ttyNr+2, 721, "claude", 77011, projectDir, nil)
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%3", 720, "claude", "", false); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for nested foreground claude processes, got %v", out)
	}
	if batch := discoverBatchAgents(context.Background(), env, []discoveryCandidate{{Key: "nested-cc", PaneID: "%3", PanePID: 720, Kind: "claude"}}, nil).Matched; len(batch) != 0 {
		t.Fatalf("ambiguous nested foreground claude must not bind in batch discovery: %+v", batch)
	}

	writeFakeProc(t, procRoot, 730, 1, 730, ttyNr+3, 731, "bash", 1003, projectDir, nil)
	writeFakeProc(t, procRoot, 731, 730, 731, ttyNr+3, 731, "agy", 77020, projectDir, nil)
	writeFakeProc(t, procRoot, 732, 731, 731, ttyNr+3, 731, "agy", 77021, projectDir, nil)
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%4", 730, "antigravity", "", false); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for nested foreground agy processes, got %v", out)
	}

	// Also verify reconcileHookedAgentPane catches in-process A -> B conversation switch
	// even while hooked claude temporarily yielded foreground TPGID to a child shell,
	// AND fails closed when hooked claude yields foreground to a DIFFERENT claude process
	// in a separate process group (both with and without the nested process's metadata).
	writeFakeProc(t, procRoot, 740, 1, 740, ttyNr+4, 742, "bash", 1004, projectDir, nil)
	writeFakeProc(t, procRoot, 741, 740, 741, ttyNr+4, 742, "claude", 77030, projectDir, nil)
	writeFakeProc(t, procRoot, 742, 741, 742, ttyNr+4, 742, "bash", 77031, projectDir, nil)
	switchedJSON := fmt.Sprintf(`{"pid":741,"procStart":"77030","sessionId":"99999999-9999-4999-8999-999999999999","cwd":%q,"kind":"interactive","tmux":"session:@1.%%5"}`, projectDir)
	if err := os.WriteFile(filepath.Join(sessionsDir, "741.json"), []byte(switchedJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%5", 740, "claude", "", false); out != discoveryNotPresent {
		t.Fatalf("expected discoveryNotPresent when child bash owns foreground TPGID, got %v", out)
	}
	disc, out := reconcileHookedAgentPane(context.Background(), env, "%5", 740, "claude", 741, 77030)
	if out != discoveryMatched || disc.ID != "99999999-9999-4999-8999-999999999999" {
		t.Fatalf("expected reconcileHookedAgentPane to detect switched conversation B, got out=%v disc=%+v", out, disc)
	}

	// R4 P1 regression: hooked claude (751) yields foreground to nested claude (752)
	// in its own process group (TPGID=752). Must fail closed (discoveryUnavailable)
	// BOTH when 752 has valid metadata AND after 752's metadata disappears!
	writeFakeProc(t, procRoot, 750, 1, 750, ttyNr+5, 752, "bash", 1005, projectDir, nil)
	writeFakeProc(t, procRoot, 751, 750, 751, ttyNr+5, 752, "claude", 77040, projectDir, nil)
	writeFakeProc(t, procRoot, 752, 751, 752, ttyNr+5, 752, "claude", 77041, projectDir, nil)
	nestedJSON := fmt.Sprintf(`{"pid":752,"procStart":"77041","sessionId":"88888888-8888-4888-8888-888888888888","cwd":%q,"kind":"interactive","tmux":"session:@1.%%6"}`, projectDir)
	if err := os.WriteFile(filepath.Join(sessionsDir, "752.json"), []byte(nestedJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, out := reconcileHookedAgentPane(context.Background(), env, "%6", 750, "claude", 751, 77040); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable when nested foreground claude in separate pgrp owns pane (with metadata), got %v", out)
	}
	_ = os.Remove(filepath.Join(sessionsDir, "752.json"))
	if _, out := reconcileHookedAgentPane(context.Background(), env, "%6", 750, "claude", 751, 77040); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable when nested foreground claude in separate pgrp owns pane (without metadata), got %v", out)
	}
}

func TestDiscoverAntigravityViaProcLocksFallback(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("chmod 0000 does not trigger EACCES when running as root")
	}
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	homeDir := filepath.Join(root, "home")
	projectDir := filepath.Join(root, "proj")
	presenceDir := filepath.Join(homeDir, ".gemini", "antigravity-cli", "presence")
	for _, d := range []string{procRoot, presenceDir, projectDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	uuid1 := "bf2d070e-473e-4cb9-b8d4-431580f5e1c2"
	uuid2 := "a32391d0-8c0c-4473-ada0-e9b648b943fc"
	lock1 := filepath.Join(presenceDir, uuid1+".lock")
	lock2 := filepath.Join(presenceDir, uuid2+".lock")
	if err := os.WriteFile(lock1, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock2, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	fi1, err := os.Lstat(lock1)
	if err != nil {
		t.Fatal(err)
	}
	fi2, err := os.Lstat(lock2)
	if err != nil {
		t.Fatal(err)
	}
	st1 := fi1.Sys().(*syscall.Stat_t)
	st2 := fi2.Sys().(*syscall.Stat_t)
	maj1, min1 := linuxDevMajor(uint64(st1.Dev)), linuxDevMinor(uint64(st1.Dev))
	maj2, min2 := linuxDevMajor(uint64(st2.Dev)), linuxDevMinor(uint64(st2.Dev))

	locksContent := fmt.Sprintf(
		"1: FLOCK  ADVISORY  WRITE 801 %02x:%02x:%d 0 EOF\n"+
			"2: POSIX  ADVISORY  READ 801 %02x:%02x:%d 0 EOF\n"+
			"3: -> FLOCK  ADVISORY  WRITE 801 %02x:%02x:%d 0 EOF\n"+
			"4: FLOCK  ADVISORY  WRITE 802 %02x:%02x:%d 0 EOF\n"+
			"5: FLOCK  ADVISORY  WRITE 802 %02x:%02x:%d 0 EOF\n",
		maj1, min1, st1.Ino,
		maj2, min2, st2.Ino,
		maj2, min2, st2.Ino,
		maj1, min1, st1.Ino,
		maj2, min2, st2.Ino,
	)
	if err := os.WriteFile(filepath.Join(procRoot, "locks"), []byte(locksContent), 0o644); err != nil {
		t.Fatal(err)
	}

	uid := uint32(os.Geteuid())
	const ttyBase = 35100
	// PID 801: unique FLOCK match (POSIX & blocked waiter on lock2 ignored); no /proc/cwd -> fallback to PaneRawPath.
	writeFakeProc(t, procRoot, 800, 1, 800, ttyBase, 801, "bash", 1000, "", nil)
	writeFakeProc(t, procRoot, 801, 800, 801, ttyBase, 801, "agy", 2000, "", nil)
	// PID 802: two distinct FLOCK presence locks -> ambiguous -> discoveryUnavailable.
	writeFakeProc(t, procRoot, 810, 1, 810, ttyBase+1, 802, "bash", 1001, "", nil)
	writeFakeProc(t, procRoot, 802, 810, 802, ttyBase+1, 802, "agy", 2001, "", nil)
	// PID 803: zero FLOCK presence locks -> discoveryUnavailable.
	writeFakeProc(t, procRoot, 820, 1, 820, ttyBase+2, 803, "bash", 1002, "", nil)
	writeFakeProc(t, procRoot, 803, 820, 803, ttyBase+2, 803, "agy", 2002, "", nil)

	for _, pid := range []int{801, 802, 803} {
		fdDir := filepath.Join(procRoot, strconv.Itoa(pid), "fd")
		if err := os.Chmod(fdDir, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(fdDir, 0o755) })
	}

	env := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     homeDir,
		expectedUID: uid,
	}
	got := discoverBatchAgents(context.Background(), env, []discoveryCandidate{
		{Key: "p1", PaneID: "%1", PanePID: 800, Kind: "antigravity", PaneRawPath: projectDir},
		{Key: "p2", PaneID: "%2", PanePID: 810, Kind: "antigravity", PaneRawPath: projectDir},
		{Key: "p3", PaneID: "%3", PanePID: 820, Kind: "antigravity", PaneRawPath: projectDir},
	}, nil).Matched
	d1, ok := got["p1"]
	if !ok || d1.ID != uuid1 || d1.LaunchCWD != projectDir || d1.PID != 801 || d1.Start != 2000 {
		t.Fatalf("expected p1 resolved via /proc/locks fallback with PaneRawPath CWD, got %+v", got)
	}
	if _, ok := got["p2"]; ok {
		t.Fatalf("ambiguous 2-lock /proc/locks process must not resolve: %+v", got["p2"])
	}
	if _, ok := got["p3"]; ok {
		t.Fatalf("unlocking agy process must not resolve: %+v", got["p3"])
	}
	if disc, out := discoverSinglePaneAgent(context.Background(), env, "%1", 800, "antigravity", "", false); out != discoveryMatched || disc.ID != uuid1 {
		t.Fatalf("expected single-pane /proc/locks match, got out=%v disc=%+v", out, disc)
	}
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%2", 810, "antigravity", "", false); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for ambiguous /proc/locks, got %v", out)
	}
	if _, out := discoverSinglePaneAgent(context.Background(), env, "%3", 820, "antigravity", "", false); out != discoveryUnavailable {
		t.Fatalf("expected discoveryUnavailable for unlocked live agy, got %v", out)
	}
}

func TestCodexDiscoveryPaneRawPathFallback(t *testing.T) {
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	homeDir := filepath.Join(root, "home")
	longBase := filepath.Join(root, "long",
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
		"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd")
	longA := filepath.Join(longBase, "dirA")
	longB := filepath.Join(longBase, "dirB")
	for _, d := range []string{procRoot, homeDir, longA, longB} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	uid := uint32(os.Geteuid())
	// Intentionally pass empty cwd so /proc/901/cwd does not exist (simulating cross-GID EACCES).
	writeFakeProc(t, procRoot, 900, 1, 900, 35200, 901, "bash", 1000, "", nil)
	writeFakeProc(t, procRoot, 901, 900, 901, 35200, 901, "codex", 2000, "", nil)

	env := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     homeDir,
		expectedUID: uid,
		queryCodexDaemon: func(context.Context, string, uint32) ([]codexLoadedThread, bool) {
			return []codexLoadedThread{
				{
					ID:      "01a2991c-0010-7000-8000-000000000010",
					CWD:     longA[:256],
					NormCWD: evalCleanPath(longA),
					Name:    "Cross GID task",
					State:   proto.AgentStateIdle,
				},
				{
					ID:      "01a2991c-0011-7000-8000-000000000011",
					CWD:     longB[:256],
					NormCWD: evalCleanPath(longB),
					Name:    "Other dir task",
					State:   proto.AgentStateIdle,
				},
			}, true
		},
	}
	got := discoverBatchAgents(context.Background(), env, []discoveryCandidate{
		{Key: "cxFallback", PaneID: "%1", PanePID: 900, Kind: "codex", PaneRawPath: longA, PaneTitle: "Cross GID task | dirA"},
	}, nil).Matched
	d, ok := got["cxFallback"]
	if !ok || d.ID != "01a2991c-0010-7000-8000-000000000010" || d.PID != 901 || d.Start != 2000 {
		t.Fatalf("expected Codex match via PaneRawPath fallback, got %+v", got)
	}

	// Wave 1 P1-2: newer Claude session-file state beats stale hook "working" state.
	hookOcc := &proto.AgentOccupant{Kind: "claude", ID: "c-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: 1000}
	hookW := &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-1", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceHook, ProcessPID: 500, ProcessStart: 9000, ReadEligible: true}
	freshDisc := discoveredAgent{Kind: "claude", ID: "c-1", State: proto.AgentStateIdle, ReportedAt: 1015, Source: proto.AgentWitnessSourceProcess, PID: 500, Start: 9000}
	updatedOcc, updatedW := applyDiscoveredAgent("%1", hookOcc, hookW, freshDisc)
	if updatedOcc.State != proto.AgentStateIdle || updatedOcc.ReportedAt != 1015 || !updatedW.ReadEligible {
		t.Fatalf("expected newer session-file idle state to beat stale hook working state while keeping hook fence, got occ=%+v w=%+v", updatedOcc, updatedW)
	}
	// Older session-file state must NOT overwrite a newer hook state.
	staleDisc := discoveredAgent{Kind: "claude", ID: "c-1", State: proto.AgentStateWorking, ReportedAt: 990, Source: proto.AgentWitnessSourceProcess, PID: 500, Start: 9000}
	keptOcc, _ := applyDiscoveredAgent("%1", updatedOcc, updatedW, staleDisc)
	if keptOcc.State != proto.AgentStateIdle {
		t.Fatalf("older session-file state must not override newer hook state, got %+v", keptOcc)
	}

	// Wave 1 P2: nested foreground Codex process over suspended hooked Codex fails closed.
	writeFakeProc(t, procRoot, 910, 1, 910, 35201, 912, "bash", 1001, "", nil)
	writeFakeProc(t, procRoot, 911, 910, 911, 35201, 912, "codex", 2011, "", nil)
	writeFakeProc(t, procRoot, 912, 911, 912, 35201, 912, "codex", 2012, "", nil)
	if _, out := reconcileHookedAgentPane(context.Background(), env, "%9", 910, "codex", 911, 2011); out != discoveryUnavailable {
		t.Fatalf("expected nested foreground codex over hooked codex to fail closed (discoveryUnavailable), got %v", out)
	}

	// Wave 1 P2: raw thread names with leading symbols or "Action required" still match.
	for _, title := range []string{"⚡ Speed up build", "✓ Done checklist", "Action required docs"} {
		if !codexTitleMatches(title, title) {
			t.Fatalf("expected exact raw Codex title %q to match itself", title)
		}
		if !codexTitleMatches("⠋ "+title+" | repo", title) {
			t.Fatalf("expected spinner-prefixed Codex title for %q to match", title)
		}
	}
}

func TestDiscoverBatchSkipsProcScanForHookOnlyCodexAndSharesProcLocksOnce(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("chmod 0000 does not trigger EACCES when running as root")
	}
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	homeDir := filepath.Join(root, "home")
	projectDir := filepath.Join(root, "proj")
	presenceDir := filepath.Join(homeDir, ".gemini", "antigravity-cli", "presence")
	for _, d := range []string{procRoot, presenceDir, projectDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	uid := uint32(os.Geteuid())

	// 1. Hook-only Codex candidate batch MUST skip /proc enumeration entirely.
	var procScans atomic.Int32
	var locksReads atomic.Int32
	env := agentDiscoveryEnv{
		procRoot:        procRoot,
		homeDir:         homeDir,
		expectedUID:     uid,
		onProcScan:      func() { procScans.Add(1) },
		onProcLocksRead: func() { locksReads.Add(1) },
	}
	hookOnly := discoverBatchAgents(context.Background(), env, []discoveryCandidate{
		{Key: "cx1", PaneID: "%1", PanePID: 100, Kind: "codex", LiveMarker: &proto.AgentMarker{Kind: "codex", ID: "01a2991c-0001-7000-8000-000000000001"}},
		{Key: "cx2", PaneID: "%2", PanePID: 101, Kind: "codex", LiveMarker: &proto.AgentMarker{Kind: "codex", ID: "01a2991c-0002-7000-8000-000000000002"}},
	}, nil)
	if procScans.Load() != 0 {
		t.Fatalf("hook-only Codex batch scanned /proc %d times, want 0", procScans.Load())
	}
	if len(hookOnly.Matched) != 0 || len(hookOnly.Unavailable) != 0 {
		t.Fatalf("unexpected result for hook-only Codex batch: %+v", hookOnly)
	}

	// 2. Multiple Antigravity panes hitting /proc/<pid>/fd EACCES MUST read/parse /proc/locks ONCE per batch.
	uuid1 := "bf2d070e-473e-4cb9-b8d4-431580f5e1c2"
	uuid2 := "a32391d0-8c0c-4473-ada0-e9b648b943fc"
	uuid3 := "11111111-2222-4333-8444-555555555555"
	var st [3]*syscall.Stat_t
	for i, u := range []string{uuid1, uuid2, uuid3} {
		p := filepath.Join(presenceDir, u+".lock")
		if err := os.WriteFile(p, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		fi, err := os.Lstat(p)
		if err != nil {
			t.Fatal(err)
		}
		st[i] = fi.Sys().(*syscall.Stat_t)
	}
	locksContent := fmt.Sprintf(
		"1: FLOCK ADVISORY WRITE 901 %02x:%02x:%d 0 EOF\n"+
			"2: FLOCK ADVISORY WRITE 911 %02x:%02x:%d 0 EOF\n"+
			"3: FLOCK ADVISORY WRITE 921 %02x:%02x:%d 0 EOF\n",
		linuxDevMajor(uint64(st[0].Dev)), linuxDevMinor(uint64(st[0].Dev)), st[0].Ino,
		linuxDevMajor(uint64(st[1].Dev)), linuxDevMinor(uint64(st[1].Dev)), st[1].Ino,
		linuxDevMajor(uint64(st[2].Dev)), linuxDevMinor(uint64(st[2].Dev)), st[2].Ino,
	)
	if err := os.WriteFile(filepath.Join(procRoot, "locks"), []byte(locksContent), 0o644); err != nil {
		t.Fatal(err)
	}
	for i, base := range []int{900, 910, 920} {
		writeFakeProc(t, procRoot, base, 1, base, uint64(36000+i), base+1, "bash", uint64(1000+i), "", nil)
		writeFakeProc(t, procRoot, base+1, base, base+1, uint64(36000+i), base+1, "agy", uint64(2000+i), "", nil)
		fdDir := filepath.Join(procRoot, strconv.Itoa(base+1), "fd")
		if err := os.Chmod(fdDir, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(fdDir, 0o755) })
	}

	batch := discoverBatchAgents(context.Background(), env, []discoveryCandidate{
		{Key: "a1", PaneID: "%1", PanePID: 900, Kind: "antigravity", PaneRawPath: projectDir},
		{Key: "a2", PaneID: "%2", PanePID: 910, Kind: "antigravity", PaneRawPath: projectDir},
		{Key: "a3", PaneID: "%3", PanePID: 920, Kind: "antigravity", PaneRawPath: projectDir},
	}, nil)
	if procScans.Load() != 1 {
		t.Fatalf("expected 1 /proc scan for 3 agy panes, got %d", procScans.Load())
	}
	if locksReads.Load() != 1 {
		t.Fatalf("expected /proc/locks to be parsed ONCE per batch across 3 agy panes, got %d", locksReads.Load())
	}
	if batch.Matched["a1"].ID != uuid1 || batch.Matched["a2"].ID != uuid2 || batch.Matched["a3"].ID != uuid3 {
		t.Fatalf("shared /proc/locks cache mismatched IDs: %+v", batch.Matched)
	}
}

func TestProbeInferredCodexProcessDeathVsStillRunningAndAgentProbe(t *testing.T) {
	root := t.TempDir()
	procRoot := filepath.Join(root, "proc")
	if err := os.MkdirAll(procRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	uid := uint32(os.Geteuid())

	// Alive matching process: PID 501, start 7001.
	writeFakeProc(t, procRoot, 501, 1, 501, 35300, 501, "codex", 7001, "", nil)
	// Recycled PID: PID 502 has different start time 9999 (witness expected 7002).
	writeFakeProc(t, procRoot, 502, 1, 502, 35301, 502, "bash", 9999, "", nil)
	// Zombie process: PID 503 with matching start 7003 but state 'Z'.
	zombieDir := filepath.Join(procRoot, "503")
	if err := os.MkdirAll(zombieDir, 0o755); err != nil {
		t.Fatal(err)
	}
	zombieStat := "503 (codex) Z 1 503 503 35302 503 0 0 0 0 0 0 0 0 0 20 0 1 0 7003 0 0\n"
	if err := os.WriteFile(filepath.Join(zombieDir, "stat"), []byte(zombieStat), 0o644); err != nil {
		t.Fatal(err)
	}
	// PID 504 does not exist (ENOENT -> definitively dead).

	env := agentDiscoveryEnv{
		procRoot:    procRoot,
		homeDir:     root,
		expectedUID: uid,
	}

	// Still running -> MUST stay discoveryUnavailable (never infer single-pane thread!).
	if got := probeInferredCodexProcess(context.Background(), env, "proc-501-7001"); got != discoveryUnavailable {
		t.Fatalf("still-running inferred Codex must return discoveryUnavailable, got %v", got)
	}
	// Non-synthetic generation -> discoveryUnavailable.
	if got := probeInferredCodexProcess(context.Background(), env, "hook-gen-1"); got != discoveryUnavailable {
		t.Fatalf("non-synthetic generation must return discoveryUnavailable, got %v", got)
	}
	// Recycled PID (start mismatch) -> definitive death (discoveryNotPresent).
	if got := probeInferredCodexProcess(context.Background(), env, "proc-502-7002"); got != discoveryNotPresent {
		t.Fatalf("recycled PID inferred Codex must return discoveryNotPresent, got %v", got)
	}
	// Zombie state -> definitive death (discoveryNotPresent).
	if got := probeInferredCodexProcess(context.Background(), env, "proc-503-7003"); got != discoveryNotPresent {
		t.Fatalf("zombie inferred Codex must return discoveryNotPresent, got %v", got)
	}
	// Missing PID (ENOENT) -> definitive death (discoveryNotPresent).
	if got := probeInferredCodexProcess(context.Background(), env, "proc-504-7004"); got != discoveryNotPresent {
		t.Fatalf("missing PID inferred Codex must return discoveryNotPresent, got %v", got)
	}
	// Unreadable /proc/<pid>/stat (non-ENOENT) -> conservative discoveryUnavailable.
	if os.Geteuid() != 0 {
		writeFakeProc(t, procRoot, 505, 1, 505, 35303, 505, "codex", 7005, "", nil)
		statPath := filepath.Join(procRoot, "505", "stat")
		if err := os.Chmod(statPath, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(statPath, 0o644) })
		if got := probeInferredCodexProcess(context.Background(), env, "proc-505-7005"); got != discoveryUnavailable {
			t.Fatalf("unreadable /proc stat must fail closed as discoveryUnavailable, got %v", got)
		}
	}

	// End-to-end broker agentProbe against disposable tmux with inactive pane.
	d := newDisposable(t)
	d.tmux.Label = "main"
	d.run("new-session", "-d", "-s", "work", "sh")
	inactivePane := d.run("display-message", "-p", "-t", "=work:", "#{pane_id}")
	activePane := d.run("split-window", "-P", "-F", "#{pane_id}", "-t", "=work:", "sh")
	d.run("select-pane", "-t", activePane)

	srv := &Server{
		config: config.Broker{Realm: "test", Servers: []config.TmuxServer{d.tmux}},
		discoveryEnv: func(uint32) agentDiscoveryEnv {
			return env
		},
	}
	inv := srv.inventoryServer(d.tmux, 32)
	var auth proto.Authority
	for _, sess := range inv.Sessions {
		if sess.Name == "work" {
			auth = sess.Authority
			break
		}
	}
	if auth.SessionID == "" {
		t.Fatalf("work session missing from inventory: %+v", inv.Sessions)
	}

	runProbe := func(agentGen string) string {
		t.Helper()
		var wire bytes.Buffer
		srv.agentProbe(&lockedWriter{w: &wire}, proto.Control{
			Type:      proto.ControlAgentProbe,
			Authority: &auth,
			Pane:      inactivePane,
			AgentGen:  agentGen,
			AgentKind: "codex",
			AgentID:   "01a2991c-0001-7000-8000-000000000001",
		})
		frame, err := proto.ReadFrame(&wire)
		if err != nil {
			t.Fatalf("read probe reply: %v", err)
		}
		ctrl, err := proto.DecodeControl(frame.Payload)
		if err != nil || ctrl.Type != proto.ControlAgentProbeOK {
			t.Fatalf("unexpected probe reply: %+v err=%v", ctrl, err)
		}
		return ctrl.Mode
	}

	if mode := runProbe("proc-504-7004"); mode != proto.AgentWitnessAbsent {
		t.Fatalf("dead inferred Codex on inactive pane: mode=%q want %q", mode, proto.AgentWitnessAbsent)
	}
	if mode := runProbe("proc-502-7002"); mode != proto.AgentWitnessAbsent {
		t.Fatalf("recycled PID inferred Codex on inactive pane: mode=%q want %q", mode, proto.AgentWitnessAbsent)
	}
	if mode := runProbe("proc-501-7001"); mode != proto.AgentWitnessUnavailable {
		t.Fatalf("still-running inferred Codex on inactive pane: mode=%q want %q", mode, proto.AgentWitnessUnavailable)
	}

	// Inactive-pane inferred-to-hook upgrade on the EXACT same live (PID, Start)
	// and conversation ID must return AgentWitnessCorroborated (never absent/exited).
	panePIDRaw := d.run("display-message", "-p", "-t", inactivePane, "#{pane_pid}")
	inactivePanePID, err := strconv.Atoi(panePIDRaw)
	if err != nil || inactivePanePID <= 0 {
		t.Fatalf("parse inactivePanePID %q: %v", panePIDRaw, err)
	}
	// Put pane shell (inactivePanePID) and foreground codex child (PID 501, start 7001)
	// in fake procRoot on the same controlling TTY so both marker corroboration and
	// reconcileHookedAgentPane succeed against the exact live process.
	writeFakeProc(t, procRoot, inactivePanePID, 1, inactivePanePID, 35300, 501, "sh", 1000, "", nil)
	writeFakeProc(t, procRoot, 501, inactivePanePID, 501, 35300, 501, "codex", 7001, "", nil)

	hookSameConv := fmt.Sprintf(`{"v":1,"kind":"codex","id":"01a2991c-0001-7000-8000-000000000001","pane":%q,"pid":501,"start":7001,"gen":"501-7001-hook"}`, inactivePane)
	d.run("set-option", "-p", "-t", inactivePane, proto.AgentMarkerOption, hookSameConv)
	if mode := runProbe("proc-501-7001"); mode != proto.AgentWitnessCorroborated {
		t.Fatalf("live inferred-to-hook upgrade on same (PID,Start,ID) must corroborate: mode=%q want %q", mode, proto.AgentWitnessCorroborated)
	}

	// Guarded agent_snapshot (allowProcessWitness=false) must STILL reject mismatched
	// synthetic generation even on the same live process (never weakens read fence).
	if code, _, _ := srv.verifyAgentPaneOccupancy(d.tmux, auth, inactivePane, "proc-501-7001", "codex", "01a2991c-0001-7000-8000-000000000001", false); code != "conversation_changed" {
		t.Fatalf("guarded snapshot with synthetic proc gen must still fail closed, got code=%q", code)
	}

	// Hook on same (PID,Start) for a DIFFERENT conversation ID must return absent.
	hookDiffConv := fmt.Sprintf(`{"v":1,"kind":"codex","id":"01a2991c-9999-7000-8000-000000009999","pane":%q,"pid":501,"start":7001,"gen":"501-7001-hook2"}`, inactivePane)
	d.run("set-option", "-p", "-t", inactivePane, proto.AgentMarkerOption, hookDiffConv)
	if mode := runProbe("proc-501-7001"); mode != proto.AgentWitnessAbsent {
		t.Fatalf("hook for different conversation ID must report absent: mode=%q want %q", mode, proto.AgentWitnessAbsent)
	}

	// Hook on a DIFFERENT live (PID,Start) for the same conversation ID must return absent.
	writeFakeProc(t, procRoot, inactivePanePID, 1, inactivePanePID, 35300, 509, "sh", 1000, "", nil)
	writeFakeProc(t, procRoot, 509, inactivePanePID, 509, 35300, 509, "codex", 7009, "", nil)
	hookDiffPID := fmt.Sprintf(`{"v":1,"kind":"codex","id":"01a2991c-0001-7000-8000-000000000001","pane":%q,"pid":509,"start":7009,"gen":"509-7009-hook"}`, inactivePane)
	d.run("set-option", "-p", "-t", inactivePane, proto.AgentMarkerOption, hookDiffPID)
	if mode := runProbe("proc-501-7001"); mode != proto.AgentWitnessAbsent {
		t.Fatalf("hook on different live PID must report absent: mode=%q want %q", mode, proto.AgentWitnessAbsent)
	}
}
