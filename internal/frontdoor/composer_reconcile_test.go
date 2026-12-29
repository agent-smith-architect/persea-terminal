package frontdoor

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

var composerComplete = map[string]bool{"local\x00private": true}

// composerAuthority is the session of composerScope(session), restarted
// `restart` times.
func composerAuthority(session, restart int) proto.Authority {
	a, _ := dashboardScopeAuthority(composerScope(session))
	a.ServerPID += restart
	a.SessionCreated += int64(restart) * 1000
	return a
}

func (f *composerFixture) see(complete map[string]bool, sessions ...aliasSession) {
	f.t.Helper()
	if blocked, err := f.reconcile(sessions, complete); err != nil || blocked != 0 {
		f.t.Fatalf("reconcile: blocked=%d %v", blocked, err)
	}
	if !f.state.valid() {
		f.t.Fatalf("reconcile left an invalid state: %+v", f.state)
	}
}

func (f *composerFixture) recordAt(a proto.Authority) *composerRecord {
	scope, _ := dashboardScope(a)
	for i := range f.state.Records {
		if f.state.Records[i].Scope == scope {
			return &f.state.Records[i]
		}
	}
	return nil
}

func TestComposerRecordFollowsItsSession(t *testing.T) {
	f := newComposerFixture(t)
	id := f.one(draftOp("o1", 1, 0, 0, "draft")).RecordID
	f.send(f.insertOp("o2", 1, 1, 0, "h1", "prompt", composerNotSent))
	first, second := composerAuthority(1, 0), composerAuthority(1, 1)

	// An incomplete list is enough to learn a name, not to move anything.
	f.see(nil, aliasSession{first, "main"})
	if f.record(1).Name != "main" {
		t.Fatal("name not recorded")
	}
	rev := f.state.Rev
	f.see(composerComplete, aliasSession{first, "main"})
	if f.state.Rev != rev {
		t.Fatal("an unchanged inventory wrote the file")
	}
	f.see(nil, aliasSession{second, "main"})
	if f.recordAt(second) != nil {
		t.Fatal("moved on an incomplete list")
	}
	f.see(composerComplete, aliasSession{first, "main"}, aliasSession{second, "other"})
	if f.recordAt(second) != nil {
		t.Fatal("moved away from a session that runs")
	}
	touched := f.record(1).TouchedAt
	f.clock = f.clock.Add(24 * time.Hour)
	f.see(composerComplete, aliasSession{second, "main"})
	r := f.recordAt(second)
	if r == nil || r.RecordID != id || r.Draft != "draft" || r.DraftRev != f.state.Rev || r.TouchedAt != touched || len(f.state.Records) != 1 {
		t.Fatalf("after the restart: %+v", f.state.Records)
	}
	if f.state.History[0].RecordID != id {
		t.Fatal("the prompt lost its session")
	}
	f.see(composerComplete, aliasSession{second, "renamed"})
	third := composerAuthority(1, 2)
	f.see(composerComplete, aliasSession{third, "main"})
	if f.recordAt(third) != nil {
		t.Fatal("followed a name the session no longer had")
	}
	f.see(composerComplete, aliasSession{third, "renamed"})
	if f.recordAt(third) == nil {
		t.Fatal("did not follow the new name")
	}
}

func TestComposerRecordStaysWhenAnythingButTheIncarnationChanged(t *testing.T) {
	for name, change := range map[string]func(*proto.Authority){
		"uid":            func(a *proto.Authority) { a.UID++ },
		"selector value": func(a *proto.Authority) { a.SelectorValue = "/tmp/other.sock" },
		"selector kind":  func(a *proto.Authority) { a.SelectorKind, a.SelectorValue = "socket_name", "test" },
		"server":         func(a *proto.Authority) { a.Server = "second" },
		"realm":          func(a *proto.Authority) { a.Realm = "second" },
	} {
		t.Run(name, func(t *testing.T) {
			f := newComposerFixture(t)
			f.send(draftOp("o1", 1, 0, 0, "draft"))
			f.see(composerComplete, aliasSession{composerAuthority(1, 0), "main"})
			next := composerAuthority(1, 1)
			change(&next)
			complete := map[string]bool{"local\x00private": true, "local\x00second": true, "second\x00private": true}
			f.see(complete, aliasSession{next, "main"})
			if f.recordAt(next) != nil || f.draft(1) != "draft" {
				t.Fatalf("moved to another place: %+v", f.state.Records)
			}
		})
	}
}

