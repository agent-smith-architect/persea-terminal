package frontdoor

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func testRegistryAuthority(realm, server, sessionID string, created int64) proto.Authority {
	return proto.Authority{
		Realm:          realm,
		Server:         server,
		UID:            uint32(os.Getuid()),
		SelectorKind:   "socket_name",
		SelectorValue:  server,
		BootID:         "boot-test-1",
		ServerPID:      1234,
		ServerStart:    5678,
		SessionID:      sessionID,
		SessionCreated: created,
	}
}

func newTestAgentRegistryStore(t *testing.T) (*agentRegistryStore, string, *time.Time) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	aliasPath := filepath.Join(dir, "aliases.json")
	store, err := openAgentRegistryStore(aliasPath)
	if err != nil {
		t.Fatalf("openAgentRegistryStore: %v", err)
	}
	t.Cleanup(func() { store.close() })
	clock := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return clock }
	return store, filepath.Join(dir, "agent-registry.json"), &clock
}

func TestAgentRegistryLifecycleABATerminalHopAndZeroIdleWrites(t *testing.T) {
	store, regPath, clock := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	authA := testRegistryAuthority("local", "default", "$1", 1700000001)
	authB := testRegistryAuthority("local", "default", "$2", 1700000002)
	wsEng := []AgentWorkspaceRef{{ID: "ws-eng", Name: "Engineering"}}
	wsArch := []AgentWorkspaceRef{{ID: "ws-arch", Name: "Architecture"}}

	// 1. Start Agent A (agy -> canonical antigravity) in term-a.
	sums, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:        "default",
			Terminal:      "term-a",
			TerminalAlias: "Main",
			Authority:     authA,
			Agent: &proto.AgentOccupant{
				Kind:       "agy",
				ID:         "conv-A",
				State:      proto.AgentStateWorking,
				Presence:   proto.AgentPresenceReported,
				LaunchCWD:  "/tmp/project",
				Title:      "Task A",
				ReportedAt: clock.Unix(),
			},
			Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-A1", Evidence: proto.AgentWitnessCorroborated},
			Workspaces: wsEng,
		}},
	})
	if err != nil {
		t.Fatalf("observe A1: %v", err)
	}
	sumA := sums[agentSummaryKey(authA, "antigravity", "conv-A")]
	if !proto.ValidAgentHandle(sumA.Handle) {
		t.Fatalf("invalid handle allocated: %q", sumA.Handle)
	}
	// New handle allocation MUST already be durably persisted before returning
	// (P0-3 crash-safe non-recycling).
	writesAfterInit := store.writeCountForTst
	if writesAfterInit == 0 {
		t.Fatalf("expected synchronous durable write on new handle allocation")
	}

	// 2. 10,000 identical inventory reconciliations MUST produce ZERO disk writes!
	for i := 0; i < 10000; i++ {
		c := uint64(3 + i*2)
		_, _, _, err := store.observeRealm(agentRealmObservation{
			Realm:           "local",
			BrokerUID:       uid,
			Fetch:           realmFetch{started: c, ended: c + 1},
			CompleteServers: map[string]bool{"default": true},
			Sessions: []agentObservedSession{{
				Server:        "default",
				Terminal:      "term-a",
				TerminalAlias: "Main",
				Authority:     authA,
				Agent: &proto.AgentOccupant{
					Kind:       "antigravity",
					ID:         "conv-A",
					State:      proto.AgentStateWorking,
					Presence:   proto.AgentPresenceReported,
					LaunchCWD:  "/tmp/project",
					Title:      "Task A",
					ReportedAt: clock.Unix(),
				},
				Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-A1", Evidence: proto.AgentWitnessCorroborated},
				Workspaces: wsEng,
			}},
		})
		if err != nil {
			t.Fatalf("identical observe %d: %v", i, err)
		}
		if err := store.flushIfDue(false); err != nil {
			t.Fatalf("flush %d: %v", i, err)
		}
	}
	if store.writeCountForTst != writesAfterInit {
		t.Fatalf("expected 0 writes on 10,000 identical reconciliations, got %d", store.writeCountForTst-writesAfterInit)
	}

	// 3. Operator annotates Agent A (alias + description) synchronously.
	aliasVal := "Registry Architect"
	descVal := "Builds durable agent history"
	rev1 := uint64(1)
	annotated, err := store.annotate(sumA.Handle, &rev1, nil, &aliasVal, &descVal, nil, nil)
	if err != nil {
		t.Fatalf("annotate A: %v", err)
	}
	if annotated.Revision != 2 || annotated.Alias != aliasVal || annotated.Description != descVal {
		t.Fatalf("unexpected annotated record: %+v", annotated)
	}
	// Activity tick must NOT bump annotation Revision.
	*clock = clock.Add(2 * time.Minute)
	_, _, _, err = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30000, ended: 30001},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:        "default",
			Terminal:      "term-a",
			TerminalAlias: "Main",
			Authority:     authA,
			Agent: &proto.AgentOccupant{
				Kind:       "antigravity",
				ID:         "conv-A",
				State:      proto.AgentStateWorking,
				Presence:   proto.AgentPresenceReported,
				ReportedAt: clock.Unix(),
			},
			Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-A1", Evidence: proto.AgentWitnessCorroborated},
			Workspaces: wsEng,
		}},
	})
	if err != nil {
		t.Fatalf("activity observe: %v", err)
	}
	recCheck, _, _ := store.get(sumA.Handle)
	if recCheck.Revision != 2 {
		t.Fatalf("activity tick mutated annotation revision: got %d want 2", recCheck.Revision)
	}
	// Stale revision conflict returns current record cleanly.
	otherAlias := "Stale edit"
	conflictRec, err := store.annotate(sumA.Handle, &rev1, nil, &otherAlias, nil, nil, nil)
	if err != errAgentRegistryConflict || conflictRec.Revision != 2 || conflictRec.Alias != aliasVal {
		t.Fatalf("expected conflict with latest record, got err=%v rec=%+v", err, conflictRec)
	}

	// 4. Agent B replaces Agent A in term-a -> A closes immediately ("replaced"), B opens new handle.
	*clock = clock.Add(1 * time.Minute)
	sumsB, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30002, ended: 30003},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:        "default",
			Terminal:      "term-a",
			TerminalAlias: "Main",
			Authority:     authA,
			Agent: &proto.AgentOccupant{
				Kind:       "claude",
				ID:         "conv-B",
				State:      proto.AgentStateWorking,
				Presence:   proto.AgentPresenceReported,
				ReportedAt: clock.Unix(),
			},
			Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-B1", Evidence: proto.AgentWitnessCorroborated},
			Workspaces: wsEng,
		}},
	})
	if err != nil {
		t.Fatalf("observe B: %v", err)
	}
	sumB := sumsB[agentSummaryKey(authA, "claude", "conv-B")]
	if sumB.Handle == "" || sumB.Handle == sumA.Handle {
		t.Fatalf("expected distinct handle for B, got %q vs A %q", sumB.Handle, sumA.Handle)
	}
	recA, _, _ := store.get(sumA.Handle)
	if recA.Status != "ended" || recA.EndedAt == nil || recA.Visits[0].EndReason != "replaced" {
		t.Fatalf("expected A ended(replaced), got status=%s visit=%+v", recA.Status, recA.Visits)
	}

	// 5. Agent B disappears -> first observation starts grace window, stays live; >=5s later closes!
	*clock = clock.Add(10 * time.Second)
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30004, ended: 30005},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "term-a", Authority: authA,
			Witness: &proto.AgentWitness{PaneID: "%1", Evidence: proto.AgentWitnessAbsent},
		}},
	})
	recB, _, _ := store.get(sumB.Handle)
	if recB.Status != "live" || !recB.Unverified {
		t.Fatalf("expected B live+unverified during disappearance grace, got status=%s unverified=%v", recB.Status, recB.Unverified)
	}
	// Incomplete server observation must NOT close B either.
	*clock = clock.Add(10 * time.Second)
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30006, ended: 30007},
		CompleteServers: map[string]bool{}, // incomplete / truncated
		Sessions:        nil,
	})
	recB, _, _ = store.get(sumB.Handle)
	if recB.Status != "live" {
		t.Fatalf("incomplete server closed B prematurely")
	}
	// Complete second observation past grace closes B.
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30008, ended: 30009},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "term-a", Authority: authA,
			Witness: &proto.AgentWitness{PaneID: "%1", Evidence: proto.AgentWitnessAbsent},
		}},
	})
	recB, _, _ = store.get(sumB.Handle)
	if recB.Status != "ended" || recB.EndedAt == nil {
		t.Fatalf("expected B ended after grace window, got %+v", recB)
	}

	// 6. Agent A re-enters in a DIFFERENT terminal term-b (workspace Architecture):
	// must keep SAME handle, alias, description, first_seen_at, and append Visit 2!
	*clock = clock.Add(5 * time.Minute)
	_, _, _, err = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30010, ended: 30011},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:        "default",
			Terminal:      "term-b",
			TerminalAlias: "Review",
			Authority:     authB,
			Agent: &proto.AgentOccupant{
				Kind:       "antigravity",
				ID:         "conv-A",
				State:      proto.AgentStateAttention,
				Presence:   proto.AgentPresenceReported,
				ReportedAt: clock.Unix(),
			},
			Witness:    &proto.AgentWitness{PaneID: "%9", MarkerGen: "gen-A2", Evidence: proto.AgentWitnessCorroborated},
			Workspaces: wsArch,
		}},
	})
	if err != nil {
		t.Fatalf("re-enter A in term-b: %v", err)
	}
	recA, _, _ = store.get(sumA.Handle)
	if recA.Status != "live" || recA.EndedAt != nil || recA.VisitCount != 2 || len(recA.Visits) != 2 {
		t.Fatalf("expected A resumed live with 2 visits, got %+v", recA)
	}
	if recA.Alias != aliasVal || recA.Description != descVal {
		t.Fatalf("re-entry lost alias/description: %+v", recA)
	}
	if recA.Visits[0].Terminal != "term-a" || recA.Visits[1].Terminal != "term-b" {
		t.Fatalf("unexpected visit terminals: %+v", recA.Visits)
	}

	// 7. Delete refuses live A, deletes ended B, never recycles B's handle!
	if err := store.deletePast(sumA.Handle, nil, nil); err != errAgentRegistryLive {
		t.Fatalf("expected errAgentRegistryLive deleting live A, got %v", err)
	}
	if err := store.deletePast(sumB.Handle, nil, nil); err != nil {
		t.Fatalf("delete past B failed: %v", err)
	}
	if _, found, _ := store.get(sumB.Handle); found {
		t.Fatalf("deleted B still present")
	}

	// Workspace rename containing Unicode format char (Cf, U+200B) merged into
	// an existing visit MUST be sanitized so persist + reload never fails closed (P0-2)!
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 30012, ended: 30013},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:        "default",
			Terminal:      "term-b",
			TerminalAlias: "Review",
			Authority:     authB,
			Agent: &proto.AgentOccupant{
				Kind:       "antigravity",
				ID:         "conv-A",
				State:      proto.AgentStateAttention,
				Presence:   proto.AgentPresenceReported,
				ReportedAt: clock.Unix(),
			},
			Witness:    &proto.AgentWitness{PaneID: "%9", MarkerGen: "gen-A2", Evidence: proto.AgentWitnessCorroborated},
			Workspaces: []AgentWorkspaceRef{{ID: "ws-arch", Name: "Arch\u200bRenamed"}},
		}},
	})

	// 8. Persistence across reload: previously live A starts Unverified until
	// a complete observation confirms it. Incomplete evidence must KEEP it
	// Unverified (P1-1)!
	if err := store.flushIfDue(true); err != nil {
		t.Fatalf("final flush: %v", err)
	}
	reloaded, err := openAgentRegistryStore(filepath.Join(filepath.Dir(regPath), "aliases.json"))
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	defer reloaded.close()
	reA, found, err := reloaded.get(sumA.Handle)
	if err != nil || !found || !reA.Unverified || reA.Alias != aliasVal {
		t.Fatalf("unexpected reloaded A: found=%v err=%v rec=%+v", found, err, reA)
	}
	// Incomplete inventory must NOT clear Unverified!
	_, _, _, _ = reloaded.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{},
		Sessions:        nil,
	})
	reA, _, _ = reloaded.get(sumA.Handle)
	if !reA.Unverified {
		t.Fatalf("incomplete inventory cleared Unverified flag prematurely")
	}
}

