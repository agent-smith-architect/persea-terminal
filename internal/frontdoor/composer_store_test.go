package frontdoor

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/terminal"
)

type composerFixture struct {
	t     *testing.T
	cfg   config.Front
	clock time.Time
	*composerStore
}

func composerScope(session int) string { return dashboardTestScope(session) }

func noComposerSession(string) (string, bool) { return "", false }

func newComposerFixture(t *testing.T) *composerFixture {
	t.Helper()
	cfg := ergoFrontConfig(t)
	cfg.ComposerRetentionDays = 30
	f := &composerFixture{t: t, cfg: cfg, clock: time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)}
	f.reopen()
	return f
}

// reopen starts the store again, as a restart of the front door does.
func (f *composerFixture) reopen() {
	f.t.Helper()
	store, err := openComposerStore(f.cfg, func() time.Time { return f.clock })
	if err != nil || store == nil {
		f.t.Fatalf("open: %v", err)
	}
	f.composerStore = store
}

func (f *composerFixture) dir() string { return filepath.Dir(f.cfg.PreferencesStorePath) }

func (f *composerFixture) at() int64 { return f.clock.UnixMilli() }

// send applies operations with the store's own generation and revision.
func (f *composerFixture) send(ops ...composerOp) composerResponse {
	f.t.Helper()
	for _, op := range ops {
		if !op.valid() {
			f.t.Fatalf("the test sends an operation that the route refuses: %+v", op)
		}
	}
	response, err := f.apply(composerRequest{StoreGen: f.state.StoreGen, KnownRev: f.state.Rev, Ops: ops}, noComposerSession)
	if err != nil {
		f.t.Fatal(err)
	}
	return response
}

func (f *composerFixture) one(op composerOp) composerResult {
	f.t.Helper()
	return f.send(op).Results[0]
}

// fill applies many operations in as few requests, and so writes, as the route
// takes. Every one of them must have room.
func (f *composerFixture) fill(count int, op func(i int) composerOp) {
	f.t.Helper()
	for from := 0; from < count; from += composerMaxOps {
		ops := []composerOp{}
		for i := from; i < min(count, from+composerMaxOps); i++ {
			ops = append(ops, op(i))
		}
		for _, got := range f.send(ops...).Results {
			if got.Status != composerApplied {
				f.t.Fatalf("filling: %+v", got)
			}
		}
	}
}

func (f *composerFixture) record(session int) composerRecord {
	f.t.Helper()
	for _, r := range f.state.Records {
		if r.Scope == composerScope(session) {
			return r
		}
	}
	f.t.Fatalf("no record for session %d", session)
	return composerRecord{}
}

func (f *composerFixture) draft(session int) string { return f.record(session).Draft }

// listed is the history as "state:text", oldest first.
func (f *composerFixture) listed() []string {
	out := []string{}
	for _, e := range f.state.History {
		out = append(out, e.State+":"+e.Text)
	}
	return out
}

func (f *composerFixture) expectListed(want ...string) {
	f.t.Helper()
	if got := f.listed(); !slices.Equal(got, want) {
		f.t.Fatalf("history %q, want %q", got, want)
	}
}

func (f *composerFixture) onDisk() composerFile {
	f.t.Helper()
	body, err := os.ReadFile(f.cfg.ComposerStatePath())
	if err != nil {
		f.t.Fatal(err)
	}
	var state composerFile
	if err := decodeStrict(body, &state); err != nil {
		f.t.Fatal(err)
	}
	return state
}

func draftOp(id string, session int, seen, base uint64, text string) composerOp {
	return composerOp{OpID: id, Kind: composerOpDraft, Scope: composerScope(session), SeenRev: seen, BaseRev: base, Text: text}
}

func (f *composerFixture) insertOp(id string, session int, seen, base uint64, history, text, state string) composerOp {
	return composerOp{OpID: id, Kind: composerOpInsert, Scope: composerScope(session), SeenRev: seen, BaseRev: base, HistoryID: history, Text: text, State: state, At: f.at()}
}

func deleteOp(id string, ids ...string) composerOp {
	return composerOp{OpID: id, Kind: composerOpDelete, HistoryIDs: ids}
}

