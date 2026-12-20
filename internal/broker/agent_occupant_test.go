package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"testing"

	"persea-terminal/internal/proto"
)

type fakeAgentProcInspector struct {
	procs map[int]agentProcInfo
}

func (f fakeAgentProcInspector) Inspect(_ context.Context, pid int) (agentProcInfo, error) {
	info, ok := f.procs[pid]
	if !ok {
		return agentProcInfo{}, errors.New("no such process")
	}
	return info, nil
}

func TestResolveAgentOccupantCorroboration(t *testing.T) {
	t.Parallel()
	inspector := fakeAgentProcInspector{
		procs: map[int]agentProcInfo{
			100: {PID: 100, PPID: 1, State: "S", StartTime: 1000, UID: 1000},   // pane_pid (bash)
			110: {PID: 110, PPID: 100, State: "S", StartTime: 1100, UID: 1000}, // wrapper shell
			120: {PID: 120, PPID: 110, State: "S", StartTime: 1200, UID: 1000}, // agent process
			130: {PID: 130, PPID: 100, State: "Z", StartTime: 1300, UID: 1000}, // zombie process
			200: {PID: 200, PPID: 1, State: "S", StartTime: 2000, UID: 1000},   // unrelated pane
			300: {PID: 300, PPID: 100, State: "S", StartTime: 3000, UID: 2000}, // different UID
		},
	}

	raw, _ := json.Marshal(proto.AgentMarker{
		Version:    1,
		Kind:       "antigravity",
		ID:         "00000000-0000-4000-8000-000000000001",
		Role:       "primary",
		State:      "working",
		Pane:       "%7",
		PID:        120,
		Start:      1200,
		LaunchCWD:  "/workspace/example-app",
		Title:      "Parser task",
		ReportedAt: 1790000000,
	})

	// 1. Valid multi-hop descendant passes.
	got := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "agy", string(raw))
	if got == nil || got.Presence != proto.AgentPresenceReported || got.Kind != "antigravity" || got.ID != "00000000-0000-4000-8000-000000000001" || got.Role != "" || got.State != "working" || got.LaunchCWD != "/workspace/example-app" {
		t.Fatalf("unexpected reported occupant: %+v", got)
	}

	// 2. Pane mismatch (global/server option inheritance) rejected; bash does not false-detect.
	if got := resolveAgentOccupant(context.Background(), inspector, 1000, "%8", 100, "bash", string(raw)); got != nil {
		t.Fatalf("inherited marker on wrong pane was accepted: %+v", got)
	}

	// 3. Stale start time (PID reuse) rejected; non-agent command vim must NOT keep agent alive.
	staleRaw, _ := json.Marshal(proto.AgentMarker{
		Version: 1, Kind: "claude", ID: "old-id", Pane: "%7", PID: 120, Start: 9999,
	})
	if got := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "vim", string(staleRaw)); got != nil {
		t.Fatalf("stale marker survived under vim: %+v", got)
	}

	// 4. Zombie process rejected.
	zombieRaw, _ := json.Marshal(proto.AgentMarker{
		Version: 1, Kind: "codex", ID: "z-id", Pane: "%7", PID: 130, Start: 1300,
	})
	if got := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "bash", string(zombieRaw)); got != nil {
		t.Fatalf("zombie process marker was accepted: %+v", got)
	}

	// 5. Unrelated PID outside pane_pid tree rejected.
	unrelatedRaw, _ := json.Marshal(proto.AgentMarker{
		Version: 1, Kind: "codex", ID: "other", Pane: "%7", PID: 200, Start: 2000,
	})
	if got := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "bash", string(unrelatedRaw)); got != nil {
		t.Fatalf("unrelated PID outside pane tree accepted: %+v", got)
	}

	// 6. Cross-UID process rejected.
	crossUIDRaw, _ := json.Marshal(proto.AgentMarker{
		Version: 1, Kind: "codex", ID: "other", Pane: "%7", PID: 300, Start: 3000,
	})
	if got := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "bash", string(crossUIDRaw)); got != nil {
		t.Fatalf("cross-UID marker accepted: %+v", got)
	}

	// 7. Direct pane_pid process accepted.
	directRaw, _ := json.Marshal(proto.AgentMarker{
		Version: 1, Kind: "opencode", ID: "oc-1", Role: "subagent", Pane: "%7", PID: 100, Start: 1000,
	})
	gotDirect := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "opencode", string(directRaw))
	if gotDirect == nil || gotDirect.Presence != proto.AgentPresenceReported || gotDirect.Kind != "opencode" || gotDirect.Role != proto.AgentRoleSubagent {
		t.Fatalf("direct pane_pid occupant failed: %+v", gotDirect)
	}

	// 8. Conservative command-only fallback omits ID and rejects generic commands.
	detected := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, "agy", "")
	if detected == nil || detected.Presence != proto.AgentPresenceDetected || detected.Kind != "antigravity" || detected.ID != "" {
		t.Fatalf("expected detected fallback without ID: %+v", detected)
	}
	for _, generic := range []string{"bash", "zsh", "node", "python3", "vim", "git"} {
		if got := resolveAgentOccupant(context.Background(), inspector, 1000, "%7", 100, generic, ""); got != nil {
			t.Fatalf("generic command %q falsely detected as agent: %+v", generic, got)
		}
	}
}