func TestAgentRegistryCrashSafeHandlesAndLoadValidation(t *testing.T) {
	store, regPath, clock := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	authA := testRegistryAuthority("local", "default", "$1", 1700000001)
	authB := testRegistryAuthority("local", "default", "$2", 1700000002)

	// Allocate handle A WITHOUT calling flushIfDue — simulate immediate crash!
	sumsA, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "term-a", Authority: authA,
			Agent:   &proto.AgentOccupant{Kind: "claude", ID: "crash-A", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock.Unix()},
			Witness: &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-crash-a", Evidence: proto.AgentWitnessCorroborated},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	handleA := sumsA[agentSummaryKey(authA, "claude", "crash-A")].Handle

	// Re-open store directly from disk (simulating SIGKILL before delayed flush).
	aliasPath := filepath.Join(filepath.Dir(regPath), "aliases.json")
	restarted, err := openAgentRegistryStore(aliasPath)
	if err != nil {
		t.Fatalf("reopen after crash: %v", err)
	}
	defer restarted.close()
	restarted.now = func() time.Time { return *clock }

	// Allocate handle B on restarted store -> MUST get a distinct handle, NEVER recycle handleA!
	sumsB, _, _, err := restarted.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "term-b", Authority: authB,
			Agent:   &proto.AgentOccupant{Kind: "codex", ID: "crash-B", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock.Unix()},
			Witness: &proto.AgentWitness{PaneID: "%2", MarkerGen: "gen-crash-b", Evidence: proto.AgentWitnessCorroborated},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	handleB := sumsB[agentSummaryKey(authB, "codex", "crash-B")].Handle
	if handleB == "" || handleB == handleA {
		t.Fatalf("handle recycled across restart: A=%q B=%q", handleA, handleB)
	}

	// Corrupt next_handle to <= max allocated sequence -> MUST fail closed on load!
	raw, err := os.ReadFile(regPath)
	if err != nil {
		t.Fatal(err)
	}
	var wire agentRegistryFile
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatal(err)
	}
	wire.NextHandle = 1
	corrupt, _ := json.Marshal(wire)
	if err := os.WriteFile(regPath, corrupt, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := openAgentRegistryStore(aliasPath); err == nil {
		t.Fatalf("expected corrupted next_handle counter behind allocated handles to fail closed")
	}

	// Corrupt namespace mismatch on an item handle -> MUST fail closed on load!
	wire.NextHandle = 100
	wire.Namespace = "zzz"
	if strings.HasPrefix(wire.Items[0].Handle, "ag_zzz") {
		wire.Namespace = "aaa"
	}
	corruptNS, _ := json.Marshal(wire)
	if err := os.WriteFile(regPath, corruptNS, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := openAgentRegistryStore(aliasPath); err == nil {
		t.Fatalf("expected foreign-namespace handle to fail closed")
	}
}

func TestAgentRegistryByteBudgetTrimAndEviction(t *testing.T) {
	store, _, clock := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	// Tight byte cap forces deterministic trimming & eviction well before 2,048 records.
	store.maxBytes = 4096

	for i := 0; i < 12; i++ {
		*clock = clock.Add(10 * time.Second)
		auth := testRegistryAuthority("local", "default", fmt.Sprintf("$%d", i+1), 1700000100+int64(i))
		id := fmt.Sprintf("ended-conv-%02d", i)
		c := uint64(i*4 + 1)
		_, _, _, _ = store.observeRealm(agentRealmObservation{
			Realm:           "local",
			BrokerUID:       uid,
			Fetch:           realmFetch{started: c, ended: c + 1},
			CompleteServers: map[string]bool{"default": true},
			Sessions: []agentObservedSession{{
				Server: "default", Terminal: fmt.Sprintf("term-%d", i), Authority: auth,
				Agent: &proto.AgentOccupant{
					Kind: "claude", ID: id, State: proto.AgentStateWorking,
					Presence: proto.AgentPresenceReported, LaunchCWD: "/tmp/very/long/project/path/for/budget/test",
					ReportedAt: clock.Unix(),
				},
				Witness: &proto.AgentWitness{PaneID: "%1", MarkerGen: fmt.Sprintf("gen-%d", i), Evidence: proto.AgentWitnessCorroborated},
			}},
		})
		// End via cleared hint immediately so records are ended & evictable.
		*clock = clock.Add(1 * time.Second)
		_, _, _, _ = store.observeRealm(agentRealmObservation{
			Realm:           "local",
			BrokerUID:       uid,
			Fetch:           realmFetch{started: c + 2, ended: c + 3},
			CompleteServers: map[string]bool{"default": true},
			ClearedHint:     &agentClearedHint{Server: "default", SessionID: auth.SessionID, PaneID: "%1", MarkerGen: fmt.Sprintf("gen-%d", i)},
		})
		if err := store.flushIfDue(true); err != nil {
			t.Fatalf("byte-budget flush failed at record %d: %v", i, err)
		}
	}
	if store.persistDegraded {
		t.Fatalf("expected deterministic eviction to keep store healthy under byte budget")
	}

	// Transactional rollback test (P0-2 & P0-3): when a two-terminal new
	// allocation fails persistence (tight budget with protected live records),
	// EVERY summary for the rejected handle is removed AND previously committed
	// records/visits remain 100% intact!
	store2, _, clock2 := newTestAgentRegistryStore(t)
	authKeep := testRegistryAuthority("local", "default", "$50", 1700000050)
	sumsKeep, _, _, _ := store2.observeRealm(agentRealmObservation{
		Realm: "local", BrokerUID: uid, Fetch: realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "term-keep", Authority: authKeep,
			Agent:   &proto.AgentOccupant{Kind: "claude", ID: "keep-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
			Witness: &proto.AgentWitness{PaneID: "%50", MarkerGen: "gen-k1", Evidence: proto.AgentWitnessCorroborated},
		}},
	})
	keepHandle := sumsKeep[agentSummaryKey(authKeep, "claude", "keep-1")].Handle
	// Also add an ended unannotated record so we verify transactional rollback
	// does NOT permanently evict it when a subsequent allocation fails!
	authEnd := testRegistryAuthority("local", "default", "$51", 1700000051)
	sumsEnd, _, _, _ := store2.observeRealm(agentRealmObservation{
		Realm: "local", BrokerUID: uid, Fetch: realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "term-keep", Authority: authKeep,
				Agent:   &proto.AgentOccupant{Kind: "claude", ID: "keep-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
				Witness: &proto.AgentWitness{PaneID: "%50", MarkerGen: "gen-k1", Evidence: proto.AgentWitnessCorroborated},
			},
			{
				Server: "default", Terminal: "term-end", Authority: authEnd,
				Agent:   &proto.AgentOccupant{Kind: "codex", ID: "end-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
				Witness: &proto.AgentWitness{PaneID: "%51", MarkerGen: "gen-e1", Evidence: proto.AgentWitnessCorroborated},
			},
		},
	})
	endHandle := sumsEnd[agentSummaryKey(authEnd, "codex", "end-1")].Handle
	_, _, _, _ = store2.observeRealm(agentRealmObservation{
		Realm: "local", BrokerUID: uid, Fetch: realmFetch{started: 5, ended: 6},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "term-keep", Authority: authKeep,
			Agent:   &proto.AgentOccupant{Kind: "claude", ID: "keep-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
			Witness: &proto.AgentWitness{PaneID: "%50", MarkerGen: "gen-k1", Evidence: proto.AgentWitnessCorroborated},
		}},
		ClearedHint: &agentClearedHint{Server: "default", SessionID: authEnd.SessionID, PaneID: "%51", MarkerGen: "gen-e1"},
	})
	_ = store2.flushIfDue(true)
	// Shrink byte limit below even 1 live record so the next two-terminal
	// allocation MUST fail persistence after trying to evict endHandle on the candidate!
	store2.maxBytes = 100
	authNew1 := testRegistryAuthority("local", "default", "$52", 1700000052)
	authNew2 := testRegistryAuthority("local", "default", "$53", 1700000053)
	sumsFail, _, _, _ := store2.observeRealm(agentRealmObservation{
		Realm: "local", BrokerUID: uid, Fetch: realmFetch{started: 7, ended: 8},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "term-keep", Authority: authKeep,
				Agent:   &proto.AgentOccupant{Kind: "claude", ID: "keep-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
				Witness: &proto.AgentWitness{PaneID: "%50", MarkerGen: "gen-k1", Evidence: proto.AgentWitnessCorroborated},
			},
			{
				Server: "default", Terminal: "term-n1", Authority: authNew1,
				Agent:   &proto.AgentOccupant{Kind: "antigravity", ID: "fail-two", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
				Witness: &proto.AgentWitness{PaneID: "%52", MarkerGen: "gen-n1", Evidence: proto.AgentWitnessCorroborated},
			},
			{
				Server: "default", Terminal: "term-n2", Authority: authNew2,
				Agent:   &proto.AgentOccupant{Kind: "antigravity", ID: "fail-two", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock2.Unix()},
				Witness: &proto.AgentWitness{PaneID: "%53", MarkerGen: "gen-n2", Evidence: proto.AgentWitnessCorroborated},
			},
		},
	})
	if _, leaked1 := sumsFail[agentSummaryKey(authNew1, "antigravity", "fail-two")]; leaked1 {
		t.Fatalf("failed allocation leaked handle on first terminal summary")
	}
	if _, leaked2 := sumsFail[agentSummaryKey(authNew2, "antigravity", "fail-two")]; leaked2 {
		t.Fatalf("failed allocation leaked handle on second terminal summary")
	}
	if _, okKeep, _ := store2.get(keepHandle); !okKeep {
		t.Fatalf("previously committed live record lost after failed persist")
	}
	if _, okEnd, _ := store2.get(endHandle); !okEnd {
		t.Fatalf("transactional rollback lost previously committed ended record after failed persist")
	}
	// P1-3: failed allocation against a full/tight registry MUST NOT leave
	// dirtyLifecycle=true to cause repeated flushes of unchanged surviving records.
	if store2.dirtyLifecycle {
		t.Fatalf("rejected allocation left dirtyLifecycle=true")
	}
}

func TestAgentRegistryMultiVisitZeroWritesOverlapFenceAndPaneSwitch(t *testing.T) {
	store, _, clock := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	auth1 := testRegistryAuthority("local", "default", "$10", 1700000010)
	auth2 := testRegistryAuthority("local", "default", "$11", 1700000011)

	// 1. Same conversation live in TWO terminals with differing titles & launch CWDs!
	obsTwo := func(started, ended uint64) agentRealmObservation {
		return agentRealmObservation{
			Realm:           "local",
			BrokerUID:       uid,
			Fetch:           realmFetch{started: started, ended: ended},
			CompleteServers: map[string]bool{"default": true},
			Sessions: []agentObservedSession{
				{
					Server: "default", Terminal: "term-a", Authority: auth1,
					Agent:   &proto.AgentOccupant{Kind: "codex", ID: "shared-conv", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/tmp/dir-a", Title: "Title A", ReportedAt: clock.Unix()},
					Witness: &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-1", Evidence: proto.AgentWitnessCorroborated},
				},
				{
					Server: "default", Terminal: "term-b", Authority: auth2,
					Agent:   &proto.AgentOccupant{Kind: "codex", ID: "shared-conv", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/tmp/dir-b", Title: "Title B", ReportedAt: clock.Unix()},
					Witness: &proto.AgentWitness{PaneID: "%2", MarkerGen: "gen-2", Evidence: proto.AgentWitnessCorroborated},
				},
			},
		}
	}
	sums, _, _, err := store.observeRealm(obsTwo(10, 11))
	if err != nil {
		t.Fatal(err)
	}
	handle := sums[agentSummaryKey(auth1, "codex", "shared-conv")].Handle
	_ = store.flushIfDue(true)
	writesBefore := store.writeCountForTst

	// 2,000 identical multi-visit inventories MUST produce ZERO disk writes (P1-5)!
	for i := 0; i < 2000; i++ {
		c := uint64(12 + i*2)
		_, _, _, err := store.observeRealm(obsTwo(c, c+1))
		if err != nil {
			t.Fatal(err)
		}
		if err := store.flushIfDue(false); err != nil {
			t.Fatal(err)
		}
	}
	if store.writeCountForTst != writesBefore {
		t.Fatalf("multi-visit identical inventories caused %d spurious writes", store.writeCountForTst-writesBefore)
	}

	// 2. Overlapping stale fetch (started BEFORE last ended) MUST be rejected with accepted=false (P1-2)!
	_, _, acceptedStale, _ := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 100, ended: 999999}, // started before lastEnded!
		CompleteServers: map[string]bool{"default": true},
		Sessions:        nil,
	})
	if acceptedStale {
		t.Fatalf("expected overlapping stale fetch to report accepted=false")
	}
	rec, _, _ := store.get(handle)
	if rec.Status != "live" || len(store.missingSince[handle]) != 0 {
		t.Fatalf("overlapping stale fetch mutated registry state: %+v missing=%v", rec, store.missingSince[handle])
	}

	// 3. Active-pane switch in auth1 (%1 -> %99) MUST treat visit on %1 as unresolved,
	// return it in unresolvedPanes, and NEVER falsely end it past 5s grace (P1-3)!
	*clock = clock.Add(30 * time.Second)
	_, unresolved, _, _ := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 50000, ended: 50001},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "term-a", Authority: auth1,
				Witness: &proto.AgentWitness{PaneID: "%99", Evidence: proto.AgentWitnessAbsent}, // active pane changed!
			},
			{
				Server: "default", Terminal: "term-b", Authority: auth2,
				Witness: &proto.AgentWitness{PaneID: "%2", Evidence: proto.AgentWitnessAbsent},
			},
		},
	})
	if len(unresolved) != 1 || unresolved[0].PaneID != "%1" || unresolved[0].Handle != handle {
		t.Fatalf("expected 1 unresolved pane-switch check for %%1, got %+v", unresolved)
	}
	// Repeat 10s later -> visit on %1 MUST STILL stay open, while visit on %2 closes!
	*clock = clock.Add(10 * time.Second)
	_, unresolved2, _, _ := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 50002, ended: 50003},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "term-a", Authority: auth1,
				Witness: &proto.AgentWitness{PaneID: "%99", Evidence: proto.AgentWitnessAbsent},
			},
			{
				Server: "default", Terminal: "term-b", Authority: auth2,
				Witness: &proto.AgentWitness{PaneID: "%2", Evidence: proto.AgentWitnessAbsent},
			},
		},
	})
	rec, _, _ = store.get(handle)
	if rec.Status != "live" || rec.Visits[0].EndedAt != nil || rec.Visits[1].EndedAt == nil {
		t.Fatalf("pane-switch visit %%1 was falsely closed or %%2 did not close: status=%s visits=%+v", rec.Status, rec.Visits)
	}
	// Stale probe from older fetch clock (50001 < 50003) MUST NOT close the visit (P1-4)!
	store.reconcilePaneProbe(unresolved[0], proto.AgentWitnessAbsent)
	rec, _, _ = store.get(handle)
	if rec.Status != "live" || rec.Visits[0].EndedAt != nil {
		t.Fatalf("stale pane probe closed visit %+v", rec)
	}
	// Current-clock (50003) targeted pane probe reporting absent closes %1 cleanly.
	if len(unresolved2) != 1 {
		t.Fatalf("expected 1 current unresolved pane, got %+v", unresolved2)
	}
	store.reconcilePaneProbe(unresolved2[0], proto.AgentWitnessAbsent)
	rec, _, _ = store.get(handle)
	if rec.Status != "ended" || rec.Visits[0].EndedAt == nil {
		t.Fatalf("reconcilePaneProbe(absent) did not end visit: %+v", rec)
	}

	// 4. 33 simultaneous open visits MUST NOT evict open visits (P1-5)!
	var sess33 []agentObservedSession
	for i := 0; i < 33; i++ {
		a := testRegistryAuthority("local", "default", fmt.Sprintf("$%d", 200+i), 1700000200+int64(i))
		sess33 = append(sess33, agentObservedSession{
			Server: "default", Terminal: fmt.Sprintf("t-%d", i), Authority: a,
			Agent:   &proto.AgentOccupant{Kind: "claude", ID: "flood-33", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: clock.Unix()},
			Witness: &proto.AgentWitness{PaneID: fmt.Sprintf("%%%d", 10+i), MarkerGen: fmt.Sprintf("g-%d", i), Evidence: proto.AgentWitnessCorroborated},
		})
	}
	sums33, _, _, _ := store.observeRealm(agentRealmObservation{
		Realm: "local", BrokerUID: uid, Fetch: realmFetch{started: 60000, ended: 60001},
		CompleteServers: map[string]bool{"default": true}, Sessions: sess33,
	})
	h33 := sums33[agentSummaryKey(sess33[0].Authority, "claude", "flood-33")].Handle
	rec33, _, _ := store.get(h33)
	if len(rec33.Visits) != agentRegistryMaxVisits || rec33.VisitCount != agentRegistryMaxVisits || !rec33.HistoryTruncated {
		t.Fatalf("expected 32 retained open visits with HistoryTruncated, got len=%d count=%d trunc=%v", len(rec33.Visits), rec33.VisitCount, rec33.HistoryTruncated)
	}
}

func TestAgentRegistryCorruptionFailsClosed(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	regPath := filepath.Join(dir, "agent-registry.json")
	if err := os.WriteFile(regPath, []byte("{corrupt json"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := openAgentRegistryStore(filepath.Join(dir, "aliases.json")); err == nil {
		t.Fatalf("expected corrupted agent-registry.json to fail closed")
	}
	raw, err := os.ReadFile(regPath)
	if err != nil || string(raw) != "{corrupt json" {
		t.Fatalf("corrupted file was modified: %q err=%v", string(raw), err)
	}
}

func TestAgentRegistryPeerUIDAuthorizationMatrix(t *testing.T) {
	stateDir := t.TempDir()
	if err := os.Chmod(stateDir, 0700); err != nil {
		t.Fatal(err)
	}
	ownUID := uint32(os.Getuid())
	otherUID := ownUID + 1
	cfg := config.Front{
		Ingress: config.Ingress{CanonicalHost: "localhost:43210"},
		Realms: []config.Realm{
			{Name: "own", Socket: filepath.Join(stateDir, "own.sock"), BrokerUID: ownUID, BrokerUIDConfigured: true},
			{Name: "other", Socket: filepath.Join(stateDir, "other.sock"), BrokerUID: otherUID, BrokerUIDConfigured: true},
		},
		AliasStorePath:     filepath.Join(stateDir, "aliases.json"),
		WorkspaceStorePath: filepath.Join(stateDir, "workspaces.json"),
		HandleTTLSeconds:   60,
		HandleCapacity:     64,
	}
	srv := newServer(cfg, ".", "localhost:43210")
	t.Cleanup(func() { srv.agentRegistry.close() })

	// Seed a workflow referencing the foreign realm so we verify workflow
	// listing, overview, update, and delete enforce peer-UID boundaries (P0-1).
	foreignWF, err := srv.workspaces.createWithMeta("Foreign WS", "", nil, WorkspaceNode{
		Kind:      "leaf",
		OnMissing: "offer",
		Session:   &WorkspaceSession{Realm: "other", Server: "default", Name: "secret-term"},
	})
	if err != nil {
		t.Fatalf("seed foreign workspace: %v", err)
	}

	otherAuth := testRegistryAuthority("other", "default", "$9", 1700000009)
	otherAuth.UID = otherUID
	sums, _, _, _ := srv.agentRegistry.observeRealm(agentRealmObservation{
		Realm: "other", BrokerUID: otherUID, Fetch: realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server: "default", Terminal: "secret-term", Authority: otherAuth,
			Agent:   &proto.AgentOccupant{Kind: "claude", ID: "secret-conv", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, ReportedAt: time.Now().Unix()},
			Witness: &proto.AgentWitness{PaneID: "%9", MarkerGen: "gen-sec", Evidence: proto.AgentWitnessCorroborated},
		}},
	})
	otherHandle := sums[agentSummaryKey(otherAuth, "claude", "secret-conv")].Handle
	legacyOtherRef, _ := proto.EncodeAgentSessionRef(proto.AgentSessionRef{Version: 1, Authority: otherAuth, Name: "secret-term"})

	sockHandler := srv.agentSocketHandler()
	doAsOwnPeer := func(method, target string, body string) *httptest.ResponseRecorder {
		var rdr io.Reader
		if body != "" {
			rdr = strings.NewReader(body)
		}
		req := httptest.NewRequest(method, "http://localhost"+target, rdr)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		req = req.WithContext(context.WithValue(req.Context(), agentPeerKey{}, agentPeerIdentity{uid: ownUID}))
		rec := httptest.NewRecorder()
		sockHandler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Overview must NOT include "other" realm at all.
	ov := doAsOwnPeer(http.MethodGet, "/api/agent/v1/overview", "")
	if ov.Code != http.StatusOK || strings.Contains(ov.Body.String(), `"other"`) {
		t.Fatalf("peer UID saw foreign realm in overview: %d %s", ov.Code, ov.Body.String())
	}
	// 2. agent-sessions list must NOT return otherHandle.
	ls := doAsOwnPeer(http.MethodGet, "/api/agent/v1/agent-sessions?refresh=0", "")
	if ls.Code != http.StatusOK || strings.Contains(ls.Body.String(), otherHandle) {
		t.Fatalf("peer UID saw foreign handle in list: %d %s", ls.Code, ls.Body.String())
	}
	// 3. agent-sessions detail, PATCH, describe (handle & legacy), snapshot (handle & legacy), and session routes must return 404.
	for _, tc := range []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/agent/v1/agent-sessions/" + otherHandle, ""},
		{http.MethodPatch, "/api/agent/v1/agent-sessions/" + otherHandle, `{"alias":"pwned"}`},
		{http.MethodGet, "/api/agent/v1/describe?ref=" + url.QueryEscape(otherHandle), ""},
		{http.MethodGet, "/api/agent/v1/describe?ref=" + url.QueryEscape(legacyOtherRef), ""},
		{http.MethodGet, "/api/agent/v1/snapshot?ref=" + url.QueryEscape(otherHandle), ""},
		{http.MethodGet, "/api/agent/v1/snapshot?ref=" + url.QueryEscape(legacyOtherRef), ""},
		{http.MethodGet, "/api/agent/v1/sessions/other/default/secret-term/snapshot", ""},
		{http.MethodPut, "/api/agent/v1/sessions/other/default/secret-term/metadata", `{"role":"pwned"}`},
		{http.MethodPost, "/api/agent/v1/sessions", `{"realm":"other","server":"default","name":"hack"}`},
	} {
		rec := doAsOwnPeer(tc.method, tc.path, tc.body)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s %s expected 404 for cross-UID peer, got %d %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
	// 4. Workflows referencing foreign realm must be hidden from list & overview and protected from create/delete.
	wfList := doAsOwnPeer(http.MethodGet, "/api/agent/v1/workflows", "")
	if wfList.Code != http.StatusOK || strings.Contains(wfList.Body.String(), foreignWF.WorkspaceID) {
		t.Fatalf("peer UID saw foreign workflow in list: %d %s", wfList.Code, wfList.Body.String())
	}
	wfCreate := doAsOwnPeer(http.MethodPost, "/api/agent/v1/workflows", `{"version":1,"name":"Cross","tree":{"kind":"leaf","on_missing":"offer","session":{"realm":"other","server":"default","name":"secret-term"}}}`)
	if wfCreate.Code != http.StatusForbidden {
		t.Fatalf("expected 403 creating workflow in foreign realm, got %d %s", wfCreate.Code, wfCreate.Body.String())
	}
	delReq := httptest.NewRequest(http.MethodDelete, "http://localhost/api/agent/v1/workflows/"+foreignWF.WorkspaceID, nil)
	delReq.Header.Set("If-Match", fmt.Sprintf(`"%d"`, foreignWF.Revision))
	delReq = delReq.WithContext(context.WithValue(delReq.Context(), agentPeerKey{}, agentPeerIdentity{uid: ownUID}))
	delRec := httptest.NewRecorder()
	sockHandler.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 deleting foreign workflow, got %d %s", delRec.Code, delRec.Body.String())
	}
	// P0-1: Creating an authorized workflow whose name collides with a foreign
	// workflow MUST return 409 WITHOUT disclosing the foreign WorkspaceRecord!
	dupName := doAsOwnPeer(http.MethodPost, "/api/agent/v1/workflows", `{"version":1,"name":"Foreign WS","tree":{"kind":"leaf","on_missing":"offer","session":{"realm":"own","server":"default","name":"my-term"}}}`)
	if dupName.Code != http.StatusConflict || strings.Contains(dupName.Body.String(), "secret-term") || strings.Contains(dupName.Body.String(), foreignWF.WorkspaceID) {
		t.Fatalf("duplicate-name conflict disclosed foreign workflow: %d %s", dupName.Code, dupName.Body.String())
	}
}