func TestComposerCompetingRecordsLoseNoText(t *testing.T) {
	stale := func(t *testing.T) *composerFixture {
		f := newComposerFixture(t)
		// Three incarnations of "main", each with a draft and a prompt.
		for restart := 0; restart < 3; restart++ {
			a := composerAuthority(1, restart)
			scope, _ := dashboardScope(a)
			op := draftOp(fmt.Sprintf("d%d", restart), 1, f.state.Rev, 0, fmt.Sprintf("draft %d", restart))
			insert := f.insertOp(fmt.Sprintf("i%d", restart), 1, f.state.Rev, 0, fmt.Sprintf("h%d", restart), fmt.Sprintf("prompt %d", restart), composerNotSent)
			op.Scope, insert.Scope = scope, scope
			f.send(op, insert)
			f.see(nil, aliasSession{a, "main"})
			f.clock = f.clock.Add(time.Minute)
		}
		return f
	}
	live := composerAuthority(1, 9)
	liveScope, _ := dashboardScope(live)
	texts := func(f *composerFixture) string {
		id := f.recordAt(live).RecordID
		out := []string{}
		for _, e := range f.state.History {
			if e.RecordID != id {
				t.Fatalf("%q lost its session", e.Text)
			}
			out = append(out, e.State+":"+e.Text)
		}
		return strings.Join(out, "|")
	}
	t.Run("the newest stale record takes the session", func(t *testing.T) {
		f := stale(t)
		newest := f.recordAt(composerAuthority(1, 2)).RecordID
		f.see(composerComplete, aliasSession{live, "main"})
		r := f.recordAt(live)
		if len(f.state.Records) != 1 || r.RecordID != newest || r.Draft != "draft 2" || r.DraftRev != f.state.Rev {
			t.Fatalf("%+v", f.state.Records)
		}
		if got := texts(f); got != "not_sent:prompt 0|not_sent:prompt 1|not_sent:prompt 2|not_sent:draft 0|not_sent:draft 1" {
			t.Fatalf("history %s", got)
		}
	})
	t.Run("what is written now wins", func(t *testing.T) {
		f := stale(t)
		newest := f.recordAt(composerAuthority(1, 2)).RecordID
		op := draftOp("live", 1, f.state.Rev, 0, "typed now")
		op.Scope = liveScope
		written := f.one(op)
		f.see(composerComplete, aliasSession{live, "main"})
		r := f.recordAt(live)
		if len(f.state.Records) != 1 || r.RecordID != newest || r.Draft != "typed now" || r.DraftRev != written.DraftRev {
			t.Fatalf("%+v", f.state.Records)
		}
		if got := texts(f); !strings.HasSuffix(got, "|not_sent:draft 2|not_sent:draft 0|not_sent:draft 1") {
			t.Fatalf("history %s", got)
		}
		// Its page still has the merged record's ID and goes on typing.
		more := draftOp("live2", 1, f.state.Rev, written.DraftRev, "typed now and more")
		more.Scope, more.RecordID = liveScope, written.RecordID
		before := len(f.state.History)
		if got := f.one(more); got.Status != composerApplied || got.RecordID != newest || len(f.state.History) != before {
			t.Fatalf("%+v", got)
		}
	})
	t.Run("an empty live record takes the draft", func(t *testing.T) {
		f := stale(t)
		insert := f.insertOp("live", 1, f.state.Rev, 0, "h9", "prompt 9", composerNotSent)
		insert.Scope = liveScope
		f.send(insert)
		f.see(composerComplete, aliasSession{live, "main"})
		if r := f.recordAt(live); len(f.state.Records) != 1 || r.Draft != "draft 2" || !strings.Contains(texts(f), "prompt 9") {
			t.Fatalf("%+v", f.state.Records)
		}
	})
	t.Run("equal revisions get a new one", func(t *testing.T) {
		f := newComposerFixture(t)
		op := draftOp("live", 1, 0, 0, "typed now")
		op.Scope = liveScope
		f.send(draftOp("old", 1, 0, 0, "old"), op)
		f.see(nil, aliasSession{composerAuthority(1, 0), "main"})
		f.see(composerComplete, aliasSession{live, "main"})
		if r := f.recordAt(live); r.Draft != "typed now" || r.DraftRev != f.state.Rev {
			t.Fatalf("a page of the old record would not notice the new text: %+v", r)
		}
	})
	t.Run("without room nothing changes", func(t *testing.T) {
		f := stale(t)
		f.fill(composerMaxHistory-len(f.state.History), func(i int) composerOp {
			return f.insertOp(fmt.Sprintf("fill%d", i), 2, f.state.Rev, 0, fmt.Sprintf("fill%d", i), fmt.Sprintf("fill %d", i), composerNotSent)
		})
		before := f.onDisk()
		blocked, err := f.reconcile([]aliasSession{{live, "main"}, {composerAuthority(2, 0), "second"}}, composerComplete)
		if err != nil || blocked != 1 || f.recordAt(live) != nil || len(f.state.Records) != len(before.Records) {
			t.Fatalf("blocked=%d %v", blocked, err)
		}
		if f.record(2).Name != "second" {
			t.Fatal("one blocked session stopped the others")
		}
	})
	t.Run("a write that fails changes nothing", func(t *testing.T) {
		f := stale(t)
		f.file.fileSync = func(*os.File) error { return errors.New("disk") }
		before := f.state
		if _, err := f.reconcile([]aliasSession{{live, "main"}}, composerComplete); !errors.Is(err, errComposerUnavailable) || f.state.Rev != before.Rev || len(f.state.Records) != 3 {
			t.Fatalf("%v %+v", err, f.state.Records)
		}
	})
}

