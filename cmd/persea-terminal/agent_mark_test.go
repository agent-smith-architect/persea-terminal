package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/proto"
)

func TestSelectAgentCandidateForegroundAndNestedParentGuard(t *testing.T) {
	t.Parallel()
	const paneTTY = uint64(34821)
	procs := map[int]procStatEntry{
		100: {PID: 100, Comm: "bash", State: "S", PPID: 1, PGRP: 100, TTYNr: paneTTY, TPGID: 200, StartTime: 1000, UID: 1000},
		200: {PID: 200, Comm: "agy", State: "S", PPID: 100, PGRP: 200, TTYNr: paneTTY, TPGID: 200, StartTime: 2000, UID: 1000},
		201: {PID: 201, Comm: "sh", State: "S", PPID: 200, PGRP: 200, TTYNr: 0, TPGID: 0, StartTime: 2010, UID: 1000},
		202: {PID: 202, Comm: "persea-agy-hook", State: "S", PPID: 201, PGRP: 200, TTYNr: 0, TPGID: 0, StartTime: 2020, UID: 1000},
		// Background child sharing paneTTY with different process group (PGRP 250 != TPGID 200):
		250: {PID: 250, Comm: "codex", State: "S", PPID: 100, PGRP: 250, TTYNr: paneTTY, TPGID: 200, StartTime: 2500, UID: 1000},
		// Headless sub-agent chain spawned by interactive agy (PID 200):
		300: {PID: 300, Comm: "sh", State: "S", PPID: 200, PGRP: 300, TTYNr: 0, TPGID: 0, StartTime: 3000, UID: 1000},
		301: {PID: 301, Comm: "agy", State: "S", PPID: 300, PGRP: 300, TTYNr: 0, TPGID: 0, StartTime: 3010, UID: 1000},
		302: {PID: 302, Comm: "sh", State: "S", PPID: 301, PGRP: 300, TTYNr: 0, TPGID: 0, StartTime: 3020, UID: 1000},
		303: {PID: 303, Comm: "persea-agy-hook", State: "S", PPID: 302, PGRP: 300, TTYNr: 0, TPGID: 0, StartTime: 3030, UID: 1000},
		// Nested interactive child sharing paneTTY beneath already-marked agy:
		400: {PID: 400, Comm: "codex", State: "S", PPID: 200, PGRP: 200, TTYNr: paneTTY, TPGID: 200, StartTime: 4000, UID: 1000},
		401: {PID: 401, Comm: "sh", State: "S", PPID: 400, PGRP: 200, TTYNr: paneTTY, TPGID: 200, StartTime: 4010, UID: 1000},
	}
	reader := func(pid int) (procStatEntry, error) {
		e, ok := procs[pid]
		if !ok {
			return procStatEntry{}, errors.New("not found")
		}
		return e, nil
	}

	// 1. Interactive foreground agy hook -> eligible.
	chain, ok := collectAncestorsToPane(202, 100, 1000, reader)
	if !ok {
		t.Fatal("expected interactive hook chain to reach pane_pid")
	}
	cand := selectAgentCandidate(chain, false)
	if cand.PID != 200 || !isForegroundOnPaneTTY(cand, 100, paneTTY, nil) {
		t.Fatalf("expected foreground agy pid 200, got %+v", cand)
	}

	// 2. Background process sharing controlling TTY -> refused by foreground check.
	bgChain, ok := collectAncestorsToPane(250, 100, 1000, reader)
	if !ok {
		t.Fatal("expected bg chain to reach pane_pid")
	}
	if isForegroundOnPaneTTY(selectAgentCandidate(bgChain, true), 100, paneTTY, nil) {
		t.Fatal("background process sharing pane TTY must be refused")
	}

	// 3. Headless sub-agent hook -> refused (TTYNr == 0).
	subChain, ok := collectAncestorsToPane(303, 100, 1000, reader)
	if !ok {
		t.Fatal("expected sub-agent chain to reach pane_pid")
	}
	if isForegroundOnPaneTTY(selectAgentCandidate(subChain, false), 100, paneTTY, nil) {
		t.Fatal("headless sub-agent must be refused")
	}

	// 4. Nested child sharing foreground TTY beneath live marked parent -> blocked.
	nestedChain, ok := collectAncestorsToPane(401, 100, 1000, reader)
	if !ok {
		t.Fatal("expected nested chain")
	}
	nestedCand := selectAgentCandidate(nestedChain, false)
	parentMarker := &proto.AgentMarker{Version: 1, Kind: "antigravity", ID: "parent-conv", Pane: "%5", PID: 200, Start: 2000}
	if !hasLiveMarkedParent(nestedChain, nestedCand, parentMarker, reader) {
		t.Fatal("expected nested child blocked by live marked parent")
	}
	if hasLiveMarkedParent(chain, cand, parentMarker, reader) {
		t.Fatal("parent updating itself must not be blocked")
	}
}