func TestComposerStoreIsOptIn(t *testing.T) {
	cfg := ergoFrontConfig(t)
	store, err := openComposerStore(cfg, time.Now)
	if store != nil || err != nil {
		t.Fatalf("absent setting opened a store: %v %v", store, err)
	}
	if _, err := os.Lstat(cfg.ComposerStatePath()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("absent setting left a file: %v", err)
	}
	cfg.PreferencesStorePath = ""
	if store, err := openComposerStore(cfg, time.Now); store != nil || err != nil {
		t.Fatalf("no preferences path: %v %v", store, err)
	}
}

func TestComposerStorePersistsAsAnOwnerOnlyFile(t *testing.T) {
	f := newComposerFixture(t)
	generation := f.state.StoreGen
	f.send(draftOp("o1", 1, 0, 0, `say "hi" <now> & then`))
	info, err := os.Lstat(f.cfg.ComposerStatePath())
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("mode %v %v", info, err)
	}
	body, _ := os.ReadFile(f.cfg.ComposerStatePath())
	if !strings.Contains(string(body), `<now> & then`) || strings.Contains(string(body), f.cfg.Ingress.OperatorLogin) {
		t.Fatalf("unexpected encoding: %s", body)
	}
	f.reopen()
	if f.state.StoreGen != generation || f.state.Rev != 1 || f.draft(1) != `say "hi" <now> & then` {
		t.Fatalf("restart lost state: %+v", f.state)
	}
}

func TestComposerFileOfAnotherOperatorIsNeverServedButExpires(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o1", 1, 0, 0, "first operator"))
	f.cfg.Ingress.OperatorLogin = "someone-else@example.com"
	f.reopen()
	if f.usable() || f.etag() != "" {
		t.Fatal("another operator's file is served")
	}
	if _, err := f.current(); !errors.Is(err, errComposerUnavailable) {
		t.Fatalf("read: %v", err)
	}
	if _, err := f.apply(composerRequest{StoreGen: f.state.StoreGen, Ops: []composerOp{draftOp("o2", 1, 1, 1, "x")}}, noComposerSession); !errors.Is(err, errComposerUnavailable) {
		t.Fatalf("write: %v", err)
	}
	f.clock = f.clock.Add(31 * 24 * time.Hour)
	if err := f.reap(); err != nil {
		t.Fatal(err)
	}
	if body, _ := os.ReadFile(f.cfg.ComposerStatePath()); strings.Contains(string(body), "first operator") {
		t.Fatal("another operator's text did not expire")
	}
}