func TestAgentRegistryHTTPDeleteOutageCrossRealmAndRealBrokerStagingSnapshot(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir, err := os.MkdirTemp("/tmp", "pt-agreg-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	tmuxSock := filepath.Join(dir, "tmux.sock")
	tmuxServer := config.TmuxServer{Label: "default", SocketPath: tmuxSock}
	if out, err := exec.Command("tmux", "-u", "-f", "/dev/null", "-S", tmuxSock, "new-session", "-d", "-s", "term-a", "-x", "80", "-y", "24", "sh -c 'echo SENTINEL_CONV_A; sleep 30'").CombinedOutput(); err != nil {
		t.Fatalf("start tmux: %v (%s)", err, string(out))
	}
	t.Cleanup(func() { _ = exec.Command("tmux", "-S", tmuxSock, "kill-server").Run() })

	stagingRoot := filepath.Join(dir, "staging")
	realmStagingDir := filepath.Join(stagingRoot, "main")
	if err := os.MkdirAll(realmStagingDir, 0700); err != nil {
		t.Fatal(err)
	}
	brokerSock := filepath.Join(dir, "broker.sock")
	bcfg := config.Broker{
		Realm:              "main",
		FrontUID:           uint32(os.Getuid()),
		FrontUIDConfigured: true,
		Servers:            []config.TmuxServer{tmuxServer},
	}
	bcfgPath := filepath.Join(dir, "broker.json")
	braw, _ := json.Marshal(bcfg)
	_ = os.WriteFile(bcfgPath, braw, 0600)
	loaded, err := config.LoadBroker(bcfgPath)
	if err != nil {
		t.Fatalf("LoadBroker: %v", err)
	}
	loaded.ImageStagingRoot = stagingRoot
	loaded.ImageStagingDir = realmStagingDir
	ln, err := net.Listen("unix", brokerSock)
	if err != nil {
		t.Fatal(err)
	}
	brokerDone := make(chan struct{})
	go func() {
		defer close(brokerDone)
		_ = broker.Serve(ln, loaded)
	}()
	t.Cleanup(func() {
		_ = ln.Close()
		<-brokerDone
	})

	// Attach a real corroborated @persea_agent marker to term-a's pane PID!
	metaOut, err := exec.Command("tmux", "-S", tmuxSock, "display-message", "-p", "-t", "term-a", "#{pane_id}\t#{pane_pid}").CombinedOutput()
	if err != nil {
		t.Fatalf("pane meta: %v %s", err, string(metaOut))
	}
	parts := strings.Split(strings.TrimSpace(string(metaOut)), "\t")
	paneID := parts[0]
	panePID, _ := strconv.Atoi(parts[1])
	// Read pane PID start time from /proc/<pid>/stat (field 22).
	statRaw, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", panePID))
	if err != nil {
		t.Fatalf("read /proc/%d/stat: %v", panePID, err)
	}
	rparen := strings.LastIndexByte(string(statRaw), ')')
	statFields := strings.Fields(string(statRaw)[rparen+2:])
	paneStart, _ := strconv.ParseUint(statFields[19], 10, 64)

	setMarker := func(kind, id, gen string) {
		m := proto.AgentMarker{
			Version: 1, Kind: kind, ID: id, State: proto.AgentStateWorking,
			Pane: paneID, PID: panePID, Start: paneStart, Gen: gen,
			LaunchCWD: "/tmp/real-work", ReportedAt: time.Now().Unix(),
		}
		mb, _ := json.Marshal(m)
		if out, err := exec.Command("tmux", "-S", tmuxSock, "set-option", "-p", "-t", paneID, proto.AgentMarkerOption, string(mb)).CombinedOutput(); err != nil {
			t.Fatalf("set marker: %v %s", err, string(out))
		}
	}
	setMarker("claude", "real-conv-A", "gen-real-A")

	stateDir := filepath.Join(dir, "state")
	_ = os.Mkdir(stateDir, 0700)
	staticDir := filepath.Join(dir, "static")
	_ = os.Mkdir(staticDir, 0700)
	uid := uint32(os.Getuid())
	cfg := config.Front{
		Ingress: config.Ingress{
			SocketPath:        filepath.Join(dir, "front.sock"),
			PeerUID:           uid,
			PeerUIDConfigured: true,
			CanonicalHost:     "127.0.0.1:8443",
			OperatorLogin:     "operator@example.com",
			MaxConnections:    16,
		},
		Realms: []config.Realm{
			{Name: "main", DisplayName: "Main", Socket: brokerSock, BrokerUID: uid, BrokerUIDConfigured: true},
			{Name: "second", DisplayName: "Second", Socket: filepath.Join(dir, "missing-second.sock"), BrokerUID: uid, BrokerUIDConfigured: true},
		},
		AliasStorePath:   filepath.Join(stateDir, "aliases.json"),
		ImageStagingRoot: stagingRoot,
		HandleTTLSeconds: 120,
		HandleCapacity:   64,
	}
	srv := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	t.Cleanup(func() { srv.agentRegistry.close() })
	h := srv.handler()

	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	csrf := csrfCookieObj.Value

	// 1. List refreshes live broker inventory -> discovers real-conv-A and assigns ag_ handle!
	listRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent-sessions", nil, csrfCookieObj, csrf, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/agent-sessions: %d %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Items []publicAgentSessionView `json:"items"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listResp)
	if len(listResp.Items) != 1 || listResp.Items[0].Provider.Monogram != "CC" || listResp.Items[0].Status != "live" {
		t.Fatalf("unexpected live agent list: %+v", listResp.Items)
	}
	handle := listResp.Items[0].Handle

	// 2. Real broker file staging on POST /api/agent-sessions/{handle}/ref!
	refRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-sessions/"+handle+"/ref", map[string]any{}, csrfCookieObj, csrf, nil)
	if refRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created for real staged ref, got %d %s", refRec.Code, refRec.Body.String())
	}
	var refResp struct {
		FileStaged bool               `json:"file_staged"`
		Path       string             `json:"path"`
		Text       string             `json:"text"`
		Descriptor agentRefDescriptor `json:"descriptor"`
	}
	_ = json.Unmarshal(refRec.Body.Bytes(), &refResp)
	if !refResp.FileStaged || !strings.HasPrefix(refResp.Path, realmStagingDir+"/") || !strings.HasSuffix(refResp.Path, ".json") {
		t.Fatalf("unexpected staged ref response: %+v", refResp)
	}
	if strings.Contains(refResp.Text, "persea:v1:") || !strings.Contains(refResp.Text, refResp.Path) {
		t.Fatalf("unexpected handoff text: %q", refResp.Text)
	}
	st, err := os.Stat(refResp.Path)
	if err != nil || st.Mode().Perm() != 0600 {
		t.Fatalf("staged file mode must be 0600: err=%v mode=%v", err, st.Mode().Perm())
	}
	stagedBytes, err := os.ReadFile(refResp.Path)
	if err != nil || !strings.Contains(string(stagedBytes), `"persea.agent-session/v1"`) {
		t.Fatalf("staged JSON missing schema: err=%v content=%q", err, string(stagedBytes))
	}

	// 3. Cross-realm staging security checks (P0-2):
	// Reject simultaneous destination_source & destination_realm.
	badBoth := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-sessions/"+handle+"/ref", map[string]any{
		"destination_source": "src", "destination_realm": "second",
	}, csrfCookieObj, csrf, nil)
	if badBoth.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when both destination_source and destination_realm set, got %d", badBoth.Code)
	}
	// Reject bare cross-realm destination_realm without binding.
	badCross := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-sessions/"+handle+"/ref", map[string]any{
		"destination_realm": "second",
	}, csrfCookieObj, csrf, nil)
	if badCross.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-realm staging without binding, got %d %s", badCross.Code, badCross.Body.String())
	}

	// 4. Real broker conversation-guarded agent_snapshot succeeds while conv-A matches!
	snapRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/snapshot?ref="+url.QueryEscape(handle)+"&lines=20", nil, csrfCookieObj, csrf, nil)
	if snapRec.Code != http.StatusOK || !strings.Contains(snapRec.Body.String(), "SENTINEL_CONV_A") {
		t.Fatalf("expected guarded snapshot to succeed with SENTINEL_CONV_A, got %d %s", snapRec.Code, snapRec.Body.String())
	}

	// 5. Swap pane to conv-B -> handle snapshot MUST fail closed (410 agent_ended after refresh)!
	setMarker("codex", "real-conv-B", "gen-real-B")
	swapSnap := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/snapshot?ref="+url.QueryEscape(handle)+"&lines=20", nil, csrfCookieObj, csrf, nil)
	if swapSnap.Code != http.StatusGone && swapSnap.Code != http.StatusConflict {
		t.Fatalf("expected 410 or 409 after conversation swap, got %d %s", swapSnap.Code, swapSnap.Body.String())
	}

	// 6. Malformed reserved `ag_` handle returns 400 invalid_ref.
	badDesc := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/describe?ref=ag_bad", nil, csrfCookieObj, csrf, nil)
	if badDesc.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for malformed ag_ handle, got %d %s", badDesc.Code, badDesc.Body.String())
	}

	// 7. DELETE during broker outage MUST return 503 and preserve ended record (P1-7),
	// AND materializing a descriptor for a previously live agent (conv-B) during
	// broker outage MUST downgrade status to "unknown" and omit commands.read (R4 P1-3)!
	listAfterSwap := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent-sessions?status=live", nil, csrfCookieObj, csrf, nil)
	var liveSwapResp struct {
		Items []publicAgentSessionView `json:"items"`
	}
	_ = json.Unmarshal(listAfterSwap.Body.Bytes(), &liveSwapResp)
	if len(liveSwapResp.Items) != 1 || liveSwapResp.Items[0].AgentID != "real-conv-B" {
		t.Fatalf("expected real-conv-B live before broker shutdown, got %+v", liveSwapResp.Items)
	}
	handleB := liveSwapResp.Items[0].Handle

	_ = ln.Close()
	<-brokerDone
	delOutage := doSecuredFrontRequest(h, uid, http.MethodDelete, "/api/agent-sessions/"+handle, nil, csrfCookieObj, csrf, nil)
	if delOutage.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 broker_unavailable deleting during broker outage, got %d %s", delOutage.Code, delOutage.Body.String())
	}
	if _, found, _ := srv.agentRegistry.get(handle); !found {
		t.Fatalf("record was deleted during broker outage")
	}

	outageRef := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-sessions/"+handleB+"/ref", map[string]any{"skip_file": true}, csrfCookieObj, csrf, nil)
	if outageRef.Code != http.StatusOK {
		t.Fatalf("expected 200 for skip_file ref during outage, got %d %s", outageRef.Code, outageRef.Body.String())
	}
	var outageRefResp struct {
		Descriptor agentRefDescriptor `json:"descriptor"`
	}
	_ = json.Unmarshal(outageRef.Body.Bytes(), &outageRefResp)
	if outageRefResp.Descriptor.Status != "unknown" || outageRefResp.Descriptor.Commands.Read != "" || len(outageRefResp.Descriptor.CurrentTerminals) != 0 {
		t.Fatalf("materialized descriptor during broker outage must downgrade to unknown without read command: %+v", outageRefResp.Descriptor)
	}
}

func TestAgentRegistryRollbackPreservesExistingActivityCheckpoint(t *testing.T) {
	store, regPath, clock := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	now := *clock
	auth0 := testRegistryAuthority("local", "default", "$1", 1700000001)
	initialSessions := make([]agentObservedSession, 0, agentRegistryMaxRecords)
	for i := 0; i < agentRegistryMaxRecords; i++ {
		auth := testRegistryAuthority("local", "default", fmt.Sprintf("$%d", i+1), int64(1700000001+i))
		initialSessions = append(initialSessions, agentObservedSession{
			Server:    "default",
			Terminal:  fmt.Sprintf("term-%d", i),
			Authority: auth,
			Agent: &proto.AgentOccupant{
				Kind:       "claude",
				ID:         fmt.Sprintf("protected-%04d", i),
				Presence:   proto.AgentPresenceReported,
				State:      proto.AgentStateWorking,
				ReportedAt: now.Add(-3 * time.Minute).Unix(),
			},
			Witness: &proto.AgentWitness{PaneID: "%1", MarkerGen: fmt.Sprintf("gen-%d", i), Evidence: proto.AgentWitnessCorroborated},
		})
	}
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions:        initialSessions,
	}); err != nil {
		t.Fatalf("seed full registry: %v", err)
	}
	store.mu.Lock()
	store.lastFlush = now // inside 5-min activity throttle window
	store.dirtyLifecycle = false
	store.dirtyActivity = false
	store.mu.Unlock()

	// Next observation updates protected-0000's ReportedAt AND attempts to admit
	// an extra record past capacity (rejected + rolled back).
	*clock = now.Add(time.Second)
	updatedRep := now.Add(-10 * time.Second).Unix()
	batch2 := make([]agentObservedSession, 0, agentRegistryMaxRecords+1)
	batch2 = append(batch2, initialSessions...)
	batch2[0] = agentObservedSession{
		Server:    "default",
		Terminal:  "term-0",
		Authority: auth0,
		Agent: &proto.AgentOccupant{
			Kind:       "claude",
			ID:         "protected-0000",
			Presence:   proto.AgentPresenceReported,
			State:      proto.AgentStateWorking,
			ReportedAt: updatedRep,
		},
		Witness: &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-0", Evidence: proto.AgentWitnessCorroborated},
	}
	overflowAuth := testRegistryAuthority("local", "default", "$9999", 1700099999)
	batch2 = append(batch2, agentObservedSession{
		Server:    "default",
		Terminal:  "term-overflow",
		Authority: overflowAuth,
		Agent: &proto.AgentOccupant{
			Kind:       "codex",
			ID:         "overflow-rejected",
			Presence:   proto.AgentPresenceReported,
			State:      proto.AgentStateWorking,
			ReportedAt: updatedRep,
		},
		Witness: &proto.AgentWitness{PaneID: "%9", MarkerGen: "gen-overflow", Evidence: proto.AgentWitnessCorroborated},
	})

	sums, _, accepted, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions:        batch2,
	})
	if err != nil {
		t.Fatalf("observe batch2: %v", err)
	}
	if !accepted {
		t.Fatalf("expected observation to be accepted")
	}
	if _, leaked := sums[agentSummaryKey(overflowAuth, "codex", "overflow-rejected")]; leaked {
		t.Fatalf("rolled-back overflow handle leaked into summaries")
	}
	store.mu.Lock()
	if store.dirtyLifecycle {
		store.mu.Unlock()
		t.Fatalf("expected dirtyLifecycle=false after capacity rollback")
	}
	if !store.dirtyActivity {
		store.mu.Unlock()
		t.Fatalf("expected dirtyActivity=true preserved for surviving existing record after capacity rollback")
	}
	aliasPath := filepath.Join(filepath.Dir(regPath), "aliases.json")
	handle0 := sums[agentSummaryKey(auth0, "claude", "protected-0000")].Handle
	store.mu.Unlock()

	// Close must flush dirtyActivity so reloading recovers updatedRep!
	store.close()
	reloaded, err := openAgentRegistryStore(aliasPath)
	if err != nil {
		t.Fatalf("reopen registry: %v", err)
	}
	defer reloaded.close()
	found, ok, err := reloaded.get(handle0)
	if err != nil || !ok || found.LastActiveAt.Unix() != updatedRep {
		t.Fatalf("reloaded protected-0000 did not persist activity update across rollback+close: ok=%v err=%v got=%+v want=%d", ok, err, found, updatedRep)
	}
}