func TestStrictGenerationAndConversationFencing(t *testing.T) {
	t.Parallel()
	candP1 := procStatEntry{PID: 200, StartTime: 2000}
	candP2 := procStatEntry{PID: 300, StartTime: 3000}
	markerB := proto.AgentMarker{Version: 1, Kind: "antigravity", ID: "conv-B", Pane: "%5", PID: 200, Start: 2000, Gen: "gen-B"}

	// Delayed clear from conv-A / gen-A on the SAME PID must be REJECTED.
	if clearMarkerAllowed(markerB, candP1, "gen-A", "conv-A", false) {
		t.Fatal("stale gen-A/conv-A clear on same PID must be rejected")
	}
	if clearMarkerAllowed(markerB, candP1, "", "conv-A", false) {
		t.Fatal("stale conv-A clear on same PID must be rejected")
	}
	// Delayed clear from old process P1 after conv-A resumed in new process P2 must be REJECTED.
	markerResumed := proto.AgentMarker{Version: 1, Kind: "antigravity", ID: "conv-A", Pane: "%5", PID: 300, Start: 3000, Gen: "gen-P2"}
	if clearMarkerAllowed(markerResumed, candP1, "", "conv-A", false) {
		t.Fatal("old process P1 must not clear resumed conv-A in P2")
	}
	// Exact matching clear succeeds.
	if !clearMarkerAllowed(markerB, candP1, "gen-B", "conv-B", false) {
		t.Fatal("exact matching clear should succeed")
	}
	if !clearMarkerAllowed(markerResumed, candP2, "gen-P2", "conv-A", false) {
		t.Fatal("exact matching resumed clear should succeed")
	}

	// Delayed Stop (--update-only) for conv-A on SAME PID must NOT overwrite conv-B.
	if updateOnlyAllowed(&markerB, candP1, "antigravity", "", "conv-A") {
		t.Fatal("delayed Stop for conv-A must not overwrite conv-B on same PID")
	}
	if updateOnlyAllowed(&markerB, candP1, "antigravity", "gen-A", "conv-B") {
		t.Fatal("mismatched generation update-only must be rejected")
	}
	if !updateOnlyAllowed(&markerB, candP1, "antigravity", "gen-B", "conv-B") {
		t.Fatal("matching update-only should succeed")
	}
}

func TestAgentMarkQuietOutsideTmuxDoesNotRequireAgentSocket(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("PERSEA_AGENT_SOCKET", "")
	t.Setenv("PERSEA_URL", "")
	var out, errBuf bytes.Buffer
	if err := runAgentCommand([]string{"mark", "--kind", "antigravity", "--id", "c1", "--quiet"}, &out, &errBuf); err != nil {
		t.Fatalf("expected --quiet outside tmux to succeed silently, got: %v", err)
	}
	if err := runAgentCommand([]string{"mark", "--kind", "antigravity", "--id", "c1"}, &out, &errBuf); err == nil {
		t.Fatal("expected non-quiet mark outside tmux to fail")
	}
}