func TestInventoryReadsValidatedPaneAgentMarkerAndBlocksInheritance(t *testing.T) {
	t.Parallel()
	d := newDisposable(t)
	d.run("new-session", "-d", "-s", "beta")

	meta := strings.TrimSpace(d.run("display-message", "-p", "-t", "alpha", "#{pane_id}\t#{pane_pid}"))
	parts := strings.Split(meta, "\t")
	if len(parts) != 2 {
		t.Fatalf("unexpected display-message output: %q", meta)
	}
	paneID := parts[0]
	panePID, err := strconv.Atoi(parts[1])
	if err != nil || panePID <= 0 {
		t.Fatalf("bad pane_pid: %q %v", parts[1], err)
	}
	info, err := (linuxAgentProcInspector{}).Inspect(context.Background(), panePID)
	if err != nil {
		t.Fatalf("inspect pane pid %d: %v", panePID, err)
	}
	if info.UID != uint32(os.Getuid()) {
		t.Fatalf("unexpected uid %d", info.UID)
	}

	markerJSON, err := json.Marshal(proto.AgentMarker{
		Version:    1,
		Kind:       "antigravity",
		ID:         "conv-alpha-123",
		Role:       "primary",
		State:      "idle",
		Pane:       paneID,
		PID:        panePID,
		Start:      info.StartTime,
		LaunchCWD:  "/tmp",
		Title:      "Alpha task",
		ReportedAt: 1790000001,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Set globally to verify inheritance is blocked on beta, while alpha passes.
	d.run("set-option", "-g", proto.AgentMarkerOption, string(markerJSON))

	// Exact boundary check: 513-byte marker rejected at tmux format expansion; ordinary row survives.
	d.run("new-session", "-d", "-s", "gamma")
	d.run("set-option", "-p", "-t", "gamma", proto.AgentMarkerOption, strings.Repeat("x", proto.MaxAgentMarkerBytes+1))

	got := inventoryWireResult(t, &Server{config: bootCreationConfig(t, d.tmux)})
	if len(got.Servers) != 1 || got.Servers[0].Status != "ok" || len(got.Servers[0].Sessions) != 3 {
		t.Fatalf("unexpected inventory: %+v", got)
	}
	byName := map[string]proto.Session{}
	for _, s := range got.Servers[0].Sessions {
		byName[s.Name] = s
	}
	alpha := byName["alpha"]
	if alpha.Agent == nil || alpha.Agent.Presence != proto.AgentPresenceReported || alpha.Agent.Kind != "antigravity" || alpha.Agent.ID != "conv-alpha-123" || alpha.Agent.LaunchCWD != "/tmp" || alpha.Agent.Title != "Alpha task" {
		t.Fatalf("alpha did not project validated marker: %+v", alpha.Agent)
	}
	if beta := byName["beta"]; beta.Agent != nil {
		t.Fatalf("beta inherited global marker from alpha: %+v", beta.Agent)
	}
	if gamma := byName["gamma"]; gamma.Agent != nil {
		t.Fatalf("gamma accepted oversized 513-byte marker: %+v", gamma.Agent)
	}

	// Verify literal tmux format syntax in title stays literal and never expands.
	d.run("set-option", "-gu", proto.AgentMarkerOption)
	literalMarker, _ := json.Marshal(proto.AgentMarker{
		Version: 1,
		Kind:    "codex",
		ID:      "conv-literal",
		Pane:    paneID,
		PID:     panePID,
		Start:   info.StartTime,
		Title:   "literal #{pane_id} #(id)",
	})
	d.run("set-option", "-p", "-t", "alpha", proto.AgentMarkerOption, string(literalMarker))
	got2 := inventoryWireResult(t, &Server{config: bootCreationConfig(t, d.tmux)})
	for _, s := range got2.Servers[0].Sessions {
		if s.Name == "alpha" {
			if s.Agent == nil || s.Agent.Title != fmt.Sprintf("literal #{pane_id} #(id)") {
				t.Fatalf("format string in title was expanded or lost: %+v", s.Agent)
			}
		}
	}
}