func TestAgentRegistryCachedLiveLookupOnRefreshZero(t *testing.T) {
	store, _, clock := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	now := *clock

	authOrig := testRegistryAuthority("local", "default", "$10", 1700000100)
	authRecreated := testRegistryAuthority("local", "default", "$11", 1700000200)
	authOtherRealm := testRegistryAuthority("other", "default", "$20", 1700000300)

	// 1. Agent A runs in term-live ($10), and another realm also has a live session.
	sums, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:                  "local",
		BrokerUID:              uid,
		Fetch:                  realmFetch{started: 1, ended: 2},
		CompleteServers:        map[string]bool{"default": true},
		CompleteSessionServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "term-live",
			Authority: authOrig,
			Agent: &proto.AgentOccupant{
				Kind:       "antigravity",
				ID:         "conv-past-live",
				Presence:   proto.AgentPresenceReported,
				State:      proto.AgentStateWorking,
				ReportedAt: now.Unix(),
			},
			Witness: &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-1", Evidence: proto.AgentWitnessCorroborated},
		}},
	})
	if err != nil {
		t.Fatalf("observe local 1: %v", err)
	}
	handle := sums[agentSummaryKey(authOrig, "antigravity", "conv-past-live")].Handle
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:                  "other",
		BrokerUID:              uid + 1,
		Fetch:                  realmFetch{started: 1, ended: 2},
		CompleteServers:        map[string]bool{"default": true},
		CompleteSessionServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "other-term",
			Authority: authOtherRealm,
		}},
	}); err != nil {
		t.Fatalf("observe other: %v", err)
	}

	// 2. Agent A exits cleanly while term-live ($10) stays open at a bash prompt.
	*clock = now.Add(2 * time.Second)
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:                  "local",
		BrokerUID:              uid,
		Fetch:                  realmFetch{started: 3, ended: 4},
		CompleteServers:        map[string]bool{"default": true},
		CompleteSessionServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "term-live",
			Authority: authOrig,
		}},
		ClearedHint: &agentClearedHint{Server: "default", SessionID: "$10", PaneID: "%1", MarkerGen: "gen-1"},
	}); err != nil {
		t.Fatalf("observe clear: %v", err)
	}

	// Cached live lookup (used by refresh=0) MUST report $10 alive AND enforce realm scope!
	cachedLocal, cachedNames := store.cachedLiveAuths("local", map[string]bool{"local": true})
	if !cachedLocal[authorityKey(authOrig)] || cachedNames[authorityKey(authOrig)] != "term-live" {
		t.Fatalf("expected original live terminal incarnation to be alive with name term-live in cached lookup")
	}
	if cachedLocal[authorityKey(authOtherRealm)] {
		t.Fatalf("cross-realm authority leaked into local cached lookup")
	}
	rec, found, err := store.get(handle)
	if err != nil || !found || rec.Status != "ended" {
		t.Fatalf("expected ended record, got found=%v err=%v status=%s", found, err, rec.Status)
	}
	view := projectAgentRecord(rec, false, true, liveSessionLookupResult{aliveByAuth: cachedLocal, nameByAuth: cachedNames}, map[string][]AgentWorkspaceRef{}, nil, nil)
	if len(view.Terminals) != 1 || !view.Terminals[0].Alive || view.Terminals[0].DraftScope != authorityDraftScopeString(authOrig) {
		t.Fatalf("expected past agent terminal alive=true with incarnation draft_scope via cached lookup, got %+v", view.Terminals)
	}
	// Descriptor projection (includeDraftScope=false) MUST NEVER leak draft_scope.
	descView := projectAgentRecord(rec, false, false, liveSessionLookupResult{aliveByAuth: cachedLocal, nameByAuth: cachedNames}, map[string][]AgentWorkspaceRef{}, nil, nil)
	if descView.Terminals[0].DraftScope != "" {
		t.Fatalf("non-browser projection must omit draft_scope, got %q", descView.Terminals[0].DraftScope)
	}

	// 2b. Rename original $10 from "term-live" -> "term-renamed" AND reuse "term-live"
	// on a new incarnation $11: cached lookup MUST project $10 with current name
	// "term-renamed" and $10's draft_scope (never pointing to unrelated $11)!
	*clock = now.Add(5 * time.Second)
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:                  "local",
		BrokerUID:              uid,
		Fetch:                  realmFetch{started: 5, ended: 6},
		CompleteServers:        map[string]bool{"default": true},
		CompleteSessionServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{Server: "default", Terminal: "term-renamed", Authority: authOrig},
			{Server: "default", Terminal: "term-live", Authority: authRecreated},
		},
	}); err != nil {
		t.Fatalf("observe rename+reuse: %v", err)
	}
	cachedRenamed, renamedNames := store.cachedLiveAuths("local", map[string]bool{"local": true})
	viewRenamed := projectAgentRecord(rec, false, true, liveSessionLookupResult{aliveByAuth: cachedRenamed, nameByAuth: renamedNames}, map[string][]AgentWorkspaceRef{}, nil, nil)
	if len(viewRenamed.Terminals) != 1 || !viewRenamed.Terminals[0].Alive || viewRenamed.Terminals[0].Name != "term-renamed" || viewRenamed.Terminals[0].DraftScope != authorityDraftScopeString(authOrig) {
		t.Fatalf("rename+reuse must project current name term-renamed and original $10 draft_scope: %+v", viewRenamed.Terminals)
	}

	// 3. Original $10 exits and only the brand-new $11 remains with the old name "term-live":
	// incarnation-pinned cached lookup MUST mark the old agent's terminal alive=false!
	*clock = now.Add(10 * time.Second)
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:                  "local",
		BrokerUID:              uid,
		Fetch:                  realmFetch{started: 7, ended: 8},
		CompleteServers:        map[string]bool{"default": true},
		CompleteSessionServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "term-live",
			Authority: authRecreated,
		}},
	}); err != nil {
		t.Fatalf("observe recreated: %v", err)
	}
	cachedAfterRecreate, afterNames := store.cachedLiveAuths("", map[string]bool{"local": true})
	if cachedAfterRecreate[authorityKey(authOrig)] {
		t.Fatalf("killed original incarnation $10 must no longer be cached alive")
	}
	if !cachedAfterRecreate[authorityKey(authRecreated)] || afterNames[authorityKey(authRecreated)] != "term-live" {
		t.Fatalf("recreated incarnation $11 should be cached alive")
	}
	viewAfter := projectAgentRecord(rec, false, true, liveSessionLookupResult{aliveByAuth: cachedAfterRecreate, nameByAuth: afterNames}, map[string][]AgentWorkspaceRef{}, nil, nil)
	if len(viewAfter.Terminals) != 1 || viewAfter.Terminals[0].Alive || viewAfter.Terminals[0].DraftScope != "" {
		t.Fatalf("recreated same-name terminal must NOT make ended agent terminal alive=true: %+v", viewAfter.Terminals)
	}

	// 4. P1-2 regression: an agent visited older live $10 ("old-name") first and
	// later visited newer closed $11 ("closed-name"). Renaming $10 to "closed-name"
	// MUST keep the two incarnations separate so terminals[0] stays closed $11
	// rather than merging older $10 into terminals[0]!
	*clock = now.Add(20 * time.Second)
	authOlder := testRegistryAuthority("local", "default", "$30", 1700000400)
	authNewer := testRegistryAuthority("local", "default", "$31", 1700000500)
	t1 := now.Add(20 * time.Second)
	t2 := now.Add(30 * time.Second)
	t3 := now.Add(40 * time.Second)
	multiVisitRec := AgentRegistryRecord{
		Handle:       "ag_aaabbbcc",
		Realm:        "local",
		BrokerUID:    uid,
		Kind:         "claude",
		AgentID:      "conv-multi",
		Revision:     1,
		FirstSeenAt:  t1,
		LastActiveAt: t3,
		EndedAt:      &t3,
		Status:       "ended",
		VisitCount:   2,
		Visits: []AgentVisitRecord{
			{Visit: 1, Server: "default", Terminal: "old-name", StartedAt: t1, LastActiveAt: t2, EndedAt: &t2, Authority: authOlder},
			{Visit: 2, Server: "default", Terminal: "closed-name", StartedAt: t2, LastActiveAt: t3, EndedAt: &t3, Authority: authNewer},
		},
	}
	liveRenameCollision := liveSessionLookupResult{
		aliveByAuth: map[string]bool{authorityKey(authOlder): true},
		nameByAuth:  map[string]string{authorityKey(authOlder): "closed-name"},
	}
	multiView := projectAgentRecord(multiVisitRec, false, true, liveRenameCollision, map[string][]AgentWorkspaceRef{}, nil, nil)
	if len(multiView.Terminals) != 2 {
		t.Fatalf("distinct incarnations sharing a renamed terminal name must not merge: %+v", multiView.Terminals)
	}
	if multiView.Terminals[0].Alive || multiView.Terminals[0].DraftScope != "" {
		t.Fatalf("newest terminal (closed $31) must remain alive=false, got %+v", multiView.Terminals[0])
	}
	if !multiView.Terminals[1].Alive || multiView.Terminals[1].DraftScope != authorityDraftScopeString(authOlder) {
		t.Fatalf("older live terminal ($30) must retain its own live entry and draft_scope, got %+v", multiView.Terminals[1])
	}

	// 5. Same-second sub-second ordering & authority-pinned current_terminals:
	// Two distinct incarnations ending 500ms apart in the same Unix second must
	// ALWAYS sort deterministically (newer closed visit first) across 100 runs,
	// and buildAgentRefDescriptor must match current_terminals strictly by
	// authority (never pulling an unrelated live same-name terminal).
	sameSecBase := now.Truncate(time.Second).Add(60 * time.Second)
	tOlderEnd := sameSecBase.Add(100 * time.Millisecond)
	tNewerEnd := sameSecBase.Add(600 * time.Millisecond)
	sameSecRec := AgentRegistryRecord{
		Handle:       "ag_aaabbbcd",
		Realm:        "local",
		BrokerUID:    uid,
		Kind:         "claude",
		AgentID:      "conv-same-sec",
		Revision:     1,
		FirstSeenAt:  sameSecBase,
		LastActiveAt: tNewerEnd,
		EndedAt:      &tNewerEnd,
		Status:       "ended",
		VisitCount:   2,
		Visits: []AgentVisitRecord{
			{Visit: 1, Server: "default", Terminal: "old-name", StartedAt: sameSecBase, LastActiveAt: tOlderEnd, EndedAt: &tOlderEnd, Authority: authOlder},
			{Visit: 2, Server: "default", Terminal: "closed-name", StartedAt: tOlderEnd, LastActiveAt: tNewerEnd, EndedAt: &tNewerEnd, Authority: authNewer},
		},
	}
	for iter := 0; iter < 100; iter++ {
		v := projectAgentRecord(sameSecRec, false, true, liveRenameCollision, map[string][]AgentWorkspaceRef{}, nil, nil)
		if len(v.Terminals) != 2 || v.Terminals[0].Alive || !v.Terminals[1].Alive {
			t.Fatalf("iter %d: same-second projection selected wrong terminal order: %+v", iter, v.Terminals)
		}
	}
	// Missing open visit on $31 ("shared-name") during disappearance grace while
	// older closed visit on $30 was renamed to "shared-name" and is live:
	// current_terminals must NOT claim $30 as current!
	graceRec := AgentRegistryRecord{
		Handle:       "ag_aaabbbce",
		Realm:        "local",
		BrokerUID:    uid,
		Kind:         "claude",
		AgentID:      "conv-grace",
		Revision:     1,
		FirstSeenAt:  sameSecBase,
		LastActiveAt: tNewerEnd,
		Status:       "live",
		VisitCount:   2,
		Visits: []AgentVisitRecord{
			{Visit: 1, Server: "default", Terminal: "old-name", StartedAt: sameSecBase, LastActiveAt: tOlderEnd, EndedAt: &tOlderEnd, Authority: authOlder},
			{Visit: 2, Server: "default", Terminal: "shared-name", StartedAt: tOlderEnd, LastActiveAt: tNewerEnd, EndedAt: nil, Authority: authNewer},
		},
	}
	graceDesc := buildAgentRefDescriptor(graceRec, liveSessionLookupResult{
		aliveByAuth: map[string]bool{authorityKey(authOlder): true},
		nameByAuth:  map[string]string{authorityKey(authOlder): "shared-name"},
		allComplete: true,
	}, map[string][]AgentWorkspaceRef{}, nil, nil, tNewerEnd, false)
	if len(graceDesc.CurrentTerminals) != 0 {
		t.Fatalf("closed older live incarnation sharing a renamed name must not appear in current_terminals: %+v", graceDesc.CurrentTerminals)
	}
	// 6. One older open live terminal behind 9 newer closed incarnations MUST
	// still appear in buildAgentRefDescriptor().CurrentTerminals!
	manyVisits := make([]AgentVisitRecord, 0, 10)
	authOpenOld := testRegistryAuthority("local", "default", "$40", 1700000600)
	manyVisits = append(manyVisits, AgentVisitRecord{
		Visit: 1, Server: "default", Terminal: "live-old",
		StartedAt: sameSecBase, LastActiveAt: sameSecBase, Authority: authOpenOld,
	})
	for i := 0; i < 9; i++ {
		ts := sameSecBase.Add(time.Duration(i+1) * time.Second)
		manyVisits = append(manyVisits, AgentVisitRecord{
			Visit: uint32(i + 2), Server: "default", Terminal: fmt.Sprintf("closed-%d", i),
			StartedAt: ts, LastActiveAt: ts, EndedAt: &ts,
			Authority: testRegistryAuthority("local", "default", fmt.Sprintf("$%d", 50+i), int64(1700000700+i)),
		})
	}
	manyRec := AgentRegistryRecord{
		Handle:       "ag_aaabbbcf",
		Realm:        "local",
		BrokerUID:    uid,
		Kind:         "claude",
		AgentID:      "conv-many-closed",
		Revision:     1,
		FirstSeenAt:  sameSecBase,
		LastActiveAt: sameSecBase.Add(9 * time.Second),
		Status:       "live",
		VisitCount:   10,
		Visits:       manyVisits,
	}
	manyDesc := buildAgentRefDescriptor(manyRec, liveSessionLookupResult{
		aliveByAuth: map[string]bool{authorityKey(authOpenOld): true},
		nameByAuth:  map[string]string{authorityKey(authOpenOld): "live-old"},
		allComplete: true,
	}, map[string][]AgentWorkspaceRef{}, nil, nil, sameSecBase.Add(10*time.Second), false)
	if len(manyDesc.Terminals) != 8 {
		t.Fatalf("expected summary terminals capped at 8, got %d", len(manyDesc.Terminals))
	}
	if len(manyDesc.CurrentTerminals) != 1 || manyDesc.CurrentTerminals[0].Name != "live-old" || !manyDesc.CurrentTerminals[0].Alive {
		t.Fatalf("open live terminal behind 9 newer closed terminals must still appear in current_terminals: %+v", manyDesc.CurrentTerminals)
	}
}