func TestComposerStoreRefusesABrokenFile(t *testing.T) {
	for name, body := range map[string]string{
		"not json":       `nope`,
		"empty object":   `{}`,
		"unknown field":  `{"version":1,"extra":1}`,
		"future version": `{"version":2,"owner":"` + strings.Repeat("a", 64) + `","store_gen":"g1","rev":0,"floor_rev":0,"records":[],"history":[],"deleted":[],"applied":[]}`,
	} {
		cfg := ergoFrontConfig(t)
		cfg.ComposerRetentionDays = 30
		if err := os.WriteFile(cfg.ComposerStatePath(), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if store, err := openComposerStore(cfg, time.Now); err == nil || store != nil {
			t.Fatalf("%s: accepted", name)
		}
		if kept, _ := os.ReadFile(cfg.ComposerStatePath()); string(kept) != body {
			t.Fatalf("%s: the file was changed", name)
		}
	}
}

// Turning the setting off removes the text; turning it on again starts a new
// generation, so a page that still holds the old one cannot fill the new file.
func TestComposerDisableRemovesAndReenableStartsANewGeneration(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o1", 1, 0, 0, "private"))
	stale := f.state
	leftover := filepath.Join(f.dir(), ".composer-state.json.0123456789abcdef.tmp")
	if err := os.WriteFile(leftover, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	bystander := filepath.Join(f.dir(), ".composer-state.json.bak.tmp")
	if err := os.WriteFile(bystander, []byte("not ours"), 0600); err != nil {
		t.Fatal(err)
	}
	f.cfg.ComposerRetentionDays = 0
	if store, err := openComposerStore(f.cfg, time.Now); store != nil || err != nil {
		t.Fatalf("off: %v %v", store, err)
	}
	for _, path := range []string{f.cfg.ComposerStatePath(), leftover} {
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s is still there: %v", path, err)
		}
	}
	if _, err := os.Lstat(bystander); err != nil {
		t.Fatalf("a file that is not a leftover was removed: %v", err)
	}
	f.cfg.ComposerRetentionDays = 30
	f.reopen()
	if f.state.StoreGen == stale.StoreGen {
		t.Fatal("the generation did not change")
	}
	_, err := f.apply(composerRequest{StoreGen: stale.StoreGen, KnownRev: stale.Rev, Ops: []composerOp{draftOp("o2", 1, 1, 1, "private")}}, noComposerSession)
	if !errors.Is(err, errComposerGeneration) || len(f.state.Records) != 0 || f.state.Rev != 0 {
		t.Fatalf("a stale page filled the new store: %v %+v", err, f.state)
	}
}

func TestComposerDisableLeavesWhatItCannotVouchFor(t *testing.T) {
	cfg := ergoFrontConfig(t)
	target := filepath.Join(filepath.Dir(cfg.PreferencesStorePath), "elsewhere")
	if err := os.WriteFile(target, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	path := cfg.ComposerStatePath()
	open := func() {
		t.Helper()
		if store, err := openComposerStore(cfg, time.Now); store != nil || err != nil {
			t.Fatalf("off: %v %v", store, err)
		}
	}
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	open()
	if _, err := os.Lstat(path); err != nil {
		t.Fatalf("a symlink was unlinked: %v", err)
	}
	_ = os.Remove(path)
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	open()
	if _, err := os.Lstat(path); err != nil {
		t.Fatalf("a directory was removed: %v", err)
	}
	_ = os.Remove(path)
	if err := os.WriteFile(path, []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}
	open()
	if _, err := os.Lstat(path); err != nil {
		t.Fatalf("a file with another mode was removed: %v", err)
	}
	if body, _ := os.ReadFile(target); string(body) != "keep" {
		t.Fatal("the symlink's target changed")
	}
}

func TestComposerWriteFaults(t *testing.T) {
	boom := errors.New("boom")
	for name, tc := range map[string]struct {
		break_ func(*durableFile)
		latch  bool
	}{
		"write": {func(d *durableFile) { d.writeFile = func(*os.File, []byte) (int, error) { return 0, boom } }, false},
		"short write": {func(d *durableFile) {
			d.writeFile = func(f *os.File, b []byte) (int, error) { return f.Write(b[:len(b)/2]) }
		}, false},
		"file sync":      {func(d *durableFile) { d.fileSync = func(*os.File) error { return boom } }, false},
		"close":          {func(d *durableFile) { d.closeFile = func(*os.File) error { return boom } }, false},
		"directory sync": {func(d *durableFile) { d.dirSync = func(*os.File) error { return boom } }, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newComposerFixture(t)
			f.send(draftOp("o1", 1, 0, 0, "kept"))
			working := *f.file
			tc.break_(f.file)
			request := composerRequest{StoreGen: f.state.StoreGen, KnownRev: 1, Ops: []composerOp{draftOp("o2", 1, 1, 1, "lost?")}}
			if _, err := f.apply(request, noComposerSession); !errors.Is(err, errComposerUnavailable) {
				t.Fatalf("a failed write was acknowledged: %v", err)
			}
			if leftovers, _ := filepath.Glob(filepath.Join(f.dir(), ".composer-state.json.*")); len(leftovers) != 0 {
				t.Fatalf("leftovers: %v", leftovers)
			}
			f.file.writeFile, f.file.fileSync, f.file.closeFile, f.file.dirSync = working.writeFile, working.fileSync, working.closeFile, working.dirSync
			if tc.latch {
				// Published, but not proven durable: no answer until a restart.
				if f.usable() || f.etag() != "" {
					t.Fatal("a store with a fault still answers")
				}
				if _, err := f.current(); !errors.Is(err, errComposerUnavailable) {
					t.Fatalf("read after a fault: %v", err)
				}
				f.reopen()
				if f.draft(1) != "lost?" {
					t.Fatalf("draft after the restart: %q", f.draft(1))
				}
				// The page repeats what was never acknowledged.
				if got := f.one(request.Ops[0]); got.Status != composerApplied || got.DraftRev != 2 || f.state.Rev != 2 {
					t.Fatalf("repeat: %+v rev %d", got, f.state.Rev)
				}
				return
			}
			if f.draft(1) != "kept" || f.onDisk().Rev != 1 {
				t.Fatalf("a failed write changed something: %q", f.draft(1))
			}
			if got := f.one(request.Ops[0]); got.Status != composerApplied || f.draft(1) != "lost?" {
				t.Fatalf("the store did not recover: %+v", got)
			}
		})
	}
}

// The parent kills this process in the middle of its writes.
func TestComposerWriterProcess(t *testing.T) {
	path := os.Getenv("PERSEA_TEST_COMPOSER_WRITER")
	if path == "" {
		t.Skip("runs as a child of TestComposerSurvivesSIGKILLWhileWriting")
	}
	cfg := config.Front{PreferencesStorePath: path, ComposerRetentionDays: 30, Ingress: config.Ingress{OperatorLogin: "operator@example.com"}}
	store, err := openComposerStore(cfg, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	filler := strings.Repeat("x", 100<<10)
	for i := 1; ; i++ {
		op := draftOp(fmt.Sprintf("w%d", i), 1, store.state.Rev, 0, fmt.Sprintf("%d %s", i, filler))
		if len(store.state.Records) > 0 {
			op.BaseRev = store.state.Records[0].DraftRev
		}
		if _, err := store.apply(composerRequest{StoreGen: store.state.StoreGen, Ops: []composerOp{op}}, noComposerSession); err != nil {
			t.Fatal(err)
		}
		fmt.Printf("acknowledged %d\n", i)
	}
}

func TestComposerSurvivesSIGKILLWhileWriting(t *testing.T) {
	f := newComposerFixture(t)
	f.clock = time.Now()
	for round := 0; round < 4; round++ {
		child := exec.Command(os.Args[0], "-test.run=^TestComposerWriterProcess$", "-test.v")
		child.Env = append(os.Environ(), "PERSEA_TEST_COMPOSER_WRITER="+f.cfg.PreferencesStorePath)
		var out strings.Builder
		child.Stdout = &out
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(20 * time.Second); f.onDisk().Rev < uint64(round+1)*20; time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				_ = child.Process.Kill()
				t.Fatalf("the writer made no progress: %s", out.String())
			}
		}
		if err := child.Process.Signal(syscall.SIGKILL); err != nil {
			t.Fatal(err)
		}
		_ = child.Wait()
		// What a kill inside a write leaves, for the rounds that miss it.
		partial := filepath.Join(f.dir(), fmt.Sprintf(".composer-state.json.%016x.tmp", round))
		if err := os.WriteFile(partial, []byte(`{"version":1,"draft":"half`), 0600); err != nil {
			t.Fatal(err)
		}
		f.reopen()
		if leftovers, _ := filepath.Glob(filepath.Join(f.dir(), ".composer-state.json.*")); len(leftovers) != 0 {
			t.Fatalf("leftovers after a restart: %v", leftovers)
		}
		lines := strings.Split(out.String(), "\n")
		last := 0
		for _, line := range lines {
			_, _ = fmt.Sscanf(line, "acknowledged %d", &last)
		}
		stored := 0
		_, _ = fmt.Sscanf(f.draft(1), "%d ", &stored)
		if last == 0 || stored < last {
			t.Fatalf("round %d: write %d was acknowledged, %d is stored", round, last, stored)
		}
	}
}