func TestAgentMarkLiveTmuxAtomicFencingWithoutForce(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	tmp, err := os.MkdirTemp("", "ptmark-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmp) })
	t.Setenv("PERSEA_AGENT_SOCKET", filepath.Join(tmp, "no-agent.sock"))
	sock := filepath.Join(tmp, "tmux.sock")

	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("tmux", append([]string{"-S", sock, "-f", "/dev/null"}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v failed: %v (%s)", args, err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	run("new-session", "-d", "-s", "demo", "sleep 30")
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", sock, "kill-server").Run() })

	meta := run("display-message", "-p", "-t", "demo", "#{pane_id}\t#{pane_pid}")
	parts := strings.Split(meta, "\t")
	paneID := parts[0]
	panePID, _ := strconv.Atoi(parts[1])

	// Register conv-A / gen-A.
	var out, errBuf bytes.Buffer
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "antigravity", "--id", "conv-A", "--role", "subagent", "--state", "working",
		"--cwd", "/tmp", "--title", "Task A", "--gen", "gen-A", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("mark A failed: %v", err)
	}
	// Replace with conv-B / gen-B on the exact same pane PID (simulating /new).
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "antigravity", "--id", "conv-B", "--state", "working", "--gen", "gen-B", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("mark B failed: %v", err)
	}

	// Delayed Stop (--update-only) for conv-A MUST NOT overwrite conv-B!
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "antigravity", "--id", "conv-A", "--state", "idle", "--update-only", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("update-only stale returned unexpected error: %v", err)
	}
	raw := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	m, ok := proto.DecodeAgentMarker([]byte(raw))
	if !ok || m.ID != "conv-B" || m.State != proto.AgentStateWorking || m.Gen != "gen-B" {
		t.Fatalf("delayed conv-A Stop clobbered conv-B: raw=%q decoded=%+v", raw, m)
	}

	// Atomic tmux if-shell CAS check: stale gen-A clear is a no-op; exact gen-B clear removes it!
	uid := uint32(os.Getuid())
	mutatedA, err := runFencedTmuxMutation(sock, paneID, uid, "gen-A", true, "")
	if err != nil {
		t.Fatalf("fenced clear gen-A error: %v", err)
	}
	if mutatedA {
		t.Fatalf("expected stale gen-A fenced clear to report mutated=false")
	}
	stillThere := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	if !strings.Contains(stillThere, "conv-B") {
		t.Fatalf("atomic CAS clear for stale gen-A erased conv-B: %q", stillThere)
	}
	mutatedB, err := runFencedTmuxMutation(sock, paneID, uid, "gen-B", true, "")
	if err != nil {
		t.Fatalf("fenced clear gen-B error: %v", err)
	}
	if !mutatedB {
		t.Fatalf("expected exact gen-B fenced clear to report mutated=true")
	}
	afterClear := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	if afterClear != "" {
		t.Fatalf("expected atomic CAS clear of gen-B to remove marker, got %q", afterClear)
	}

	// Real-tmux generation-less legacy CAS clear tests (P1-5):
	// 1. Must NOT match a numeric prefix (pid=12 vs pid=1234, start=56 vs start=5678).
	legacyJSON := `{"v":1,"kind":"claude","id":"leg-1","pane":"` + paneID + `","pid":1234,"start":5678}`
	run("set-option", "-p", "-t", paneID, proto.AgentMarkerOption, legacyJSON)
	if m, err := runFencedLegacyClear(sock, paneID, uid, 12, 5678); err != nil || m {
		t.Fatalf("numeric prefix PID 12 matched 1234: mutated=%v err=%v", m, err)
	}
	if m, err := runFencedLegacyClear(sock, paneID, uid, 1234, 56); err != nil || m {
		t.Fatalf("numeric prefix start 56 matched 5678: mutated=%v err=%v", m, err)
	}
	// 2. Exact match clears legacy generation-less marker cleanly.
	if m, err := runFencedLegacyClear(sock, paneID, uid, 1234, 5678); err != nil || !m {
		t.Fatalf("exact legacy CAS clear failed: mutated=%v err=%v", m, err)
	}
	if got := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}"); got != "" {
		t.Fatalf("legacy marker remained after exact CAS clear: %q", got)
	}
	// 3. Must NOT clear a newer marker that carries a generation field.
	genJSON := `{"v":1,"kind":"claude","id":"new-2","pane":"` + paneID + `","pid":1234,"start":5678,"gen":"gen-new"}`
	run("set-option", "-p", "-t", paneID, proto.AgentMarkerOption, genJSON)
	if m, err := runFencedLegacyClear(sock, paneID, uid, 1234, 5678); err != nil || m {
		t.Fatalf("legacy CAS cleared generation-bearing marker: mutated=%v err=%v", m, err)
	}
	if got := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}"); !strings.Contains(got, "gen-new") {
		t.Fatalf("generation-bearing marker was removed: %q", got)
	}

	// Same-PID sub-agent / worker role MUST NOT overwrite an active primary
	// conversation on the same pane process.
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "antigravity", "--id", "primary-conv", "--state", "working", "--gen", "gen-prim", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("mark primary failed: %v", err)
	}
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "antigravity", "--id", "sub-conv", "--role", "subagent", "--state", "working", "--quiet", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("quiet same-pid subagent should return nil, got: %v", err)
	}
	if got := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}"); !strings.Contains(got, "primary-conv") || strings.Contains(got, "sub-conv") {
		t.Fatalf("same-pid subagent clobbered active primary conversation: %q", got)
	}
	// ID-less same-PID worker mark MUST NOT downgrade the live primary's role either!
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "antigravity", "--role", "worker", "--state", "working", "--quiet", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("quiet same-pid id-less worker should return nil, got: %v", err)
	}
	if got := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}"); !strings.Contains(got, "primary-conv") || strings.Contains(got, `"role":"worker"`) {
		t.Fatalf("same-pid id-less worker downgraded active primary conversation: %q", got)
	}

	// Verify --parent-id and --relation are persisted into @persea_agent and preserved.
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "forked-child-1", "--parent-id", "parent-conv-0", "--relation", "fork",
		"--cwd", "/srv/original-launch", "--state", "working", "--gen", "gen-fork", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("mark with --parent-id failed: %v", err)
	}
	gotFork := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	if !strings.Contains(gotFork, `"parent_id":"parent-conv-0"`) || !strings.Contains(gotFork, `"rel":"fork"`) {
		t.Fatalf("expected parent_id and rel in @persea_agent, got: %q", gotFork)
	}

	// Wave 3A: subsequent event for the SAME conversation with a drifted --cwd
	// MUST preserve the original launch_cwd!
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "forked-child-1", "--cwd", "/srv/original-launch/subdir",
		"--state", "idle", "--update-only", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("same-conv update with drifted cwd failed: %v", err)
	}
	gotAfterDrift := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	mDrift, ok := proto.DecodeAgentMarker([]byte(gotAfterDrift))
	if !ok || mDrift.LaunchCWD != "/srv/original-launch" {
		t.Fatalf("same-conv update drifted launch_cwd: got %q (raw=%q)", mDrift.LaunchCWD, gotAfterDrift)
	}
	// --only-from-state attention MUST be a no-op while idle/working, and transition attention -> working!
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "forked-child-1", "--state", "working",
		"--update-only", "--only-from-state", "attention", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("only-from-state idle no-op failed: %v", err)
	}
	if mCheck, ok := proto.DecodeAgentMarker([]byte(run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}"))); !ok || mCheck.State != proto.AgentStateIdle {
		t.Fatalf("only-from-state attention unexpectedly mutated idle state: %+v", mCheck)
	}
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "forked-child-1", "--state", "attention", "--update-only", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("mark attention failed: %v", err)
	}
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "forked-child-1", "--state", "working",
		"--update-only", "--only-from-state", "attention", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("only-from-state attention clear failed: %v", err)
	}
	if mCleared, ok := proto.DecodeAgentMarker([]byte(run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}"))); !ok || mCleared.State != proto.AgentStateWorking {
		t.Fatalf("only-from-state attention did not transition attention -> working: %+v", mCleared)
	}
	// Switching to a NEW conversation on the same PID captures its own launch_cwd.
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "new-conv-2", "--cwd", "/srv/second-project",
		"--state", "idle", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("new-conv mark failed: %v", err)
	}
	gotNewConv := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	mNew, ok := proto.DecodeAgentMarker([]byte(gotNewConv))
	if !ok || mNew.LaunchCWD != "/srv/second-project" {
		t.Fatalf("new conversation did not capture new launch_cwd: got %q", mNew.LaunchCWD)
	}
}