func TestAgentRegistryWitnessUpgradeDeadPIDLineageAndReadEligible(t *testing.T) {
	store, path, now := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	authA := testRegistryAuthority("local", "default", "$100", 1700001000)
	authB := testRegistryAuthority("local", "default", "$101", 1700001001)
	authC := testRegistryAuthority("local", "default", "$102", 1700001002)
	var fetchSeq uint64
	nextFetch := func() realmFetch {
		fetchSeq += 2
		return realmFetch{started: fetchSeq - 1, ended: fetchSeq}
	}

	// 1. Observe process-discovered Antigravity agent (PID 500, Start 9001, ReadEligible=false per security invariant).
	sums1, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           nextFetch(),
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "pane-a",
			Authority: authA,
			Agent: &proto.AgentOccupant{
				Kind:       "antigravity",
				ID:         "conv-root-001",
				State:      proto.AgentStateWorking,
				Presence:   proto.AgentPresenceReported,
				LaunchCWD:  "/srv/app",
				ReportedAt: now.Unix(),
			},
			Witness: &proto.AgentWitness{
				PaneID:       "%1",
				Evidence:     proto.AgentWitnessCorroborated,
				Source:       proto.AgentWitnessSourceProcess,
				ProcessPID:   500,
				ProcessStart: 9001,
				ReadEligible: false,
			},
		}},
	})
	if err != nil {
		t.Fatalf("observe process witness: %v", err)
	}
	parentHandle := sums1[agentSummaryKey(authA, "antigravity", "conv-root-001")].Handle
	recA, ok, err := store.get(parentHandle)
	if err != nil || !ok {
		t.Fatalf("expected parent handle in store: ok=%v err=%v", ok, err)
	}
	if recA.VisitCount != 1 {
		t.Fatalf("expected initial visit_count=1, got %d", recA.VisitCount)
	}

	// 2. Upgrade in-place from process witness to hook witness on same (PID, Start): MUST NOT create a second visit!
	*now = now.Add(5 * time.Second)
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           nextFetch(),
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "pane-a",
			Authority: authA,
			Agent: &proto.AgentOccupant{
				Kind:       "antigravity",
				ID:         "conv-root-001",
				State:      proto.AgentStateIdle,
				Presence:   proto.AgentPresenceReported,
				LaunchCWD:  "/srv/app",
				ReportedAt: now.Unix(),
			},
			Witness: &proto.AgentWitness{
				PaneID:       "%1",
				MarkerGen:    "gen-hook-1",
				Evidence:     proto.AgentWitnessCorroborated,
				Source:       proto.AgentWitnessSourceHook,
				ProcessPID:   500,
				ProcessStart: 9001,
				ReadEligible: true,
			},
		}},
	}); err != nil {
		t.Fatalf("observe hook upgrade: %v", err)
	}
	recA, _, _ = store.get(parentHandle)
	if recA.VisitCount != 1 {
		t.Fatalf("process->hook upgrade on same (PID,Start) must not increment visit_count, got %d", recA.VisitCount)
	}

	// 3. Observe inferred child forked from conv-root-001 (same provider) with ReadEligible=false!
	*now = now.Add(5 * time.Second)
	sums3, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           nextFetch(),
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "pane-a",
				Authority: authA,
				Agent: &proto.AgentOccupant{
					Kind:       "antigravity",
					ID:         "conv-root-001",
					State:      proto.AgentStateIdle,
					Presence:   proto.AgentPresenceReported,
					ReportedAt: now.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%1",
					MarkerGen:    "gen-hook-1",
					Evidence:     proto.AgentWitnessCorroborated,
					Source:       proto.AgentWitnessSourceHook,
					ProcessPID:   500,
					ProcessStart: 9001,
					ReadEligible: true,
				},
			},
			{
				Server:    "default",
				Terminal:  "pane-b",
				Authority: authB,
				Agent: &proto.AgentOccupant{
					Kind:          "antigravity",
					ID:            "conv-child-002",
					State:         proto.AgentStateAttention,
					Presence:      proto.AgentPresenceReported,
					ParentAgentID: "conv-root-001",
					LineageKind:   proto.AgentLineageFork,
					ReportedAt:    now.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%2",
					Evidence:     proto.AgentWitnessCorroborated,
					Source:       proto.AgentWitnessSourceInferred,
					ProcessPID:   600,
					ProcessStart: 9002,
					ReadEligible: false,
				},
			},
			{
				Server:    "default",
				Terminal:  "pane-c",
				Authority: authC,
				Agent: &proto.AgentOccupant{
					Kind:       "claude",
					ID:         "conv-solo-003",
					State:      proto.AgentStateIdle,
					Presence:   proto.AgentPresenceReported,
					ReportedAt: now.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%3",
					MarkerGen:    "gen-solo",
					Evidence:     proto.AgentWitnessCorroborated,
					Source:       proto.AgentWitnessSourceHook,
					ProcessPID:   700,
					ProcessStart: 9003,
					ReadEligible: true,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("observe child + solo: %v", err)
	}
	childHandle := sums3[agentSummaryKey(authB, "antigravity", "conv-child-002")].Handle
	recB, ok, err := store.get(childHandle)
	if err != nil || !ok {
		t.Fatalf("expected child handle in store: ok=%v err=%v", ok, err)
	}
	lmap := store.lineageMap()
	linB := lmap[childHandle]
	if linB.ParentHandle != parentHandle || linB.Kind != proto.AgentLineageFork || linB.Source != "auto" {
		t.Fatalf("expected auto lineage link to %s, got %+v", parentHandle, linB)
	}
	// ReadEligible=false must omit commands.read in projection + ref descriptor!
	viewB := projectAgentRecord(recB, false, false, liveSessionLookupResult{
		aliveByAuth: map[string]bool{authorityKey(authB): true},
		allComplete: true,
	}, map[string][]AgentWorkspaceRef{}, nil, lmap)
	if viewB.Commands.Read != "" {
		t.Fatalf("ReadEligible=false agent must not advertise commands.read, got %q", viewB.Commands.Read)
	}
	descB := buildAgentRefDescriptor(recB, liveSessionLookupResult{
		aliveByAuth: map[string]bool{authorityKey(authB): true},
		allComplete: true,
	}, map[string][]AgentWorkspaceRef{}, nil, nil, *now, false)
	if descB.Commands.Read != "" {
		t.Fatalf("ReadEligible=false descriptor must omit commands.read, got %+v", descB.Commands)
	}

	// 4. Lineage list filter returns both parent and child, counts standalone accurately.
	lineageItems, _, _, lineageCounts, err := store.list(agentRegistryFilter{Status: "all", LineageOnly: true, Limit: 500})
	if err != nil {
		t.Fatalf("list lineage: %v", err)
	}
	if len(lineageItems) != 2 || lineageCounts.Standalone != 1 {
		t.Fatalf("expected 2 lineage items and 1 standalone, got items=%d standalone=%d", len(lineageItems), lineageCounts.Standalone)
	}

	// 5. Cycle detection: linking parent -> child must fail validation!
	revA := recA.Revision
	if _, err := store.annotate(parentHandle, &revA, nil, nil, nil, &childHandle, nil); err == nil {
		t.Fatal("expected cycle rejection when linking parent to its own child")
	}

	// 6. Manual unlink sets LineageUnlinked so subsequent auto observation does NOT re-link!
	emptyParent := ""
	recB, _, _ = store.get(childHandle)
	revB := recB.Revision
	unlinked, err := store.annotate(childHandle, &revB, nil, nil, nil, &emptyParent, nil)
	if err != nil {
		t.Fatalf("manual unlink failed: %v", err)
	}
	if unlinked.ManualParentHandle != "" || !unlinked.LineageUnlinked {
		t.Fatalf("expected LineageUnlinked=true and empty ManualParentHandle, got %+v", unlinked)
	}
	*now = now.Add(2 * time.Second)
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           nextFetch(),
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "pane-b",
			Authority: authB,
			Agent: &proto.AgentOccupant{
				Kind:          "antigravity",
				ID:            "conv-child-002",
				State:         proto.AgentStateIdle,
				Presence:      proto.AgentPresenceReported,
				ParentAgentID: "conv-root-001",
				LineageKind:   proto.AgentLineageFork,
				ReportedAt:    now.Unix(),
			},
			Witness: &proto.AgentWitness{
				PaneID:       "%2",
				Evidence:     proto.AgentWitnessCorroborated,
				Source:       proto.AgentWitnessSourceInferred,
				ProcessPID:   600,
				ProcessStart: 9002,
				ReadEligible: false,
			},
		}},
	})
	if linAfterUnlink := store.lineageMap()[childHandle]; linAfterUnlink.ParentHandle != "" {
		t.Fatalf("auto witness must not override explicit manual unlink, got %+v", linAfterUnlink)
	}
	// Reset manual unlink back to automatic via parent_handle="auto".
	autoReset := "auto"
	recB, _, _ = store.get(childHandle)
	revB = recB.Revision
	resetRec, err := store.annotate(childHandle, &revB, nil, nil, nil, &autoReset, nil)
	if err != nil {
		t.Fatalf("reset to auto lineage failed: %v", err)
	}
	if resetRec.LineageUnlinked || resetRec.ManualParentHandle != "" {
		t.Fatalf("expected LineageUnlinked=false and ManualParentHandle empty after auto reset, got %+v", resetRec)
	}
	if linAfterReset := store.lineageMap()[childHandle]; linAfterReset.ParentHandle != parentHandle || linAfterReset.Source != "auto" {
		t.Fatalf("expected automatic parent %s restored after auto reset, got %+v", parentHandle, linAfterReset)
	}

	// 7. Re-link manually, then verify confirmed DeadPID closes visit immediately (zero grace wait!).
	recB, _, _ = store.get(childHandle)
	revB = recB.Revision
	if _, err := store.annotate(childHandle, &revB, nil, nil, nil, &parentHandle, nil); err != nil {
		t.Fatalf("manual re-link failed: %v", err)
	}
	*now = now.Add(1 * time.Second) // Only 1s elapsed (< 12s grace), yet DeadPID matches!
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           nextFetch(),
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "pane-b",
			Authority: authB,
			Witness: &proto.AgentWitness{
				PaneID:    "%2",
				Evidence:  proto.AgentWitnessAbsent,
				DeadPID:   600,
				DeadStart: 9002,
			},
		}},
	})
	recB, _, _ = store.get(childHandle)
	if recB.Status != "ended" || len(recB.Visits) == 0 || recB.Visits[len(recB.Visits)-1].EndReason != "exited" {
		t.Fatalf("confirmed dead PID must immediately end visit with end_reason=exited, got status=%q visits=%+v", recB.Status, recB.Visits)
	}

	// 8. Deleting parent cleans up child's dangling ManualParentHandle while preserving ParentAgentID.
	*now = now.Add(30 * time.Second)
	_, _, _, _ = store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           nextFetch(),
		CompleteServers: map[string]bool{"default": true},
		Sessions:        []agentObservedSession{},
	})
	recA, _, _ = store.get(parentHandle)
	revA = recA.Revision
	if err := store.deletePast(parentHandle, &revA, nil); err != nil {
		t.Fatalf("delete past parent failed: %v", err)
	}
	recB, _, _ = store.get(childHandle)
	if recB.ManualParentHandle != "" || recB.ParentAgentID != "conv-root-001" {
		t.Fatalf("expected child ManualParentHandle cleared and ParentAgentID preserved on parent delete, got manualParent=%q parentAgentID=%q", recB.ManualParentHandle, recB.ParentAgentID)
	}

	// 9. Verify persisted schema v2 reloads cleanly AND legacy schema v1 migrates cleanly on load.
	aliasPath := filepath.Join(filepath.Dir(path), "aliases.json")
	reloaded, err := openAgentRegistryStore(aliasPath)
	if err != nil {
		t.Fatalf("reload v2 store: %v", err)
	}
	t.Cleanup(func() { reloaded.close() })
	if _, ok, err := reloaded.get(childHandle); err != nil || !ok {
		t.Fatalf("expected child record after v2 reload: ok=%v err=%v", ok, err)
	}
	rawV2, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read v2 file: %v", err)
	}
	v1Raw := strings.Replace(string(rawV2), `"version": 2`, `"version": 1`, 1)
	v1Raw = strings.Replace(v1Raw, `"version":2`, `"version":1`, 1)
	if err := os.WriteFile(path, []byte(v1Raw), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated, err := openAgentRegistryStore(aliasPath)
	if err != nil {
		t.Fatalf("migrate v1 store: %v", err)
	}
	t.Cleanup(func() { migrated.close() })
	if rec, ok, err := migrated.get(childHandle); err != nil || !ok || rec.AgentID != "conv-child-002" {
		t.Fatalf("v1 -> v2 migration failed: ok=%v err=%v rec=%+v", ok, err, rec)
	}

	// 10. P2-2 regression: 33-node automatic lineage cycle fails closed (zero cyclic edges survive!).
	cycStore, _, cycNow := newTestAgentRegistryStore(t)
	var cycSessions []agentObservedSession
	for i := 0; i < 33; i++ {
		id := fmt.Sprintf("cyc-%02d", i)
		parentID := fmt.Sprintf("cyc-%02d", (i+1)%33)
		cycSessions = append(cycSessions, agentObservedSession{
			Server:    "default",
			Terminal:  fmt.Sprintf("t-%02d", i),
			Authority: testRegistryAuthority("local", "default", fmt.Sprintf("$%d", 200+i), int64(1700002000+i)),
			Agent: &proto.AgentOccupant{
				Kind:          "codex",
				ID:            id,
				State:         proto.AgentStateIdle,
				Presence:      proto.AgentPresenceReported,
				ParentAgentID: parentID,
				LineageKind:   proto.AgentLineageFork,
				ReportedAt:    cycNow.Unix(),
			},
			Witness: &proto.AgentWitness{
				PaneID:       fmt.Sprintf("%%%d", 10+i),
				Evidence:     proto.AgentWitnessCorroborated,
				Source:       proto.AgentWitnessSourceInferred,
				ProcessPID:   1000 + i,
				ProcessStart: uint64(5000 + i),
				ReadEligible: false,
			},
		})
	}
	if _, _, _, err := cycStore.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions:        cycSessions,
	}); err != nil {
		t.Fatalf("observe 33-cycle: %v", err)
	}
	for h, ln := range cycStore.lineageMap() {
		if ln.ParentHandle != "" {
			t.Fatalf("33-node automatic lineage cycle survived on %s -> %s", h, ln.ParentHandle)
		}
	}

	// 11. P2-9 regression: bindAgentOccupant must strip broker-supplied Lineage projection!
	bound := bindAgentOccupant(&proto.AgentOccupant{
		Kind:     "codex",
		ID:       "id-1",
		Presence: proto.AgentPresenceReported,
		Lineage:  &proto.AgentOccupantLineage{ParentHandle: "ag_abcaaaab", Kind: proto.AgentLineageFork},
	})
	if bound == nil || bound.Lineage != nil {
		t.Fatalf("bindAgentOccupant must clear broker-supplied Lineage, got %+v", bound)
	}
}