func TestComposerExpiresWithoutRequests(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o1", 1, 0, 0, "old draft"), f.insertOp("o2", 2, 0, 0, "h1", "old prompt", composerUncertain))
	f.clock = f.clock.Add(20 * 24 * time.Hour)
	f.send(f.insertOp("o3", 1, 1, 0, "h2", "newer prompt", composerNotSent))
	f.clock = f.clock.Add(11 * 24 * time.Hour)

	server := &Server{composer: f.composerStore}
	ctx, cancel := context.WithCancel(context.Background())
	ticks := make(chan time.Time)
	done := make(chan struct{})
	go func() { defer close(done); server.maintainClipboard(ctx, ticks) }()
	ticks <- f.clock
	ticks <- f.clock // the first sweep has finished
	cancel()
	<-done

	stored := f.onDisk()
	body, _ := json.Marshal(stored)
	if strings.Contains(string(body), "old") {
		t.Fatalf("expired text is on disk: %s", body)
	}
	f.expectListed("not_sent:newer prompt")
	// Session 1 still has a prompt, so its record stays without the draft.
	if r := f.record(1); r.Draft != "" || r.DraftRev != stored.Rev || len(stored.Records) != 1 {
		t.Fatalf("records after expiry: %+v", stored.Records)
	}
	before, _ := os.Stat(f.cfg.ComposerStatePath())
	if err := f.reap(); err != nil {
		t.Fatal(err)
	}
	if after, _ := os.Stat(f.cfg.ComposerStatePath()); !os.SameFile(before, after) || f.state.Rev != stored.Rev {
		t.Fatal("a sweep without changes wrote the file")
	}
	f.clock = f.clock.Add(31 * 24 * time.Hour)
	f.reopen()
	if len(f.state.Records) != 0 || len(f.state.History) != 0 || f.state.FloorRev == 0 {
		t.Fatalf("a restart did not expire: %+v", f.state)
	}
}