func TestPerseaAgentHookForkVsSubagentClassification(t *testing.T) {
	hookPath := filepath.Join("..", "..", "contrib", "agent-hooks", "persea-agent-hook.sh")
	if _, err := os.Stat(hookPath); err != nil {
		t.Fatalf("hook script missing: %v", err)
	}
	// Stub persea-terminal binary to capture the exact arguments passed by the hook.
	stubDir := t.TempDir()
	argsFile := filepath.Join(stubDir, "args.txt")
	stubBin := filepath.Join(stubDir, "persea-terminal")
	stubScript := "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" > " + argsFile + "\n"
	if err := os.WriteFile(stubBin, []byte(stubScript), 0o755); err != nil {
		t.Fatal(err)
	}

	runHook := func(provider, payload string) string {
		_ = os.Remove(argsFile)
		cmd := exec.Command("bash", hookPath, "--provider", provider)
		cmd.Env = append(os.Environ(),
			"PERSEA_TERMINAL_BIN="+stubBin,
			"TMUX=/tmp/tmux-1000/default,123,0",
			"TMUX_PANE=%42",
		)
		cmd.Stdin = strings.NewReader(payload)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("hook %s failed: %v\n%s", provider, err, string(out))
		}
		raw, err := os.ReadFile(argsFile)
		if err != nil {
			return ""
		}
		return string(raw)
	}

	// 1. Forked Claude session passes --parent-id and --relation fork (NOT rejected as subagent!).
	forkArgs := runHook("claude", `{"hookEventName":"SessionStart","session_id":"child-uuid-1","forked_from_id":"parent-uuid-0","source":"fork","cwd":"/srv/app"}`)
	if !strings.Contains(forkArgs, "--parent-id\nparent-uuid-0\n") || !strings.Contains(forkArgs, "--relation\nfork\n") {
		t.Fatalf("expected fork parent_id & relation args, got:\n%s", forkArgs)
	}

	// 2. Explicit Claude subagent (with agent_id) MUST NOT overwrite pane primary marker!
	subArgs := runHook("claude", `{"hookEventName":"SessionStart","session_id":"sub-uuid-1","agent_id":"task-42","parent_session_id":"parent-uuid-0","cwd":"/srv/app"}`)
	if subArgs != "" {
		t.Fatalf("Claude subagent with agent_id must be skipped, got:\n%s", subArgs)
	}

	// 3. Explicit subagent flag on Antigravity MUST be skipped.
	agySubArgs := runHook("antigravity", `{"hookEventName":"SessionStart","conversation_id":"sub-agy-1","is_subagent":true,"parent_conversation_id":"parent-agy-0"}`)
	if agySubArgs != "" {
		t.Fatalf("Antigravity is_subagent=true must be skipped, got:\n%s", agySubArgs)
	}

	// 4. Forked Antigravity session preserves forkedFromSessionId as --parent-id.
	agyForkArgs := runHook("antigravity", `{"hookEventName":"SessionStart","conversation_id":"fork-agy-1","forkedFromSessionId":"root-agy-0","cwd":"/srv/app"}`)
	if !strings.Contains(agyForkArgs, "--parent-id\nroot-agy-0\n") || !strings.Contains(agyForkArgs, "--relation\nfork\n") {
		t.Fatalf("expected Antigravity forkedFromSessionId args, got:\n%s", agyForkArgs)
	}

	// 5. P2-7: conflicting explicit fork + generic parent drops ambiguous lineage; worker role skips!
	conflictArgs := runHook("claude", `{"hookEventName":"SessionStart","session_id":"child-2","forked_from_id":"parent-A","parent_session_id":"parent-B","source":"fork","cwd":"/srv/app"}`)
	if strings.Contains(conflictArgs, "--parent-id") {
		t.Fatalf("conflicting fork/generic parents must not publish ambiguous lineage:\n%s", conflictArgs)
	}
	workerArgs := runHook("claude", `{"hookEventName":"SessionStart","session_id":"worker-1","role":"worker","source":"fork","forked_from_id":"parent-A","cwd":"/srv/app"}`)
	if workerArgs != "" {
		t.Fatalf("worker role hook must skip even with source=fork, got:\n%s", workerArgs)
	}

	// Wave 1 P1-2: Notification filtering — only permission/elicitation trigger attention;
	// idle_prompt maps to idle; informational auth_success is ignored.
	permNotif := runHook("claude", `{"hookEventName":"Notification","session_id":"c-1","notification_type":"permission_prompt"}`)
	if !strings.Contains(permNotif, "--state\nattention\n") {
		t.Fatalf("permission_prompt Notification must emit attention, got:\n%s", permNotif)
	}
	idleNotif := runHook("claude", `{"hookEventName":"Notification","session_id":"c-1","notification_type":"idle_prompt"}`)
	if !strings.Contains(idleNotif, "--state\nidle\n") {
		t.Fatalf("idle_prompt Notification must emit idle, got:\n%s", idleNotif)
	}
	authNotif := runHook("claude", `{"hookEventName":"Notification","session_id":"c-1","notification_type":"auth_success"}`)
	if authNotif != "" {
		t.Fatalf("informational auth_success Notification must not emit attention, got:\n%s", authNotif)
	}
}