func TestUnavailableBackgroundProbeScopedPerHandleAndAuthority(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "ptfd-probe-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	uid := uint32(os.Getuid())
	authA := testRegistryAuthority("main", "default", "$1", 1700001001)
	authA.UID = uid
	authB := testRegistryAuthority("main", "default", "$2", 1700001002)
	authB.UID = uid
	authPastCC := testRegistryAuthority("main", "default", "$3", 1700001003)
	authPastCC.UID = uid
	authPastCX := testRegistryAuthority("main", "default", "$4", 1700001004)
	authPastCX.UID = uid

	brokerSock := filepath.Join(dir, "broker.sock")
	ln, err := net.Listen("unix", brokerSock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	// Minimal mock broker: inventory reports live hook-backed Claude on $1/%1 and
	// an active non-agent pane on $2 (leaving Codex on background pane %2 unresolved).
	// agent_probe for $2/%2 returns AgentWitnessUnavailable (as single-pane Codex probes do).
	// agent_snapshot for $1/%1 succeeds with "claude snapshot ok".
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				for {
					frame, err := proto.ReadFrame(conn)
					if err != nil || frame.Type != proto.FrameControl {
						return
					}
					ctrl, err := proto.DecodeControl(frame.Payload)
					if err != nil {
						return
					}
					switch ctrl.Type {
					case "hello":
						_ = writeControl(conn, proto.Control{
							Type: "hello_ok",
							V:    1,
							Capabilities: []string{
								proto.BrokerCapabilityAgentWitness,
								proto.BrokerCapabilityAgentWitnessV2,
								proto.BrokerCapabilityAgentSnapshot,
							},
						})
					case "inventory":
						_ = writeControl(conn, proto.Control{
							Type: "inventory_ok",
							Servers: []proto.ServerInventory{{
								Label:  "default",
								Status: "ok",
								Sessions: []proto.Session{
									{
										Authority: authA,
										Name:      "pane-claude",
										Agent: &proto.AgentOccupant{
											Kind:     "claude",
											ID:       "claude-live-1",
											State:    proto.AgentStateIdle,
											Presence: proto.AgentPresenceReported,
										},
										AgentWitness: &proto.AgentWitness{
											PaneID:       "%1",
											MarkerGen:    "gen-claude-1",
											Evidence:     proto.AgentWitnessCorroborated,
											Source:       proto.AgentWitnessSourceHook,
											ProcessPID:   501,
											ProcessStart: 9001,
											ReadEligible: true,
										},
									},
									{
										Authority: authB,
										Name:      "pane-codex-bg",
										AgentWitness: &proto.AgentWitness{
											PaneID:   "%99",
											Evidence: proto.AgentWitnessAbsent,
										},
									},
								},
							}},
						})
					case proto.ControlAgentProbe:
						_ = writeControl(conn, proto.Control{
							Type: proto.ControlAgentProbeOK,
							Mode: proto.AgentWitnessUnavailable,
						})
					case proto.ControlAgentSnapshot:
						if ctrl.Pane == "%1" && ctrl.AgentID == "claude-live-1" && ctrl.AgentGen == "gen-claude-1" {
							rows := 1
							_ = writeControl(conn, proto.Control{
								Type:        "snapshot_ok",
								Width:       80,
								Height:      24,
								Pane:        "%1",
								FrozenAt:    time.Now().UnixMilli(),
								Depth:       ctrl.Depth,
								HistoryRows: &rows,
							})
							_ = proto.WriteFrame(conn, proto.FrameData, []byte("claude snapshot ok\n"))
							_ = writeControl(conn, proto.Control{Type: "snapshot_end"})
						} else {
							_ = writeControl(conn, proto.Control{Type: "error", Code: "evidence_incomplete"})
						}
					default:
						return
					}
				}
			}(c)
		}
	}()

	stateDir := filepath.Join(dir, "state")
	_ = os.Mkdir(stateDir, 0o700)
	staticDir := filepath.Join(dir, "static")
	_ = os.Mkdir(staticDir, 0o700)
	cfg := config.Front{
		Ingress: config.Ingress{
			SocketPath:        filepath.Join(dir, "front.sock"),
			PeerUID:           uid,
			PeerUIDConfigured: true,
			CanonicalHost:     "127.0.0.1:8443",
			OperatorLogin:     "operator@example.com",
			MaxConnections:    16,
		},
		Realms: []config.Realm{
			{Name: "main", DisplayName: "Main", Socket: brokerSock, BrokerUID: uid, BrokerUIDConfigured: true},
		},
		AliasStorePath:   filepath.Join(stateDir, "aliases.json"),
		HandleTTLSeconds: 120,
		HandleCapacity:   64,
	}
	srv := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	t.Cleanup(func() { srv.agentRegistry.close() })

	// Seed live Claude A, background inferred Codex B (%2 on $2), and two past records.
	baseNow := time.Now().UTC().Add(-2 * time.Minute)
	srv.agentRegistry.now = func() time.Time { return baseNow }
	sums, _, _, err := srv.agentRegistry.observeRealm(agentRealmObservation{
		Realm:           "main",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "pane-claude",
				Authority: authA,
				Agent:     &proto.AgentOccupant{Kind: "claude", ID: "claude-live-1", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
				Witness:   &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-claude-1", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceHook, ProcessPID: 501, ProcessStart: 9001, ReadEligible: true},
			},
			{
				Server:    "default",
				Terminal:  "pane-codex-bg",
				Authority: authB,
				Agent:     &proto.AgentOccupant{Kind: "codex", ID: "codex-bg-1", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
				Witness:   &proto.AgentWitness{PaneID: "%2", MarkerGen: "proc-601-9002", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceInferred, ProcessPID: 601, ProcessStart: 9002, ReadEligible: false},
			},
			{
				Server:    "default",
				Terminal:  "past-cc",
				Authority: authPastCC,
				Agent:     &proto.AgentOccupant{Kind: "claude", ID: "claude-past-1", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
				Witness:   &proto.AgentWitness{PaneID: "%3", MarkerGen: "gen-past-cc", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceHook, ProcessPID: 701, ProcessStart: 9003, ReadEligible: true},
			},
			{
				Server:    "default",
				Terminal:  "past-cx",
				Authority: authPastCX,
				Agent:     &proto.AgentOccupant{Kind: "codex", ID: "codex-past-1", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
				Witness:   &proto.AgentWitness{PaneID: "%4", MarkerGen: "proc-801-9004", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceInferred, ProcessPID: 801, ProcessStart: 9004, ReadEligible: false},
			},
		},
	})
	if err != nil {
		t.Fatalf("seed registry: %v", err)
	}
	handleA := sums[agentSummaryKey(authA, "claude", "claude-live-1")].Handle
	handleB := sums[agentSummaryKey(authB, "codex", "codex-bg-1")].Handle
	handlePastCC := sums[agentSummaryKey(authPastCC, "claude", "claude-past-1")].Handle
	handlePastCX := sums[agentSummaryKey(authPastCX, "codex", "codex-past-1")].Handle

	// End past-cc and past-cx by omitting their sessions after grace elapses.
	srv.agentRegistry.now = func() time.Time { return baseNow.Add(1 * time.Minute) }
	_, _, _, err = srv.agentRegistry.observeRealm(agentRealmObservation{
		Realm:           "main",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "pane-claude",
				Authority: authA,
				Agent:     &proto.AgentOccupant{Kind: "claude", ID: "claude-live-1", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
				Witness:   &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-claude-1", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceHook, ProcessPID: 501, ProcessStart: 9001, ReadEligible: true},
			},
			{
				Server:    "default",
				Terminal:  "pane-codex-bg",
				Authority: authB,
				Agent:     &proto.AgentOccupant{Kind: "codex", ID: "codex-bg-1", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
				Witness:   &proto.AgentWitness{PaneID: "%2", MarkerGen: "proc-601-9002", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceInferred, ProcessPID: 601, ProcessStart: 9002, ReadEligible: false},
			},
		},
	})
	if err != nil {
		t.Fatalf("end past sessions: %v", err)
	}
	srv.agentRegistry.now = time.Now
	srv.inventoryClock.Store(10)

	// 1. Live Claude A describe + snapshot MUST succeed despite background Codex B probing unavailable!
	descReqA := httptest.NewRequest(http.MethodGet, "/api/agent/v1/ref/describe", nil)
	descReqA = descReqA.WithContext(context.WithValue(descReqA.Context(), agentPeerKey{}, agentPeerIdentity{uid: uid}))
	descRecA := httptest.NewRecorder()
	srv.agentDescribeHandle(descRecA, descReqA, handleA)
	if descRecA.Code != http.StatusOK {
		t.Fatalf("expected 200 describing live Claude A, got %d %s", descRecA.Code, descRecA.Body.String())
	}
	var descBodyA struct {
		Status            string `json:"status"`
		ConversationMatch bool   `json:"conversation_match"`
		SnapshotCommand   string `json:"snapshot_command"`
	}
	_ = json.Unmarshal(descRecA.Body.Bytes(), &descBodyA)
	if descBodyA.Status != "live" || !descBodyA.ConversationMatch || descBodyA.SnapshotCommand == "" {
		t.Fatalf("unrelated background Codex probe poisoned live Claude A describe: %+v", descBodyA)
	}

	snapReqA := httptest.NewRequest(http.MethodGet, "/api/agent/v1/ref/snapshot", nil)
	snapReqA = snapReqA.WithContext(context.WithValue(snapReqA.Context(), agentPeerKey{}, agentPeerIdentity{uid: uid}))
	snapRecA := httptest.NewRecorder()
	srv.agentSnapshotHandle(snapRecA, snapReqA, handleA, 0, 80, "plain")
	if snapRecA.Code != http.StatusOK || !strings.Contains(snapRecA.Body.String(), "claude snapshot ok") {
		t.Fatalf("unrelated background Codex probe broke live Claude A snapshot: %d %s", snapRecA.Code, snapRecA.Body.String())
	}

	// 2. Background inferred Codex B MUST still fail closed (unknown on describe, 503 on snapshot).
	descReqB := httptest.NewRequest(http.MethodGet, "/api/agent/v1/ref/describe", nil)
	descReqB = descReqB.WithContext(context.WithValue(descReqB.Context(), agentPeerKey{}, agentPeerIdentity{uid: uid}))
	descRecB := httptest.NewRecorder()
	srv.agentDescribeHandle(descRecB, descReqB, handleB)
	var descBodyB struct {
		Status            string `json:"status"`
		Resolution        string `json:"resolution"`
		ConversationMatch bool   `json:"conversation_match"`
	}
	_ = json.Unmarshal(descRecB.Body.Bytes(), &descBodyB)
	if descBodyB.Status != "unknown" || descBodyB.Resolution != "evidence_incomplete" || descBodyB.ConversationMatch {
		t.Fatalf("expected background Codex B describe to fail closed, got %+v", descBodyB)
	}

	snapReqB := httptest.NewRequest(http.MethodGet, "/api/agent/v1/ref/snapshot", nil)
	snapReqB = snapReqB.WithContext(context.WithValue(snapReqB.Context(), agentPeerKey{}, agentPeerIdentity{uid: uid}))
	snapRecB := httptest.NewRecorder()
	srv.agentSnapshotHandle(snapRecB, snapReqB, handleB, 0, 80, "plain")
	if snapRecB.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on unavailable background Codex B snapshot, got %d %s", snapRecB.Code, snapRecB.Body.String())
	}

	// 3. Deleting past Claude succeeds while deleting past Codex fails closed when a Codex probe is unavailable.
	h := srv.handler()
	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	csrf := csrfCookieObj.Value

	delPastCX := doSecuredFrontRequest(h, uid, http.MethodDelete, "/api/agent-sessions/"+handlePastCX, nil, csrfCookieObj, csrf, nil)
	if delPastCX.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 deleting past Codex while background Codex probe is unavailable, got %d %s", delPastCX.Code, delPastCX.Body.String())
	}
	delPastCC := doSecuredFrontRequest(h, uid, http.MethodDelete, "/api/agent-sessions/"+handlePastCC, nil, csrfCookieObj, csrf, nil)
	if delPastCC.Code != http.StatusNoContent {
		t.Fatalf("expected 204 deleting past Claude while unrelated background Codex probe is unavailable, got %d %s", delPastCC.Code, delPastCC.Body.String())
	}
}

func TestAgentRegistryDeadMarkerWithUnavailableWitness(t *testing.T) {
	stateDir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := openAgentRegistryStore(filepath.Join(stateDir, "aliases.json"))
	if err != nil {
		t.Fatalf("openAgentRegistryStore: %v", err)
	}
	t.Cleanup(func() { store.close() })

	t0 := time.Date(2026, 12, 22, 3, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return t0 }

	auth := proto.Authority{
		Realm:          "main",
		Server:         "default",
		UID:            1000,
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "boot-1",
		ServerPID:      100,
		ServerStart:    1000,
		SessionID:      "$6",
		SessionCreated: 1790000000,
	}

	// Step 1: hooked Claude ran in %6 (PID 501 / start 9001).
	sums, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "main",
		BrokerUID:       1000,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "pane-mix",
				Authority: auth,
				Agent: &proto.AgentOccupant{
					Kind:       "claude",
					ID:         "claude-exited-1",
					State:      proto.AgentStateIdle,
					Presence:   proto.AgentPresenceReported,
					ReportedAt: t0.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%6",
					MarkerGen:    "gen-c1",
					Evidence:     proto.AgentWitnessCorroborated,
					Source:       proto.AgentWitnessSourceHook,
					ProcessPID:   501,
					ProcessStart: 9001,
					ReadEligible: true,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("observe step 1: %v", err)
	}
	handleClaude := sums[agentSummaryKey(auth, "claude", "claude-exited-1")].Handle

	// Step 2: a Codex agent is observed running in %6 (PID 602 / start 9500).
	t1 := t0.Add(10 * time.Second)
	store.now = func() time.Time { return t1 }
	sums2, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "main",
		BrokerUID:       1000,
		Fetch:           realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "pane-mix",
				Authority: auth,
				Agent: &proto.AgentOccupant{
					Kind:       "codex",
					ID:         "01a2991c-0006-7000-8000-000000000006",
					State:      proto.AgentStateWorking,
					Presence:   proto.AgentPresenceReported,
					ReportedAt: t1.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%6",
					Evidence:     proto.AgentWitnessCorroborated,
					Source:       proto.AgentWitnessSourceInferred,
					ProcessPID:   602,
					ProcessStart: 9500,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("observe step 2: %v", err)
	}
	handleCodex := sums2[agentSummaryKey(auth, "codex", "01a2991c-0006-7000-8000-000000000006")].Handle

	// Re-open Claude's visit so we can verify DeadPID+Unavailable simultaneously
	// closes the dead hooked Claude ("exited") while keeping unmatched Codex open!
	store.mu.Lock()
	claudeRec := store.byHandle[handleClaude]
	claudeRec.Visits[0].EndedAt = nil
	claudeRec.Visits[0].EndReason = ""
	store.mu.Unlock()

	// Step 3: 30s later (well past 5s grace), pane reports BOTH DeadPID=501 (dead prior hook)
	// AND Evidence=AgentWitnessUnavailable (running Codex temporarily unmatched).
	// Valid() MUST accept this combined witness; Claude closes as "exited" immediately,
	// while Codex stays open (not falsely closed as "disappeared").
	t2 := t1.Add(30 * time.Second)
	store.now = func() time.Time { return t2 }
	combinedW := &proto.AgentWitness{
		PaneID:    "%6",
		Evidence:  proto.AgentWitnessUnavailable,
		DeadPID:   501,
		DeadStart: 9001,
	}
	if !combinedW.Valid() {
		t.Fatalf("expected DeadPID + AgentWitnessUnavailable witness to be valid")
	}
	for step := 0; step < 3; step++ {
		store.now = func() time.Time { return t2.Add(time.Duration(step) * 10 * time.Second) }
		_, _, _, err = store.observeRealm(agentRealmObservation{
			Realm:           "main",
			BrokerUID:       1000,
			Fetch:           realmFetch{started: uint64(5 + step*2), ended: uint64(6 + step*2)},
			CompleteServers: map[string]bool{"default": true},
			Sessions: []agentObservedSession{
				{
					Server:    "default",
					Terminal:  "pane-mix",
					Authority: auth,
					Witness:   combinedW,
				},
			},
		})
		if err != nil {
			t.Fatalf("observe step 3.%d: %v", step, err)
		}
	}

	gotClaude, ok, err := store.get(handleClaude)
	if err != nil || !ok || gotClaude.Visits[0].EndedAt == nil || gotClaude.Visits[0].EndReason != "exited" {
		t.Fatalf("expected dead hooked Claude to close immediately as exited, got err=%v ok=%v visits=%+v", err, ok, gotClaude.Visits)
	}
	gotCodex, ok, err := store.get(handleCodex)
	if err != nil || !ok || gotCodex.Visits[0].EndedAt != nil {
		t.Fatalf("expected unmatched live Codex to remain open under Unavailable+DeadPID witness, got err=%v ok=%v visits=%+v", err, ok, gotCodex.Visits)
	}
}