func TestComposerNeverReturnsExpiredText(t *testing.T) {
	f := newComposerFixture(t)
	f.send(draftOp("o1", 1, 0, 0, "expired"))
	f.clock = f.clock.Add(30*24*time.Hour + time.Millisecond)
	state, err := f.current()
	if err != nil || len(state.Records) != 0 {
		t.Fatalf("a read returned expired text: %+v %v", state, err)
	}
	f = newComposerFixture(t)
	f.send(draftOp("o1", 1, 0, 0, "expired"))
	f.clock = f.clock.Add(30*24*time.Hour + time.Millisecond)
	f.file.fileSync = func(*os.File) error { return errors.New("disk") }
	if _, err := f.current(); !errors.Is(err, errComposerUnavailable) {
		t.Fatalf("a store that cannot expire still answers: %v", err)
	}
}

// Quotes, line breaks and <>& take the most room as JSON.
func escapeHeavy(encoded int) string {
	const unit = "\"<\n>&" // 7 bytes as JSON
	return strings.Repeat(unit, encoded/7)
}

func TestComposerFileStaysWithinItsLimit(t *testing.T) {
	t.Parallel()
	f := newComposerFixture(t)
	const room = 16 // texts of this size that the file holds
	text := escapeHeavy(500 << 10)
	if n := composerTextLen(text); n > 500<<10 || n < 499<<10 {
		t.Fatalf("unexpected encoded size %d", n)
	}
	check := func() {
		t.Helper()
		info, err := os.Stat(f.cfg.ComposerStatePath())
		if err != nil || info.Size() > composerFileMaxBytes {
			t.Fatalf("file: %v %v", info, err)
		}
		if size := f.state.size(); size < int(info.Size()) || size > int(info.Size())+4 {
			t.Fatalf("counted %d bytes, the file has %d", size, info.Size())
		}
	}
	start := f.at()
	f.clock = f.clock.Add(time.Minute)
	f.fill(room, func(i int) composerOp {
		op := f.insertOp(fmt.Sprintf("s%d", i), 1, f.state.Rev, 0, fmt.Sprintf("sent%d", i), text, composerSent)
		op.At = start + int64(i)
		return op
	})
	check()
	if len(f.state.History) != room {
		t.Fatalf("%d prompts", len(f.state.History))
	}
	// Text that exists nowhere else takes the place of sent prompts, oldest first.
	response := f.send(draftOp("d1", 2, f.state.Rev, 0, text), f.insertOp("u1", 3, f.state.Rev, 0, "unknown", text, composerUncertain), f.insertOp("n1", 3, f.state.Rev, 0, "unsent", text, composerNotSent))
	check()
	if !response.Refresh {
		t.Fatal("an eviction did not ask the page to read again")
	}
	if f.entry("sent0") >= 0 || f.entry("sent2") >= 0 || f.entry("sent3") < 0 || len(f.state.History) != room-1 {
		t.Fatalf("other prompts than the three oldest went: %d are left", len(f.state.History))
	}
	f.fill(room-3, func(i int) composerOp { return draftOp(fmt.Sprintf("e%d", i), 10+i, f.state.Rev, 0, text) })
	check()
	rev := f.state.Rev
	before, _ := os.Stat(f.cfg.ComposerStatePath())
	if got := f.one(draftOp("d6", 6, f.state.Rev, 0, text)); got.Status != composerFull {
		t.Fatalf("a text without room: %+v", got)
	}
	if after, _ := os.Stat(f.cfg.ComposerStatePath()); !os.SameFile(before, after) || f.state.Rev != rev || f.draft(2) != text || f.draft(10) != text || f.draft(10+room-4) != text {
		t.Fatal("a refused operation changed something")
	}
	kept := f.listed()
	if len(kept) != 2 || !strings.HasPrefix(kept[0], "uncertain:") || !strings.HasPrefix(kept[1], "not_sent:") {
		t.Fatalf("recovery text was evicted: %d entries", len(kept))
	}
	// One that does not fit leaves the rest of its request alone.
	response = f.send(draftOp("d7", 6, f.state.Rev, 0, text), draftOp("d8", 6, f.state.Rev, 0, "short"))
	if response.Results[0].Status != composerFull || response.Results[1].Status != composerApplied || f.draft(6) != "short" {
		t.Fatalf("rollback of one operation: %+v", response.Results)
	}
	// A deletion always has room.
	if got := f.one(deleteOp("x1", "unknown", "unsent")); got.Status != composerApplied || len(f.state.History) != 0 {
		t.Fatalf("delete in a full store: %+v", got)
	}
	check()
	f.reopen()
	check()
}