func composerServer(t *testing.T, mutate func(*config.Front)) *Server {
	t.Helper()
	cfg := ergoFrontConfig(t)
	cfg.ComposerRetentionDays = 30
	if mutate != nil {
		mutate(&cfg)
	}
	s := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	if s.composerErr != nil || s.composer == nil {
		t.Fatal(s.composerErr)
	}
	return s
}

func composerPost(t *testing.T, s *Server, ops ...composerOp) composerResponse {
	t.Helper()
	state, err := s.composer.current()
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(composerRequest{StoreGen: state.StoreGen, KnownRev: state.Rev, Ops: ops})
	w := ergoRequest(t, s, "POST", "http://localhost/api/composer-state", "application/json", strings.NewReader(string(body)), nil)
	var response composerResponse
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil {
		t.Fatalf("post=%d %s", w.Code, w.Body.String())
	}
	return response
}

func TestComposerFollowsRepeatedTmuxRestartsOverRealBroker(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Fatal("tmux is required")
	}
	label := fmt.Sprintf("pt-composer-%d-%d", os.Getpid(), time.Now().UnixNano())
	tmux := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("tmux", append([]string{"-L", label, "-f", "/dev/null"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("private tmux: %v: %s", err, out)
		}
	}
	t.Cleanup(func() { _ = exec.Command("tmux", "-L", label, "kill-server").Run() })
	// Quick Shells are off, and one from before survives: it is listed like any
	// session, but its name means nothing after a restart.
	const survivor = "persea-ephem-0123456789abcdef"
	start := func(first, second string) {
		t.Helper()
		for _, name := range []string{first, second, survivor} {
			tmux("new-session", "-d", "-s", name, "sleep 300")
		}
	}
	start("main", "logs")
	socket := filepath.Join(shortTestDir(t), "broker.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		done <- broker.Serve(listener, config.Broker{Realm: "r", FrontUID: uint32(os.Getuid()), FrontUIDConfigured: true, Servers: []config.TmuxServer{{Label: "s", SocketName: label}}})
	}()
	t.Cleanup(func() {
		_ = listener.Close()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("broker did not stop")
		}
	})
	s := composerServer(t, func(cfg *config.Front) { cfg.Realms[0].Socket = socket })
	inventory := func() (map[string]string, string) {
		t.Helper()
		w := ergoRequest(t, s, "GET", "http://localhost/api/inventory", "", nil, nil)
		var parsed struct {
			Realms []struct {
				Servers []struct {
					Sessions []struct {
						Name      string          `json:"name"`
						Authority proto.Authority `json:"authority"`
					} `json:"sessions"`
				} `json:"servers"`
			} `json:"realms"`
			ComposerETag string `json:"composer_etag"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &parsed) != nil || len(parsed.Realms) != 1 || len(parsed.Realms[0].Servers) != 1 || len(parsed.Realms[0].Servers[0].Sessions) != 3 {
			t.Fatalf("inventory=%d %s", w.Code, w.Body.String())
		}
		scopes := map[string]string{}
		for _, session := range parsed.Realms[0].Servers[0].Sessions {
			scopes[session.Name], _ = dashboardScope(session.Authority)
		}
		return scopes, parsed.ComposerETag
	}
	record := func(scope string) *composerRecord {
		t.Helper()
		state, err := s.composer.current()
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range state.Records {
			if r.Scope == scope {
				return &r
			}
		}
		return nil
	}
	scopes, _ := inventory()
	ids := map[string]string{}
	for name, scope := range scopes {
		response := composerPost(t, s, composerOp{OpID: "first-" + name, Kind: composerOpDraft, Scope: scope, Text: "draft of " + name, SeenRev: s.composer.state.Rev})
		ids[name] = response.Results[0].RecordID
	}
	if r := record(scopes["main"]); r.Name != "main" {
		t.Fatalf("the first write did not take the verified name: %+v", r)
	}
	if r := record(scopes[survivor]); r.Name != "" {
		t.Fatalf("a reserved name was recorded: %+v", r)
	}
	for round := 1; round <= 6; round++ {
		tmux("kill-server")
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
			out, err := exec.Command("tmux", "-L", label, "has-session").CombinedOutput()
			if err != nil && strings.Contains(string(out), "no server running") {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("private tmux server did not stop: %s", out)
			}
		}
		// Session IDs swap from one round to the next; only names may count.
		if round%2 == 0 {
			start("main", "logs")
		} else {
			start("logs", "main")
		}
		var etag string
		previous := scopes
		scopes, etag = inventory()
		if etag == "" || etag != s.composer.etag() {
			t.Fatalf("round %d: the inventory names revision %q, the store has %q", round, etag, s.composer.etag())
		}
		for _, name := range []string{"main", "logs"} {
			want := "draft of " + name
			if round > 1 {
				want = fmt.Sprintf("draft of %s, round %d", name, round-1)
			}
			r := record(scopes[name])
			if r == nil || r.RecordID != ids[name] || r.Draft != want || scopes[name] == previous[name] {
				t.Fatalf("round %d: %s has %+v, want %q", round, name, r, want)
			}
			composerPost(t, s, composerOp{OpID: fmt.Sprintf("%s-%d", name, round), Kind: composerOpDraft, RecordID: r.RecordID, Scope: scopes[name], SeenRev: s.composer.state.Rev, BaseRev: r.DraftRev, Text: fmt.Sprintf("draft of %s, round %d", name, round)})
		}
		if record(scopes[survivor]) != nil {
			t.Fatalf("round %d: a draft followed a reserved name", round)
		}
	}
	state, _ := s.composer.current()
	if len(state.Records) != 3 || len(state.History) != 0 {
		t.Fatalf("six restarts left %d records and %d recovered texts", len(state.Records), len(state.History))
	}
	for _, r := range state.Records {
		if r.RecordID == ids[survivor] && r.Draft != "draft of "+survivor {
			t.Fatalf("the survivor's draft is gone: %+v", r)
		}
	}
}

// Overlapping reads and lists cut at the handle limit must not move a draft.
func TestComposerIgnoresOlderAndTruncatedInventories(t *testing.T) {
	s := composerServer(t, nil)
	operator := s.cfg.Ingress.OperatorLogin
	old, replacement := composerAuthority(1, 0), composerAuthority(1, 1)
	oldScope, _ := dashboardScope(old)
	newScope, _ := dashboardScope(replacement)
	complete := func() map[string]bool { return map[string]bool{"local\x00private": true} }
	s.inventoryEffects(1, operator, []aliasSession{{old, "main"}}, complete(), map[string]realmFetch{"local": {1, 2}})
	composerPost(t, s, composerOp{OpID: "o1", Kind: composerOpDraft, Scope: oldScope, Text: "draft"})
	at := func() string { return s.composer.state.Records[0].Scope }

	s.inventoryEffects(2, operator, nil, nil, map[string]realmFetch{"local": {3, 4}})
	if at() != oldScope {
		t.Fatal("moved on a truncated list")
	}
	s.inventoryEffects(4, operator, []aliasSession{{replacement, "main"}}, complete(), map[string]realmFetch{"local": {5, 9}})
	if at() != newScope {
		t.Fatal("did not follow the restart")
	}
	// Read before the restart, finished after it.
	s.inventoryEffects(5, operator, []aliasSession{{old, "main"}}, complete(), map[string]realmFetch{"local": {6, 10}})
	s.inventoryEffects(3, operator, []aliasSession{{old, "main"}}, complete(), map[string]realmFetch{"local": {4, 6}})
	if at() != newScope {
		t.Fatal("an older view moved the draft back")
	}
}

func TestComposerKeepNamesTheDraft(t *testing.T) {
	quick := ephemeralTestAuthority("r", "s", "$9")
	socket, _ := stubCreateBroker(t, func(ctrl proto.Control) proto.Control {
		if ctrl.Type != proto.ControlEphemeralPromote {
			return proto.Control{Type: "error", Code: "unexpected"}
		}
		return proto.Control{Type: proto.ControlEphemeralPromoteOk, ServerLabel: "s", Name: ctrl.Name, SessionID: quick.SessionID, Authority: ctrl.Authority}
	})
	scope, _ := dashboardScope(quick)
	complete := map[string]bool{"r\x00s": true}
	setup := func(t *testing.T) *Server {
		return composerServer(t, func(cfg *config.Front) { cfg.Realms[0].Socket = socket })
	}
	keep := func(t *testing.T, s *Server, name string) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": quick, "name": name})
		if w := ergoRequest(t, s, "POST", "http://localhost/api/ephemeral-shells/promote", "application/json", strings.NewReader(string(body)), nil); w.Code != 200 {
			t.Fatalf("keep=%d %s", w.Code, w.Body.String())
		}
	}
	restarted := quick
	restarted.ServerPID, restarted.SessionID, restarted.SessionCreated = 9999, "$2", quick.SessionCreated+500
	restartedScope, _ := dashboardScope(restarted)

	t.Run("no inventory sees it before the restart", func(t *testing.T) {
		s := setup(t)
		composerPost(t, s, composerOp{OpID: "o1", Kind: composerOpDraft, Scope: scope, Text: "quick draft"})
		if s.composer.state.Records[0].Name != "" {
			t.Fatal("a quick shell has a name to follow")
		}
		keep(t, s, "kept")
		if got := s.composer.state.Records[0].Name; got != "kept" || s.sessionNameForAuthority(quick) != "kept" {
			t.Fatalf("name %q", got)
		}
		// The front door restarts too: only the file remembers.
		again := newServer(s.cfg, ".", s.cfg.Ingress.CanonicalHost)
		again.inventoryEffects(1, "", []aliasSession{{restarted, "kept"}}, complete, nil)
		if r := again.composer.state.Records[0]; r.Scope != restartedScope || r.Draft != "quick draft" {
			t.Fatalf("%+v", r)
		}
	})
	t.Run("a draft written after it is named at once", func(t *testing.T) {
		s := setup(t)
		keep(t, s, "kept")
		composerPost(t, s, composerOp{OpID: "o1", Kind: composerOpDraft, Scope: scope, Text: "later"})
		if got := s.composer.state.Records[0].Name; got != "kept" {
			t.Fatalf("name %q", got)
		}
	})
	t.Run("a list that was read meanwhile has the old name", func(t *testing.T) {
		s := setup(t)
		temporary := proto.EphemeralSessionPrefix + strings.Repeat("a", proto.EphemeralNonceHexLength)
		inventory := func(turn, started, ended uint64, name string) {
			s.inventoryEffects(turn, "", []aliasSession{{quick, name}}, map[string]bool{"r\x00s": true}, map[string]realmFetch{"r": {started, ended}})
		}
		composerPost(t, s, composerOp{OpID: "o1", Kind: composerOpDraft, Scope: scope, Text: "quick draft"})
		started := s.inventoryClock.Add(1)
		keep(t, s, "kept")
		inventory(1, started, s.inventoryClock.Add(1), temporary)
		if got := s.composer.state.Records[0].Name; got != "kept" || s.sessionNameForAuthority(quick) != "kept" {
			t.Fatalf("the older list took the name back: %q %q", got, s.sessionNameForAuthority(quick))
		}
		// The next one counts again.
		inventory(2, s.inventoryClock.Add(1), s.inventoryClock.Add(1), "renamed")
		if got := s.composer.state.Records[0].Name; got != "renamed" {
			t.Fatalf("name %q", got)
		}
	})
	t.Run("into the name of a session that is gone", func(t *testing.T) {
		s := setup(t)
		gone := quick
		gone.SessionID, gone.SessionCreated = "$1", quick.SessionCreated-500
		goneScope, _ := dashboardScope(gone)
		s.inventoryEffects(1, "", []aliasSession{{gone, "main"}}, complete, nil)
		composerPost(t, s,
			composerOp{OpID: "o1", Kind: composerOpDraft, Scope: goneScope, Text: "draft of the old main"},
			composerOp{OpID: "o2", Kind: composerOpDraft, Scope: scope, Text: "quick draft"})
		keep(t, s, "main")
		s.inventoryEffects(2, "", []aliasSession{{quick, "main"}}, complete, nil)
		state := s.composer.state
		if len(state.Records) != 1 || state.Records[0].Scope != scope || state.Records[0].Draft != "quick draft" {
			t.Fatalf("%+v", state.Records)
		}
		if len(state.History) != 1 || state.History[0].Text != "draft of the old main" || state.History[0].State != composerNotSent {
			t.Fatalf("%+v", state.History)
		}
	})
}