func TestAgentRegistryWave3ALastWorkspaceLaunchCWDAndIncarnationFilter(t *testing.T) {
	t.Parallel()
	store, regPath, clockPtr := newTestAgentRegistryStore(t)
	now := *clockPtr
	uid := uint32(os.Getuid())
	auth1 := testRegistryAuthority("local", "default", "$1", 1700001000)
	auth2 := testRegistryAuthority("local", "default", "$2", 1700002000)
	auth3 := testRegistryAuthority("local", "default", "$3", 1700003000)
	wsAlpha := []AgentWorkspaceRef{{ID: "ws-alpha", Name: "Alpha"}}
	wsBeta := []AgentWorkspaceRef{{ID: "ws-beta", Name: "Beta"}}
	wsDeleted := []AgentWorkspaceRef{{ID: "ws-gone", Name: "Old Project"}}

	// 1. Agent 1 starts in Alpha with /srv/orig, then moves to Beta and reports drifted cwd /srv/orig/sub.
	sums1, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "t1", Authority: auth1,
				Workspaces: wsAlpha,
				Agent:      &proto.AgentOccupant{Kind: "claude", ID: "conv-w3a-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/orig", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-w3a-1", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
			{
				Server: "default", Terminal: "t2", Authority: auth2,
				Workspaces: wsDeleted,
				Agent:      &proto.AgentOccupant{Kind: "codex", ID: "conv-w3a-2", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/old", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%2", MarkerGen: "gen-w3a-2", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
			{
				Server: "default", Terminal: "t3", Authority: auth3,
				Workspaces: nil,
				Agent:      &proto.AgentOccupant{Kind: "codex", ID: "conv-w3a-3", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/none", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%3", MarkerGen: "gen-w3a-3", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
		},
	})
	if err != nil {
		t.Fatalf("observe 1: %v", err)
	}
	h1 := sums1[agentSummaryKey(auth1, "claude", "conv-w3a-1")].Handle
	h2 := sums1[agentSummaryKey(auth2, "codex", "conv-w3a-2")].Handle
	h3 := sums1[agentSummaryKey(auth3, "codex", "conv-w3a-3")].Handle

	// Move t1 from Alpha -> Beta and send a drifted LaunchCWD.
	*clockPtr = now.Add(5 * time.Second)
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "t1", Authority: auth1,
				Workspaces: wsBeta,
				Agent:      &proto.AgentOccupant{Kind: "claude", ID: "conv-w3a-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/orig/sub", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-w3a-1", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
			{Server: "default", Terminal: "t2", Authority: auth2, Workspaces: wsDeleted},
			{Server: "default", Terminal: "t3", Authority: auth3},
		},
	}); err != nil {
		t.Fatalf("observe 2: %v", err)
	}

	// Verify most-recent-first ordering AND original LaunchCWD preservation!
	rec1, ok, err := store.get(h1)
	if err != nil || !ok {
		t.Fatalf("get h1: ok=%v err=%v", ok, err)
	}
	if rec1.LaunchCWD != "/srv/orig" || rec1.Visits[0].LaunchCWD != "/srv/orig" {
		t.Fatalf("launch_cwd drifted: rec=%q visit=%q", rec1.LaunchCWD, rec1.Visits[0].LaunchCWD)
	}
	if len(rec1.Visits[0].Workspaces) != 2 || rec1.Visits[0].Workspaces[0].ID != "ws-beta" || rec1.Visits[0].Workspaces[1].ID != "ws-alpha" {
		t.Fatalf("expected most-recent-first workspaces [ws-beta, ws-alpha], got %+v", rec1.Visits[0].Workspaces)
	}
	// Multi-workspace membership test: terminal in Beta is ALSO added to Zeta
	// (alphabetically after Beta). Even though incoming is sorted [Beta, Zeta],
	// newly added Zeta MUST move to index 0, and repeating [Beta, Zeta] MUST
	// produce zero disk writes!
	wsBetaAndZeta := []AgentWorkspaceRef{{ID: "ws-beta", Name: "Beta"}, {ID: "ws-zeta", Name: "Zeta"}}
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 5, ended: 6},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "t1", Authority: auth1,
				Workspaces: wsBetaAndZeta,
				Agent:      &proto.AgentOccupant{Kind: "claude", ID: "conv-w3a-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/orig/sub", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-w3a-1", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
		},
	}); err != nil {
		t.Fatalf("observe multi-ws: %v", err)
	}
	rec1, _, _ = store.get(h1)
	if len(rec1.Visits[0].Workspaces) != 3 || rec1.Visits[0].Workspaces[0].ID != "ws-zeta" || rec1.Visits[0].Workspaces[1].ID != "ws-beta" {
		t.Fatalf("newly added Zeta must precede Beta despite alphabetical snapshot order, got %+v", rec1.Visits[0].Workspaces)
	}
	if err := store.flushIfDue(true); err != nil {
		t.Fatalf("flush: %v", err)
	}
	writesBefore := store.writeCountForTst
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 7, ended: 8},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "t1", Authority: auth1,
				Workspaces: wsBetaAndZeta,
				Agent:      &proto.AgentOccupant{Kind: "claude", ID: "conv-w3a-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/orig/sub", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-w3a-1", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
		},
	}); err != nil {
		t.Fatalf("observe repeat multi-ws: %v", err)
	}
	if err := store.flushIfDue(false); err != nil {
		t.Fatalf("flush repeat: %v", err)
	}
	if store.writeCountForTst != writesBefore {
		t.Fatalf("identical multi-ws repeat caused %d spurious writes", store.writeCountForTst-writesBefore)
	}
	// Remove Zeta leaving only Beta -> Beta returns to index 0.
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 9, ended: 10},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server: "default", Terminal: "t1", Authority: auth1,
				Workspaces: wsBeta,
				Agent:      &proto.AgentOccupant{Kind: "claude", ID: "conv-w3a-1", State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/orig/sub", ReportedAt: clockPtr.Unix()},
				Witness:    &proto.AgentWitness{PaneID: "%1", MarkerGen: "gen-w3a-1", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
		},
	}); err != nil {
		t.Fatalf("observe back to Beta: %v", err)
	}

	// End all three agents so we can test past_by_workspace + last_workspace filter!
	for step := 0; step < 2; step++ {
		*clockPtr = now.Add(time.Duration(20+step*10) * time.Second)
		if _, _, _, err := store.observeRealm(agentRealmObservation{
			Realm:           "local",
			BrokerUID:       uid,
			Fetch:           realmFetch{started: uint64(11 + step*2), ended: uint64(12 + step*2)},
			CompleteServers: map[string]bool{"default": true},
			Sessions: []agentObservedSession{
				{Server: "default", Terminal: "t1", Authority: auth1, Workspaces: wsBeta},
				{Server: "default", Terminal: "t2", Authority: auth2},
				{Server: "default", Terminal: "t3", Authority: auth3},
			},
		}); err != nil {
			t.Fatalf("observe end step %d: %v", step, err)
		}
	}

	// Live catalog: ws-beta was renamed to "Beta Renamed", ws-gone was deleted.
	wsCatalog := map[string]string{
		"ws-alpha": "Alpha",
		"ws-beta":  "Beta Renamed",
	}

	// Verify last_workspace projection: renamed resolves live name; deleted flags deleted=true; unassigned is nil.
	rec1, _, _ = store.get(h1)
	rec2, _, _ := store.get(h2)
	rec3, _, _ := store.get(h3)
	v1 := projectAgentRecord(rec1, false, true, emptyLiveSessionLookup(), nil, wsCatalog, nil)
	if v1.LastWorkspace == nil || v1.LastWorkspace.ID != "ws-beta" || v1.LastWorkspace.Name != "Beta Renamed" || v1.LastWorkspace.Deleted {
		t.Fatalf("expected renamed last_workspace ws-beta/'Beta Renamed', got %+v", v1.LastWorkspace)
	}
	v2 := projectAgentRecord(rec2, false, true, emptyLiveSessionLookup(), nil, wsCatalog, nil)
	if v2.LastWorkspace == nil || v2.LastWorkspace.ID != "ws-gone" || v2.LastWorkspace.Name != "Old Project" || !v2.LastWorkspace.Deleted {
		t.Fatalf("expected deleted last_workspace ws-gone/'Old Project' deleted=true, got %+v", v2.LastWorkspace)
	}
	// Fail-safe when catalog is nil (workspace store unavailable): must NOT mark deleted=true!
	v2NoCat := projectAgentRecord(rec2, false, true, emptyLiveSessionLookup(), nil, nil, nil)
	if v2NoCat.LastWorkspace == nil || v2NoCat.LastWorkspace.Deleted {
		t.Fatalf("nil workspace catalog must not mark last_workspace deleted: %+v", v2NoCat.LastWorkspace)
	}
	v3 := projectAgentRecord(rec3, false, true, emptyLiveSessionLookup(), nil, wsCatalog, nil)
	if v3.LastWorkspace != nil {
		t.Fatalf("unassigned agent should have nil last_workspace, got %+v", v3.LastWorkspace)
	}

	// Verify past_by_workspace counts & exact last_workspace filtering.
	itemsBeta, _, _, counts, err := store.list(agentRegistryFilter{
		Status:           "past",
		LastWorkspace:    "ws-beta",
		WorkspaceCatalog: wsCatalog,
	})
	if err != nil {
		t.Fatalf("list ws-beta: %v", err)
	}
	if len(itemsBeta) != 1 || itemsBeta[0].Handle != h1 {
		t.Fatalf("expected only h1 for last_workspace=ws-beta, got %+v", itemsBeta)
	}
	if counts.PastByWorkspace["ws-beta"] != 1 || counts.PastByWorkspace["__none__"] != 2 || counts.PastByWorkspace["ws-gone"] != 0 {
		t.Fatalf("unexpected past_by_workspace counts: %+v", counts.PastByWorkspace)
	}

	// __none__ matches BOTH unassigned (h3) and deleted-workspace (h2) past records!
	itemsNone, _, _, _, err := store.list(agentRegistryFilter{
		Status:           "past",
		LastWorkspace:    "__none__",
		WorkspaceCatalog: wsCatalog,
	})
	if err != nil {
		t.Fatalf("list __none__: %v", err)
	}
	if len(itemsNone) != 2 {
		t.Fatalf("expected 2 items for last_workspace=__none__ (unassigned + deleted), got %d", len(itemsNone))
	}

	// Verify terminal_incarnation exact matching (matches auth1 only, never auth2 or recreated same-name).
	inc1 := authorityDraftScopeString(auth1)
	itemsInc, _, _, _, err := store.list(agentRegistryFilter{
		Status:              "all",
		TerminalIncarnation: inc1,
	})
	if err != nil {
		t.Fatalf("list incarnation: %v", err)
	}
	if len(itemsInc) != 1 || itemsInc[0].Handle != h1 {
		t.Fatalf("expected only h1 for terminal_incarnation=%s, got %+v", inc1, itemsInc)
	}

	// Verify rollback-safe strict JSON persistence (no unknown fields introduced).
	if err := store.flushIfDue(true); err != nil {
		t.Fatalf("final flush: %v", err)
	}
	reloaded, err := openAgentRegistryStore(filepath.Join(filepath.Dir(regPath), "aliases.json"))
	if err != nil {
		t.Fatalf("strict reload failed: %v", err)
	}
	reloaded.close()
}

func TestAgentRegistryEphemeralVisitPromotionAndLegacyRoleScrub(t *testing.T) {
	t.Parallel()
	store, regPath, clockPtr := newTestAgentRegistryStore(t)
	uid := uint32(os.Getuid())
	auth := testRegistryAuthority("local", "default", "$42", 1700042000)

	// 1. Observe an agent inside an ephemeral shell (even if a legacy hook passes role="ephemeral").
	sums, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "persea-ephem-0123456789abcdef",
				Ephemeral: true,
				Authority: auth,
				Agent: &proto.AgentOccupant{
					Kind:       "claude",
					ID:         "conv-ephem-promote-1",
					Role:       proto.AgentRoleEphemeral,
					State:      proto.AgentStateWorking,
					Presence:   proto.AgentPresenceReported,
					LaunchCWD:  "/srv/app",
					ReportedAt: clockPtr.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%42",
					MarkerGen:    "gen-ephem-1",
					Source:       proto.AgentWitnessSourceHook,
					Evidence:     proto.AgentWitnessCorroborated,
					ReadEligible: true,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("observe ephemeral: %v", err)
	}
	handle := sums[agentSummaryKey(auth, "claude", "conv-ephem-promote-1")].Handle
	rec, ok, err := store.get(handle)
	if err != nil || !ok {
		t.Fatalf("get ephemeral handle: ok=%v err=%v", ok, err)
	}
	if rec.Role != "" {
		t.Fatalf("ephemeral shell must not stamp sticky role=ephemeral on record, got %q", rec.Role)
	}
	if len(rec.Visits) != 1 || !rec.Visits[0].Ephemeral {
		t.Fatalf("expected visit.Ephemeral=true, got %+v", rec.Visits)
	}

	// 2. Promote the session in place (same Authority/$42, renamed to "kept-dev", Ephemeral=false).
	*clockPtr = clockPtr.Add(5 * time.Second)
	if _, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{
			{
				Server:    "default",
				Terminal:  "kept-dev",
				Ephemeral: false,
				Authority: auth,
				Agent: &proto.AgentOccupant{
					Kind:       "claude",
					ID:         "conv-ephem-promote-1",
					State:      proto.AgentStateIdle,
					Presence:   proto.AgentPresenceReported,
					LaunchCWD:  "/srv/app",
					ReportedAt: clockPtr.Unix(),
				},
				Witness: &proto.AgentWitness{
					PaneID:       "%42",
					MarkerGen:    "gen-ephem-1",
					Source:       proto.AgentWitnessSourceHook,
					Evidence:     proto.AgentWitnessCorroborated,
					ReadEligible: true,
				},
			},
		},
	}); err != nil {
		t.Fatalf("observe promoted: %v", err)
	}
	rec2, ok, err := store.get(handle)
	if err != nil || !ok {
		t.Fatalf("get promoted: ok=%v err=%v", ok, err)
	}
	if rec2.Role != "" || len(rec2.Visits) != 1 || rec2.Visits[0].Ephemeral || rec2.Visits[0].Terminal != "kept-dev" {
		t.Fatalf("promotion failed to update visit cleanly: role=%q visits=%+v", rec2.Role, rec2.Visits)
	}

	// 3. Projection carries live PanePath and PanePathLossy without mutating persisted LaunchCWD.
	live := emptyLiveSessionLookup()
	ak := authorityKey(auth)
	live.aliveByAuth[ak] = true
	live.nameByAuth[ak] = "kept-dev"
	live.ephemeralByAuth[ak] = false
	live.panePathByAuth[ak] = "/srv/app/subdir"
	view := projectAgentRecord(rec2, true, true, live, nil, nil, nil)
	if view.LaunchCWD != "/srv/app" || view.Live == nil || view.Live.PanePath != "/srv/app/subdir" || view.Live.Ephemeral {
		t.Fatalf("unexpected live CWD projection: %+v", view)
	}
	if len(view.Terminals) != 1 || view.Terminals[0].PanePath != "/srv/app/subdir" || view.Terminals[0].Ephemeral {
		t.Fatalf("unexpected terminal CWD/ephemeral projection: %+v", view.Terminals)
	}

	// 4. Legacy persisted role="ephemeral" on disk is scrubbed cleanly on reload.
	store.mu.Lock()
	store.byHandle[handle].Role = proto.AgentRoleEphemeral
	store.dirtyLifecycle = true
	store.mu.Unlock()
	if err := store.flushIfDue(true); err != nil {
		t.Fatalf("flush legacy role: %v", err)
	}
	reloaded, err := openAgentRegistryStore(filepath.Join(filepath.Dir(regPath), "aliases.json"))
	if err != nil {
		t.Fatalf("reload legacy role: %v", err)
	}
	defer reloaded.close()
	gotReloaded, ok, err := reloaded.get(handle)
	if err != nil || !ok || gotReloaded.Role != "" {
		t.Fatalf("expected legacy role=ephemeral cleared on load, got ok=%v err=%v role=%q", ok, err, gotReloaded.Role)
	}
}

func TestBuildAgentRefDescriptorCrossRealmRedactsPanePath(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 25, 9, 0, 0, 0, time.UTC)
	auth := proto.Authority{
		Realm:          "local",
		Server:         "default",
		UID:            1000,
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "boot-1",
		ServerPID:      101,
		ServerStart:    1000,
		SessionID:      "$7",
		SessionCreated: now.Unix() - 120,
	}
	rec := AgentRegistryRecord{
		Handle:       "ag_redacted01",
		Realm:        "local",
		Kind:         "codex",
		AgentID:      "conv-redact-1",
		Alias:        "SecretWork",
		LaunchCWD:    "/private/launch/dir",
		Status:       "live",
		LiveState:    proto.AgentStateWorking,
		FirstSeenAt:  now.Add(-2 * time.Minute),
		LastActiveAt: now,
		VisitCount:   1,
		Visits: []AgentVisitRecord{
			{
				Visit:        1,
				Server:       "default",
				Terminal:     "work",
				Authority:    auth,
				StartedAt:    now.Add(-2 * time.Minute),
				LastActiveAt: now,
				LaunchCWD:    "/private/launch/dir",
			},
		},
	}
	live := emptyLiveSessionLookup()
	live.allComplete = true
	ak := authorityKey(auth)
	live.aliveByAuth[ak] = true
	live.nameByAuth[ak] = "work"
	live.panePathByAuth[ak] = "/private/live/subdir"
	live.panePathLossyByAuth[ak] = true

	// Same-realm descriptor keeps both LaunchCWD and live PanePath.
	sameRealm := buildAgentRefDescriptor(rec, live, nil, nil, nil, now, false)
	if sameRealm.LaunchCWD != "/private/launch/dir" {
		t.Fatalf("same-realm descriptor lost launch_cwd: %+v", sameRealm)
	}
	if len(sameRealm.CurrentTerminals) != 1 || sameRealm.CurrentTerminals[0].PanePath != "/private/live/subdir" || !sameRealm.CurrentTerminals[0].PanePathLossy {
		t.Fatalf("same-realm descriptor lost pane_path: %+v", sameRealm.CurrentTerminals)
	}

	// Cross-realm descriptor (omitLaunchPaths=true) must redact LaunchCWD AND PanePath/PanePathLossy everywhere.
	crossRealm := buildAgentRefDescriptor(rec, live, nil, nil, nil, now, true)
	raw, err := json.Marshal(crossRealm)
	if err != nil {
		t.Fatalf("marshal cross-realm descriptor: %v", err)
	}
	text := string(raw)
	if strings.Contains(text, "/private/launch/dir") || strings.Contains(text, "/private/live/subdir") || strings.Contains(text, "pane_path") {
		t.Fatalf("cross-realm descriptor leaked paths: %s", text)
	}
	if len(crossRealm.CurrentTerminals) != 1 || crossRealm.CurrentTerminals[0].PanePath != "" || crossRealm.CurrentTerminals[0].PanePathLossy {
		t.Fatalf("cross-realm CurrentTerminals retained pane_path: %+v", crossRealm.CurrentTerminals)
	}
	if crossRealm.LastTerminal == nil || crossRealm.LastTerminal.PanePath != "" || crossRealm.LastTerminal.PanePathLossy {
		t.Fatalf("cross-realm LastTerminal retained pane_path: %+v", crossRealm.LastTerminal)
	}
	if len(crossRealm.Terminals) != 1 || crossRealm.Terminals[0].PanePath != "" || crossRealm.Terminals[0].PanePathLossy {
		t.Fatalf("cross-realm Terminals retained pane_path: %+v", crossRealm.Terminals)
	}
}