// The longest Insert that the terminal takes, of characters that JSON doubles.
func TestComposerTakesEveryInsert(t *testing.T) {
	t.Parallel()
	f := newComposerFixture(t)
	for i, unit := range []string{"\"", "\\", "\n", "\t", "a", "\u2028"} {
		text := strings.Repeat(unit, terminal.MaxInputBytes/len(unit)-1) + "x"
		if got := f.one(f.insertOp(fmt.Sprintf("o%d", i), 1, f.state.Rev, 0, fmt.Sprintf("h%d", i), text, composerSent)); got.Status != composerApplied {
			t.Fatalf("%q: %+v", unit, got)
		}
	}
	quotes := strings.Repeat(`"`, composerTextMaxBytes/2)
	for text, want := range map[string]string{quotes: composerApplied, quotes + "a": composerTooLarge} {
		if got := f.one(draftOp("d"+want, 2, f.state.Rev, 0, text)); got.Status != want {
			t.Fatalf("%d bytes as JSON: %+v", composerTextLen(text), got)
		}
	}
}

func TestComposerSizeIsThatOfTheFile(t *testing.T) {
	f := newComposerFixture(t)
	check := func(state composerFile) {
		t.Helper()
		if got, want := state.size(), composerEncodedLen(state); got < want || got > want+4 {
			t.Fatalf("counted %d bytes, encoded %d", got, want)
		}
	}
	check(f.state)
	for i, text := range []string{"plain", `"<\>&"` + "\n\t\x01", "漢字 \u2028 🙂", "bad \xff byte", escapeHeavy(9 << 10)} {
		f.clock = f.clock.Add(time.Hour)
		f.send(draftOp(fmt.Sprintf("d%d", i), i, f.state.Rev, 0, text), f.insertOp(fmt.Sprintf("i%d", i), 20+i, f.state.Rev, 0, fmt.Sprintf("h%d", i), text, composerNotSent), deleteOp(fmt.Sprintf("x%d", i), fmt.Sprintf("gone%d", i)))
		check(f.state)
	}
	// A measure is never that of an earlier text, and clearing or expiring drops it.
	f.state.Records[0].Draft = "x" + f.state.Records[1].Draft
	check(f.state)
	f.state.Records[0].Draft = ""
	check(f.state)
	if f.state.Records[0].measured != (composerMeasured{}) {
		t.Fatalf("empty draft kept cached text: %+v", f.state.Records[0].measured)
	}
	f.send(draftOp("exp-d", 99, f.state.Rev, 0, "expiring draft"))
	f.clock = f.clock.Add(20 * 24 * time.Hour)
	f.send(f.insertOp("exp-h", 99, f.state.Rev, 0, "h-exp", "newer prompt", composerSent))
	f.clock = f.clock.Add(15 * 24 * time.Hour)
	if err := f.reap(); err != nil {
		t.Fatal(err)
	}
	if rec := f.record(99); rec.RecordID == "" || rec.Draft != "" || rec.measured != (composerMeasured{}) {
		t.Fatalf("expired draft kept cached text: %+v", rec)
	}
}