func TestAgentMarkOnEphemeralSessionDoesNotStampStickyEphemeralRole(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	tmp, err := os.MkdirTemp("", "ptmark-ephem-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmp) })
	t.Setenv("PERSEA_AGENT_SOCKET", filepath.Join(tmp, "no-agent.sock"))
	sock := filepath.Join(tmp, "tmux.sock")

	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("tmux", append([]string{"-S", sock, "-f", "/dev/null"}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v failed: %v (%s)", args, err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	ephemName := "persea-ephem-0123456789abcdef"
	run("new-session", "-d", "-s", ephemName, "sleep 30")
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", sock, "kill-server").Run() })
	run("set-option", "-t", "="+ephemName+":", "@persea_ephemeral", "1")

	meta := run("display-message", "-p", "-t", "="+ephemName+":", "#{pane_id}\t#{pane_pid}")
	parts := strings.Split(meta, "\t")
	paneID := parts[0]
	panePID, _ := strconv.Atoi(parts[1])

	var out, errBuf bytes.Buffer
	if err := runAgentCommand([]string{
		"mark", "--tmux-socket", sock, "--pane", paneID, "--pid", strconv.Itoa(panePID),
		"--kind", "claude", "--id", "conv-ephem-1", "--state", "working", "--gen", "gen-ephem-1", "--force",
	}, &out, &errBuf); err != nil {
		t.Fatalf("mark in ephemeral session failed: %v", err)
	}
	raw := run("display-message", "-p", "-t", paneID, "#{"+proto.AgentMarkerOption+"}")
	m, ok := proto.DecodeAgentMarker([]byte(raw))
	if !ok || m.ID != "conv-ephem-1" || m.Role != "" {
		t.Fatalf("ephemeral session mark must not stamp role=ephemeral, got raw=%q decoded=%+v", raw, m)
	}
}

func TestReadPaneMarkContextIgnoresLinkedAttachShadowSession(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	tmp, err := os.MkdirTemp("", "ptmark-shadow-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmp) })
	sock := filepath.Join(tmp, "tmux.sock")

	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("tmux", append([]string{"-S", sock, "-f", "/dev/null"}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("tmux %v failed: %v (%s)", args, err, string(out))
		}
		return strings.TrimSpace(string(out))
	}

	workName := "work"
	ephemName := "persea-ephem-abcdef0123456789"
	run("new-session", "-d", "-s", workName, "sleep 30")
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", sock, "kill-server").Run() })
	run("new-session", "-d", "-s", ephemName, "sleep 30")
	run("set-option", "-t", "="+ephemName+":", "@persea_ephemeral", "1")

	workMeta := strings.Split(run("display-message", "-p", "-t", "="+workName+":", "#{session_id}\t#{session_created}\t#{window_id}\t#{pane_id}"), "\t")
	ephemMeta := strings.Split(run("display-message", "-p", "-t", "="+ephemName+":", "#{session_id}\t#{session_created}\t#{window_id}\t#{pane_id}"), "\t")
	workCreated, _ := strconv.ParseInt(workMeta[1], 10, 64)
	ephemCreated, _ := strconv.ParseInt(ephemMeta[1], 10, 64)
	latestCreated := workCreated
	if ephemCreated > latestCreated {
		latestCreated = ephemCreated
	}
	for time.Now().Unix() <= latestCreated {
		time.Sleep(50 * time.Millisecond)
	}

	linkShadow := func(shadowName, winID string) {
		run("new-session", "-d", "-s", shadowName, "sleep 30")
		run("link-window", "-s", winID, "-t", shadowName+":1")
		run("kill-window", "-t", shadowName+":0")
		run("move-window", "-s", shadowName+":1", "-t", shadowName+":0")
	}
	linkShadow("persea-attach-1111111111111111", workMeta[2])
	linkShadow("persea-attach-2222222222222222", ephemMeta[2])

	// Verify bare -t %pane reproduces the shadow-session resolution bug.
	if gotBare := run("display-message", "-p", "-t", workMeta[3], "#{session_id}"); gotBare == workMeta[0] {
		t.Fatalf("test setup did not reproduce linked shadow resolution on %s (got %s)", workMeta[3], gotBare)
	}
	if gotBare := run("display-message", "-p", "-t", ephemMeta[3], "#{session_id}"); gotBare == ephemMeta[0] {
		t.Fatalf("test setup did not reproduce linked shadow resolution on %s (got %s)", ephemMeta[3], gotBare)
	}

	uid := uint32(os.Getuid())
	workCtx, err := readPaneMarkContext(sock, workMeta[3], uid)
	if err != nil {
		t.Fatalf("readPaneMarkContext(work) failed: %v", err)
	}
	if workCtx.sessionID != workMeta[0] || workCtx.isEphemeral {
		t.Fatalf("work pane resolved wrong session/ephemeral: got %+v want sessionID=%s isEphemeral=false", workCtx, workMeta[0])
	}

	ephemCtx, err := readPaneMarkContext(sock, ephemMeta[3], uid)
	if err != nil {
		t.Fatalf("readPaneMarkContext(ephem) failed: %v", err)
	}
	if ephemCtx.sessionID != ephemMeta[0] || !ephemCtx.isEphemeral {
		t.Fatalf("ephemeral pane resolved wrong session/ephemeral: got %+v want sessionID=%s isEphemeral=true", ephemCtx, ephemMeta[0])
	}

	// Regression: even with a max-size (~512B) marker and 8 attached shadow sessions,
	// tmux-side filtering must stay well below agentMarkMaxTmuxOut (4096 bytes).
	bigMarker := `{"v":1,"kind":"codex","id":"` + strings.Repeat("a", 420) + `","gen":"g1"}`
	run("set-option", "-p", "-t", workMeta[3], proto.AgentMarkerOption, bigMarker)
	for i := 0; i < 8; i++ {
		linkShadow(fmt.Sprintf("persea-attach-999999999999990%d", i), workMeta[2])
	}
	bigCtx, err := readPaneMarkContext(sock, workMeta[3], uid)
	if err != nil {
		t.Fatalf("readPaneMarkContext(work) failed with 8 shadows + 512B marker: %v", err)
	}
	if bigCtx.sessionID != workMeta[0] || bigCtx.rawMarker != bigMarker {
		t.Fatalf("unexpected context with 8 shadows: sessionID=%q want %q, marker len=%d want %d", bigCtx.sessionID, workMeta[0], len(bigCtx.rawMarker), len(bigMarker))
	}
}