func TestAgentRegistryRecoveryBackoffAndImmediateReset(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := openAgentRegistryStore(filepath.Join(dir, "aliases.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.close() })

	baseNow := time.Date(2026, 12, 26, 4, 0, 0, 0, time.UTC)
	curNow := baseNow
	store.now = func() time.Time { return curNow }

	uid := uint32(os.Getuid())
	auth := testRegistryAuthority("local", "default", "$1", baseNow.Unix()-60)

	// No live records -> idle 55s cadence.
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryRecoveryMaxAge {
		t.Fatalf("empty realm recovery maxAge = %v, want %v", got, agentRegistryRecoveryMaxAge)
	}

	makeObs := func(clock uint64, state string, incomplete bool, activePane string, absent bool) agentRealmObservation {
		sess := agentObservedSession{
			Server:    "default",
			Terminal:  "work",
			Authority: auth,
		}
		if !absent {
			sess.Agent = &proto.AgentOccupant{
				Kind:       "codex",
				ID:         "01a2991c-0001-7000-8000-000000000001",
				State:      state,
				Presence:   proto.AgentPresenceReported,
				ReportedAt: baseNow.Unix(),
			}
			sess.Witness = &proto.AgentWitness{
				PaneID:       "%1",
				MarkerGen:    "proc-501-9001",
				Evidence:     proto.AgentWitnessCorroborated,
				Source:       proto.AgentWitnessSourceInferred,
				ProcessPID:   501,
				ProcessStart: 9001,
			}
		} else {
			sess.Witness = &proto.AgentWitness{
				PaneID:   activePane,
				Evidence: proto.AgentWitnessAbsent,
			}
		}
		return agentRealmObservation{
			Realm:           "local",
			BrokerUID:       uid,
			Fetch:           realmFetch{started: clock, ended: clock + 1},
			CompleteServers: map[string]bool{"default": !incomplete},
			IncompleteRealm: incomplete,
			Sessions:        []agentObservedSession{sess},
		}
	}

	// Pass 0: new live agent minted -> fast 9s recovery.
	if _, _, _, err := store.observeRealm(makeObs(1, proto.AgentStateIdle, false, "%1", false)); err != nil {
		t.Fatal(err)
	}
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryLiveRecoveryMaxAge {
		t.Fatalf("after new live record maxAge = %v, want %v", got, agentRegistryLiveRecoveryMaxAge)
	}

	// Consecutive unchanged, fully corroborated passes step up toward 45s cap: 19s -> 29s -> 39s -> 45s -> 45s.
	wantSteps := []time.Duration{19 * time.Second, 29 * time.Second, 39 * time.Second, 45 * time.Second, 45 * time.Second}
	clock := uint64(3)
	for i, want := range wantSteps {
		curNow = curNow.Add(10 * time.Second)
		if _, _, _, err := store.observeRealm(makeObs(clock, proto.AgentStateIdle, false, "%1", false)); err != nil {
			t.Fatal(err)
		}
		clock += 2
		if got := store.realmRecoveryMaxAge("local"); got != want {
			t.Fatalf("clean pass %d maxAge = %v, want %v", i+1, got, want)
		}
	}

	// Volatile state change (idle -> working) immediately resets to fast 9s cadence.
	curNow = curNow.Add(45 * time.Second)
	if _, _, _, err := store.observeRealm(makeObs(clock, proto.AgentStateWorking, false, "%1", false)); err != nil {
		t.Fatal(err)
	}
	clock += 2
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryLiveRecoveryMaxAge {
		t.Fatalf("volatile state change did not reset backoff: got %v want %v", got, agentRegistryLiveRecoveryMaxAge)
	}

	// Step up once, then verify occupancy-notify reset returns to 9s immediately.
	curNow = curNow.Add(10 * time.Second)
	_, _, _, _ = store.observeRealm(makeObs(clock, proto.AgentStateWorking, false, "%1", false))
	clock += 2
	if got := store.realmRecoveryMaxAge("local"); got != 19*time.Second {
		t.Fatalf("expected stepped-up 19s maxAge, got %v", got)
	}
	store.resetRealmRecoveryBackoff("local")
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryLiveRecoveryMaxAge {
		t.Fatalf("resetRealmRecoveryBackoff did not reset to 9s: got %v", got)
	}

	// Step up once, then incomplete server evidence resets immediately to 9s.
	curNow = curNow.Add(10 * time.Second)
	_, _, _, _ = store.observeRealm(makeObs(clock, proto.AgentStateWorking, false, "%1", false))
	clock += 2
	if got := store.realmRecoveryMaxAge("local"); got != 19*time.Second {
		t.Fatalf("expected 19s before incomplete pass, got %v", got)
	}
	curNow = curNow.Add(20 * time.Second)
	_, _, _, _ = store.observeRealm(makeObs(clock, proto.AgentStateWorking, true, "%1", false))
	clock += 2
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryLiveRecoveryMaxAge {
		t.Fatalf("incomplete evidence did not reset backoff to 9s: got %v", got)
	}

	// Active-pane switch produces unresolved pane + Unverified -> stays at fast 9s cadence,
	// and carries inferred WitnessSource/ProcessPID/ProcessStart so targeted probe can confirm exit.
	curNow = curNow.Add(10 * time.Second)
	_, unresolved, _, err := store.observeRealm(makeObs(clock, proto.AgentStateWorking, false, "%2", true))
	if err != nil {
		t.Fatal(err)
	}
	if len(unresolved) != 1 {
		t.Fatalf("expected 1 unresolved pane after active-pane switch, got %+v", unresolved)
	}
	u := unresolved[0]
	if u.WitnessSource != proto.AgentWitnessSourceInferred || u.ProcessPID != 501 || u.ProcessStart != 9001 || u.MarkerGen != "proc-501-9001" {
		t.Fatalf("unresolved inferred Codex pane lost process witness: %+v", u)
	}
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryLiveRecoveryMaxAge {
		t.Fatalf("unresolved/unverified realm must stay on fast 9s cadence, got %v", got)
	}

	// Unavailable probe keeps record live+Unverified and fast recovery.
	store.reconcilePaneProbe(u, proto.AgentWitnessUnavailable)
	rec, ok, _ := store.get(u.Handle)
	if !ok || rec.Status != "live" || !rec.Unverified {
		t.Fatalf("unavailable probe should keep inferred Codex live+unverified, got %+v", rec)
	}

	// Absent probe (broker confirmed definitive PID death) closes visit with EndReason="exited"
	// and transitions realm back to 55s idle cadence.
	store.reconcilePaneProbe(u, proto.AgentWitnessAbsent)
	rec, ok, _ = store.get(u.Handle)
	if !ok || rec.Status != "ended" || rec.Unverified || len(rec.Visits) != 1 || rec.Visits[0].EndedAt == nil || rec.Visits[0].EndReason != "exited" {
		t.Fatalf("absent probe on inferred Codex did not close cleanly as exited: %+v", rec)
	}
	if got := store.realmRecoveryMaxAge("local"); got != agentRegistryRecoveryMaxAge {
		t.Fatalf("ended realm should return to idle 55s cadence, got %v", got)
	}
}

func TestAgentRegistryFrequentInventoryPollingDoesNotSuppressExitProbes(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "ptfd-5s-probe-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	uid := uint32(os.Getuid())
	auth := testRegistryAuthority("main", "default", "$1", 1700002001)
	auth.UID = uid

	var probeCalls atomic.Int32
	var processExited atomic.Bool
	brokerSock := filepath.Join(dir, "broker.sock")
	ln, err := net.Listen("unix", brokerSock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				for {
					frame, err := proto.ReadFrame(conn)
					if err != nil || frame.Type != proto.FrameControl {
						return
					}
					ctrl, err := proto.DecodeControl(frame.Payload)
					if err != nil {
						return
					}
					switch ctrl.Type {
					case "hello":
						_ = writeControl(conn, proto.Control{
							Type: "hello_ok",
							V:    1,
							Capabilities: []string{
								proto.BrokerCapabilityAgentWitness,
								proto.BrokerCapabilityAgentWitnessV2,
								proto.BrokerCapabilityAgentSnapshot,
							},
						})
					case "inventory":
						// Active pane switched to %2 (plain shell) while inferred Codex lives on %1.
						_ = writeControl(conn, proto.Control{
							Type: "inventory_ok",
							Servers: []proto.ServerInventory{{
								Label:  "default",
								Status: "ok",
								Sessions: []proto.Session{{
									Authority: auth,
									Name:      "work",
									AgentWitness: &proto.AgentWitness{
										PaneID:   "%2",
										Evidence: proto.AgentWitnessAbsent,
									},
								}},
							}},
						})
					case proto.ControlAgentProbe:
						probeCalls.Add(1)
						mode := proto.AgentWitnessUnavailable
						if processExited.Load() {
							mode = proto.AgentWitnessAbsent
						}
						_ = writeControl(conn, proto.Control{
							Type: proto.ControlAgentProbeOK,
							Mode: mode,
						})
					default:
						return
					}
				}
			}(c)
		}
	}()

	stateDir := filepath.Join(dir, "state")
	_ = os.Mkdir(stateDir, 0o700)
	_ = os.Chmod(stateDir, 0o700)
	staticDir := filepath.Join(dir, "static")
	_ = os.Mkdir(staticDir, 0o700)
	cfg := config.Front{
		Ingress: config.Ingress{
			SocketPath:        filepath.Join(dir, "front.sock"),
			PeerUID:           uid,
			PeerUIDConfigured: true,
			CanonicalHost:     "127.0.0.1:8443",
			OperatorLogin:     "operator@example.com",
			MaxConnections:    16,
		},
		Realms: []config.Realm{
			{Name: "main", DisplayName: "Main", Socket: brokerSock, BrokerUID: uid, BrokerUIDConfigured: true},
		},
		AliasStorePath:   filepath.Join(stateDir, "aliases.json"),
		HandleTTLSeconds: 120,
		HandleCapacity:   64,
	}
	srv := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	t.Cleanup(func() { srv.agentRegistry.close() })

	curNow := time.Date(2026, 12, 26, 5, 0, 0, 0, time.UTC)
	srv.agentRegistry.now = func() time.Time { return curNow }

	// Seed live inferred Codex on pane %1.
	sums, _, _, err := srv.agentRegistry.observeRealm(agentRealmObservation{
		Realm:           "main",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "work",
			Authority: auth,
			Agent:     &proto.AgentOccupant{Kind: "codex", ID: "01a2991c-0001-7000-8000-000000000001", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
			Witness:   &proto.AgentWitness{PaneID: "%1", MarkerGen: "proc-601-9002", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceInferred, ProcessPID: 601, ProcessStart: 9002},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	handle := sums[agentSummaryKey(auth, "codex", "01a2991c-0001-7000-8000-000000000001")].Handle
	srv.inventoryClock.Store(10)

	simulate5sBrowserPoll := func() {
		started := srv.inventoryClock.Add(1)
		res := fetchRealmInventoryCtx(context.Background(), cfg.Realms[0])
		if res.err != nil {
			t.Fatalf("simulated 5s poll: %v", res.err)
		}
		res.fetch = realmFetch{started: started, ended: srv.inventoryClock.Add(1)}
		srv.observeRealmAgentInventory(cfg.Realms[0], res, res.fetch, nil, nil, nil)
	}

	// t=+5s: 5s browser poll observes active pane switched to %2. Even though
	// realmLastSeen is 0s old, pending unresolved pane %1 MUST be due for probe!
	curNow = curNow.Add(5 * time.Second)
	simulate5sBrowserPoll()
	if !srv.agentRegistry.realmNeedsRecovery("main", srv.agentRegistry.realmRecoveryMaxAge("main")) {
		t.Fatal("pending unresolved pane must make recovery probe due immediately despite fresh 5s inventory")
	}
	srv.runAgentRegistryRecoveryPass(context.Background())
	if probeCalls.Load() != 1 {
		t.Fatalf("expected 1 probe call on initial recovery pass, got %d", probeCalls.Load())
	}

	// t=+10s: another 5s browser poll runs; probe was only 5s ago (<9s), so no redundant probe yet.
	curNow = curNow.Add(5 * time.Second)
	simulate5sBrowserPoll()
	if srv.agentRegistry.realmNeedsRecovery("main", srv.agentRegistry.realmRecoveryMaxAge("main")) {
		t.Fatal("probe should not re-fire before 9s probe interval elapses")
	}

	// t=+15s: Codex on inactive pane %1 has now exited, and another 5s browser
	// poll JUST refreshed realmLastSeen (age=0s!). Probe age is 10s >= 9s, so
	// recovery pass MUST still run and close the dead inferred Codex as exited!
	processExited.Store(true)
	curNow = curNow.Add(5 * time.Second)
	simulate5sBrowserPoll()
	if !srv.agentRegistry.realmNeedsRecovery("main", srv.agentRegistry.realmRecoveryMaxAge("main")) {
		t.Fatal("5s UI polling suppressed 9s unresolved-pane exit probe")
	}
	srv.runAgentRegistryRecoveryPass(context.Background())
	if probeCalls.Load() != 2 {
		t.Fatalf("expected 2nd probe call after 10s elapsed, got %d", probeCalls.Load())
	}
	rec, ok, _ := srv.agentRegistry.get(handle)
	if !ok || rec.Status != "ended" || rec.Unverified || len(rec.Visits) != 1 || rec.Visits[0].EndReason != "exited" {
		t.Fatalf("inferred Codex did not close as exited under 5s UI polling: %+v", rec)
	}
}

func TestAgentRegistryUnavailableActivePaneStillProbesPriorPane(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := openAgentRegistryStore(filepath.Join(dir, "aliases.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.close() })

	now := time.Date(2026, 12, 26, 6, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }
	uid := uint32(os.Getuid())
	auth := testRegistryAuthority("local", "default", "$1", now.Unix()-60)

	// 1. Live inferred Codex A on pane %1.
	sums, _, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "work",
			Authority: auth,
			Agent:     &proto.AgentOccupant{Kind: "codex", ID: "01a2991c-0001-7000-8000-000000000001", State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported},
			Witness:   &proto.AgentWitness{PaneID: "%1", MarkerGen: "proc-701-8001", Evidence: proto.AgentWitnessCorroborated, Source: proto.AgentWitnessSourceInferred, ProcessPID: 701, ProcessStart: 8001},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	handle := sums[agentSummaryKey(auth, "codex", "01a2991c-0001-7000-8000-000000000001")].Handle

	// 2. User switches active pane to %2, where an unmatched agent produces
	// session-wide AgentWitnessUnavailable on %2 (different pane ID from %1!).
	now = now.Add(5 * time.Second)
	_, unresolved, _, err := store.observeRealm(agentRealmObservation{
		Realm:           "local",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 3, ended: 4},
		CompleteServers: map[string]bool{"default": true},
		Sessions: []agentObservedSession{{
			Server:    "default",
			Terminal:  "work",
			Authority: auth,
			Agent:     &proto.AgentOccupant{Kind: "codex", State: proto.AgentStateUnknown, Presence: proto.AgentPresenceDetected},
			Witness:   &proto.AgentWitness{PaneID: "%2", Evidence: proto.AgentWitnessUnavailable},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(unresolved) != 1 || unresolved[0].Handle != handle || unresolved[0].PaneID != "%1" || unresolved[0].ProcessPID != 701 || unresolved[0].ProcessStart != 8001 {
		t.Fatalf("unavailable witness on active pane %%2 suppressed targeted probe of prior pane %%1: unresolved=%+v", unresolved)
	}

	// 3. Targeted probe confirms prior pane %1's inferred Codex exited -> closes cleanly.
	store.reconcilePaneProbe(unresolved[0], proto.AgentWitnessAbsent)
	rec, ok, _ := store.get(handle)
	if !ok || rec.Status != "ended" || rec.Unverified || len(rec.Visits) != 1 || rec.Visits[0].EndReason != "exited" {
		t.Fatalf("prior pane inferred Codex failed to close as exited when active pane %%2 was unavailable: %+v", rec)
	}
}