// A file that is full stays full, so every operation has to make room. None of
// them may encode the whole file for that, let alone once for each prompt.
func TestComposerMakesRoomWithoutEncodingTheFile(t *testing.T) {
	f := newComposerFixture(t)
	next := f.next()
	text := escapeHeavy(composerFileMaxBytes / composerMaxHistory)
	for i := 0; i < composerMaxHistory; i++ {
		next.addEntry(fmt.Sprintf("h%d", i), "", text, composerSent, f.at()+int64(composerMaxHistory-i))
	}
	for i := 0; i < composerMaxApplied; i++ {
		next.Applied = append(next.Applied, composerMark{fmt.Sprintf("a%d", i), next.Rev})
	}
	if next.size() <= composerFileMaxBytes {
		t.Fatal("the test needs more than fits")
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	fits, evicted := next.fit("h999", "", false)
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; !fits || !evicted || used > composerFileMaxBytes/2 {
		t.Fatalf("fits=%v evicted=%v, %d bytes allocated", fits, evicted, used)
	}
	if size := next.size(); size > composerFileMaxBytes || size < composerFileMaxBytes-2*len(text) {
		t.Fatalf("%d bytes are left", size)
	}
	// The one of this operation stays, although it is the oldest.
	if next.entry("h999") < 0 || next.entry("h998") >= 0 || next.entry("h0") < 0 {
		t.Fatal("other prompts than the oldest went")
	}
}

func TestComposerMaximumMetadataFits(t *testing.T) {
	t.Parallel()
	f := newComposerFixture(t)
	longID := func(kind string, i int) string {
		return (kind + fmt.Sprintf("%04d", i) + strings.Repeat("z", 64))[:64]
	}
	scope := func(i int) string {
		a, _ := dashboardScopeAuthority(composerScope(i))
		a.SelectorValue = "/" + strings.Repeat("\"", 600)
		long, ok := dashboardScope(a)
		if !ok {
			t.Fatal("scope")
		}
		return long
	}
	next := f.next()
	for i := 0; i < composerMaxRecords; i++ {
		next.Records = append(next.Records, composerRecord{RecordID: longID("r", i), Scope: scope(i), Name: strings.Repeat("&", 1024), Draft: "draft", DraftRev: next.Rev, DraftOp: longID("d", i), TouchedAt: f.at()})
	}
	for i := 0; i < composerMaxApplied; i++ {
		next.Applied = append(next.Applied, composerMark{ID: longID("a", i), Rev: next.Rev})
	}
	if err := f.commit(next); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		ids := make([]string, composerMaxHistory)
		for j := range ids {
			ids[j] = longID("x", i*composerMaxHistory+j)
		}
		if got := f.one(deleteOp(longID("o", i), ids...)); got.Status != composerApplied || !f.state.deleted(ids[len(ids)-1]) {
			t.Fatalf("deletion %d: %+v", i, got)
		}
	}
	info, err := os.Stat(f.cfg.ComposerStatePath())
	if err != nil || info.Size() > composerFileMaxBytes {
		t.Fatalf("size %v %v", info.Size(), err)
	}
	if len(f.state.Records) != composerMaxRecords || f.state.FloorRev == 0 {
		t.Fatalf("%d records, floor %d", len(f.state.Records), f.state.FloorRev)
	}
	f.reopen()
}

func TestComposerCountLimits(t *testing.T) {
	t.Parallel()
	f := newComposerFixture(t)
	start := f.at()
	f.clock = f.clock.Add(time.Hour)
	f.fill(composerMaxHistory+5, func(i int) composerOp {
		state := composerSent
		if i < 3 {
			state = composerNotSent
		}
		op := f.insertOp(fmt.Sprintf("o%d", i), 1, f.state.Rev, 0, fmt.Sprintf("h%d", i), fmt.Sprintf("text %d", i), state)
		op.At = start + int64(i)
		return op
	})
	if len(f.state.History) != composerMaxHistory || f.entry("h0") < 0 || f.entry("h2") < 0 || f.entry("h3") >= 0 || f.entry("h7") >= 0 || f.entry("h8") < 0 {
		t.Fatalf("history after the limit: %d entries", len(f.state.History))
	}
	if len(f.state.Applied) != composerMaxHistory+5 {
		t.Fatalf("applied: %d", len(f.state.Applied))
	}
	// One Clear can name them all.
	ids := []string{}
	for _, e := range f.state.History {
		ids = append(ids, e.HistoryID)
	}
	if deleteOp("too-many", append(ids, "one-more")...).valid() {
		t.Fatal("a deletion of more than the list holds is valid")
	}
	if response := f.send(deleteOp("clear", ids...)); response.Results[0].Status != composerApplied || response.Refresh || len(f.state.History) != 0 || len(f.state.Deleted) != composerMaxHistory {
		t.Fatalf("clearing everything: %+v, %d left, %d marks", response, len(f.state.History), len(f.state.Deleted))
	}

	f = newComposerFixture(t)
	f.send(draftOp("clear-me", 1, 0, 0, "x"))
	f.clock = f.clock.Add(time.Second)
	f.send(draftOp("cleared", 1, 1, 1, ""))
	cleared := f.record(1)
	f.fill(composerMaxRecords-1, func(i int) composerOp {
		return draftOp(fmt.Sprintf("r%d", i), 2+i, f.state.Rev, 0, "draft")
	})
	if got := f.one(draftOp("one-more", 500, f.state.Rev, 0, "draft")); got.Status != composerApplied || len(f.state.Records) != composerMaxRecords || f.state.FloorRev != cleared.DraftRev {
		t.Fatalf("the empty record did not make room: %+v floor %d", got, f.state.FloorRev)
	}
	if got := f.one(draftOp("too-many", 501, f.state.Rev, 0, "draft")); got.Status != composerFull {
		t.Fatalf("records with drafts were evicted: %+v", got)
	}
}

// go test -run '^$' -bench ComposerState ./internal/frontdoor
func BenchmarkComposerState(b *testing.B) {
	source := []byte{}
	names, _ := filepath.Glob("*.go") // a few MiB of varied text
	for _, name := range names {
		body, err := os.ReadFile(name)
		if err != nil {
			b.Fatal(err)
		}
		source = append(source, body...)
	}
	for _, mib := range []int{1, 8} {
		dir := b.TempDir()
		if err := os.Chmod(dir, 0700); err != nil {
			b.Fatal(err)
		}
		cfg := config.Front{PreferencesStorePath: filepath.Join(dir, "preferences.json"), ComposerRetentionDays: 30, Ingress: config.Ingress{OperatorLogin: "operator@example.com"}}
		s, err := openComposerStore(cfg, time.Now)
		if err != nil {
			b.Fatal(err)
		}
		next := s.next()
		at := time.Now().UnixMilli()
		for i, length := 0, (mib<<20)/(composerMaxHistory+50); i < composerMaxHistory && next.size() < mib<<20-2*length; i++ {
			from := i * length % (len(source) - length)
			next.addEntry(fmt.Sprintf("h%d", i), "", string(source[from:from+length]), composerSent, at+int64(i))
		}
		body, err := encodeComposerJSON(next)
		if err != nil || s.commit(next) != nil {
			b.Fatal("commit")
		}
		run := func(name string, step func(i int), report ...func(b *testing.B)) {
			b.Run(fmt.Sprintf("%dMiB/%s", mib, name), func(b *testing.B) {
				b.SetBytes(int64(len(body)))
				for i := 0; i < b.N; i++ {
					step(i)
				}
				for _, metric := range report {
					metric(b)
				}
			})
		}
		run("marshal", func(int) { _, _ = encodeComposerJSON(next) })
		var compressed bytes.Buffer
		run("gzip", func(int) {
			compressed.Reset()
			w, _ := gzip.NewWriterLevel(&compressed, gzip.BestSpeed)
			_, _ = w.Write(body)
			_ = w.Close()
		}, func(b *testing.B) { b.ReportMetric(float64(compressed.Len()), "compressed-B") })
		run("write", func(int) {
			if err := s.file.write(body); err != nil {
				b.Fatal(err)
			}
		})
		run("load", func(int) {
			if err := s.load(s.state.Owner); err != nil {
				b.Fatal(err)
			}
		})
		run("insert", func(i int) {
			op := composerOp{OpID: fmt.Sprintf("o%d-%d", b.N, i), Kind: composerOpInsert, Scope: composerScope(1), SeenRev: s.state.Rev, HistoryID: fmt.Sprintf("n%d", s.state.Rev), Text: string(source[i%1000 : i%1000+2000]), State: composerSent, At: time.Now().UnixMilli()}
			if _, err := s.apply(composerRequest{StoreGen: s.state.StoreGen, KnownRev: s.state.Rev, Ops: []composerOp{op}}, noComposerSession); err != nil {
				b.Fatal(err)
			}
		})
	}
}

func (s *composerStore) entry(id string) int { return s.state.entry(id) }
