package frontdoor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// largeText is exactly size bytes and distinct for each tag.
func largeText(tag string, size int) string {
	line := tag + " \"quoted\"\tünï\n"
	text := strings.Repeat(line, size/len(line)+1)[:size-1]
	return strings.ToValidUTF8(text, "?") + strings.Repeat(".", size-len(strings.ToValidUTF8(text, "?")))
}

func textSHA(body string) string {
	sum := sha256.Sum256([]byte(body))
	return hex.EncodeToString(sum[:])
}

func textFiles(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(dir, snippetBodiesDirectory))
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func storedVersion(t *testing.T, dir string) int {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "snippets.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Version int }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	return f.Version
}

func readText(t *testing.T, s *snippetStore, id string) string {
	t.Helper()
	size, r, err := s.text(id)
	if err != nil {
		t.Fatalf("text(%s): %v", id, err)
	}
	defer r.Close()
	b, err := io.ReadAll(r)
	if err != nil || len(b) != size {
		t.Fatalf("read %d of %d bytes: %v", len(b), size, err)
	}
	return string(b)
}

func captureLog(t *testing.T, f func()) string {
	t.Helper()
	var output bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&output)
	defer log.SetOutput(previous)
	f()
	return output.String()
}

func TestSnippetLargeTextBoundaries(t *testing.T) {
	dir := shortTestDir(t)
	s := fastSnippetStore(t, dir)
	inline := largeText("inline", snippetInlineMaxBytes)
	small, err := s.create(snippetKindClip, "", inline, false, "")
	if err != nil || small.Body != inline || small.BodySHA256 != "" || len(textFiles(t, dir)) != 0 || storedVersion(t, dir) != snippetStoreVersion {
		t.Fatalf("16 KiB must stay inline: %v files=%v", err, textFiles(t, dir))
	}
	for _, size := range []int{snippetInlineMaxBytes + 1, snippetBodyMaxBytes} {
		body := "\n\t " + largeText("large", size-3)
		r, err := s.create(snippetKindClip, "", body, false, "phone")
		if err != nil || r.Body != "" || r.BodyBytes != size || r.BodySHA256 != textSHA(body) || !strings.HasPrefix(r.BodyPreview, "large \"quoted\"") || len([]rune(r.BodyPreview)) != snippetBodyPreviewRunes {
			t.Fatalf("size %d: %+v %v", size, r, err)
		}
		path := filepath.Join(dir, snippetBodiesDirectory, r.BodySHA256)
		onDisk, err := os.ReadFile(path)
		info, statErr := os.Lstat(path)
		if err != nil || statErr != nil || string(onDisk) != body || info.Mode().Perm() != 0600 {
			t.Fatalf("size %d: stored file: %v %v", size, err, statErr)
		}
		if readText(t, s, r.ID) != body {
			t.Fatalf("size %d: text is not byte-exact", size)
		}
	}
	if _, err := s.create(snippetKindClip, "", strings.Repeat("x", snippetBodyMaxBytes+1), false, ""); !errors.Is(err, errSnippetTooLarge) {
		t.Fatalf("over the item limit: %v", err)
	}
	if _, err := s.create(snippetKindClip, "", largeText("bad", 20<<10)+"\x1b", false, ""); !errors.Is(err, errSnippetValidation) {
		t.Fatalf("control character in large text: %v", err)
	}
	index, err := os.Stat(filepath.Join(dir, "snippets.json"))
	if err != nil || index.Size() > 64<<10 || storedVersion(t, dir) != snippetStoreLargeVersion {
		t.Fatalf("index must stay small: %v %v", index.Size(), err)
	}
	list, _ := json.Marshal(s.list())
	if len(list) > 64<<10 {
		t.Fatalf("list carries large text: %d bytes", len(list))
	}
	reopened, err := newSnippetStore(filepath.Join(dir, "snippets.json"))
	if err != nil || len(reopened.list()) != 3 || len(textFiles(t, dir)) != 2 {
		t.Fatalf("reopen: %v", err)
	}
	if _, _, err := s.text("0123456789abcdef0123456789abcdef"); !errors.Is(err, errSnippetNotFound) {
		t.Fatalf("unknown id: %v", err)
	}
	// Whitespace has no visible preview but is still valid text.
	blank, err := s.create(snippetKindClip, "", strings.Repeat("\n", snippetInlineMaxBytes+1), false, "")
	if err != nil || blank.BodyPreview != "" {
		t.Fatalf("blank=%+v %v", blank, err)
	}
	if _, err := newSnippetStore(filepath.Join(dir, "snippets.json")); err != nil {
		t.Fatalf("blank large text must reload: %v", err)
	}
}

func TestSnippetLargeTextDeduplicatesAndSharesOSCFile(t *testing.T) {
	dir := shortTestDir(t)
	s := fastSnippetStore(t, dir)
	body := largeText("shared", 100<<10)
	first, err := s.create(snippetKindClip, "", body, false, "")
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.create(snippetKindClip, "", body, false, "", 86400)
	if err != nil || again.ID != first.ID || again.Revision != 2 || again.RetentionSeconds != 86400 {
		t.Fatalf("duplicate=%+v %v", again, err)
	}
	osc, err := s.upsertOSC(body, "phone", nil)
	if err != nil || osc.Body != "" || osc.BodySHA256 != textSHA(body) || len(s.list()) != 1 || len(textFiles(t, dir)) != 1 {
		t.Fatalf("osc=%+v %v files=%v", osc, err, textFiles(t, dir))
	}
	if _, _, err := s.text(snippetOSCID); !errors.Is(err, errSnippetNotFound) {
		t.Fatalf("the private publication must not be readable: %v", err)
	}
	// An edit back to small text drops the publication, the file and version 3.
	edited, err := s.update(first.ID, snippetUpdate{Body: strPtr("small")}, 3)
	if err != nil || edited.Body != "small" || edited.BodyBytes != 0 || edited.BodySHA256 != "" || edited.BodyPreview != "" {
		t.Fatalf("edited=%+v %v", edited, err)
	}
	if files := textFiles(t, dir); len(files) != 0 || storedVersion(t, dir) != snippetStoreVersion {
		t.Fatalf("files=%v version=%d", files, storedVersion(t, dir))
	}
	// And an edit may grow an item into a file, or merge into an existing one.
	grown, err := s.update(first.ID, snippetUpdate{Body: &body}, edited.Revision)
	if err != nil || readText(t, s, grown.ID) != body {
		t.Fatalf("grown=%+v %v", grown, err)
	}
	other, err := s.create(snippetKindClip, "", "other", false, "")
	if err != nil {
		t.Fatal(err)
	}
	merged, err := s.update(other.ID, snippetUpdate{Body: &body}, 1)
	if err != nil || merged.ID != first.ID || len(s.list()) != 1 || len(textFiles(t, dir)) != 1 {
		t.Fatalf("merged=%+v %v", merged, err)
	}
}

// Without large items the file is exactly what the previous release wrote and
// strictly decodes.
func TestSnippetLargeTextRollbackFormat(t *testing.T) {
	dir := shortTestDir(t)
	s := fastSnippetStore(t, dir)
	if _, err := s.create(snippetKindClip, "", "small", false, ""); err != nil {
		t.Fatal(err)
	}
	large, err := s.create(snippetKindClip, "", largeText("gone", 40<<10), false, "")
	if err != nil || storedVersion(t, dir) != snippetStoreLargeVersion {
		t.Fatalf("version=%d %v", storedVersion(t, dir), err)
	}
	if _, err := s.delete(large.ID, 1); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "snippets.json"))
	if err != nil {
		t.Fatal(err)
	}
	var previous struct {
		Version int `json:"version"`
		Items   []struct {
			ID               string     `json:"id"`
			Kind             string     `json:"kind"`
			Label            string     `json:"label"`
			Body             string     `json:"body"`
			Pinned           bool       `json:"pinned"`
			Origin           string     `json:"origin"`
			Revision         uint64     `json:"revision"`
			CreatedAt        time.Time  `json:"created_at"`
			UpdatedAt        time.Time  `json:"updated_at"`
			ExpiresAt        *time.Time `json:"expires_at"`
			RetentionSeconds int        `json:"retention_seconds"`
		} `json:"items"`
	}
	if err := decodeStrict(b, &previous); err != nil || previous.Version != 2 || len(previous.Items) != 1 || len(textFiles(t, dir)) != 0 {
		t.Fatalf("previous release cannot read %s: %v", b, err)
	}
}

func TestSnippetLargeTextBudget(t *testing.T) {
	const itemBytes = 64 << 10
	dir := shortTestDir(t)
	s := fastSnippetStore(t, dir)
	if s.maxTextBytes != snippetBodiesMaxTotalBytes {
		t.Fatalf("a new store has budget %d", s.maxTextBytes)
	}
	s.maxTextBytes = 4 * itemBytes
	clock := time.Date(2026, 8, 27, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { clock = clock.Add(time.Second); return clock }
	add := func(tag string, seconds int) (SnippetRecord, error) {
		return s.create(snippetKindClip, "", largeText(tag, itemBytes), false, "", seconds)
	}
	small, err := s.create(snippetKindClip, "", "small and oldest", false, "")
	if err != nil {
		t.Fatal(err)
	}
	kept, err := add("kept", 0)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, tag := range []string{"a", "b", "c"} {
		r, err := add(tag, 1800)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, r.ID)
	}
	// The budget is full. The next item evicts the oldest unprotected large clip,
	// never the permanent one and never a small one that frees nothing.
	if _, err := add("d", 86400); err != nil {
		t.Fatal(err)
	}
	left := map[string]bool{}
	for _, v := range s.list() {
		left[v.ID] = true
	}
	if len(left) != 5 || !left[small.ID] || !left[kept.ID] || left[ids[0]] || !left[ids[1]] || !left[ids[2]] || len(textFiles(t, dir)) != 4 {
		t.Fatalf("left=%v files=%d", left, len(textFiles(t, dir)))
	}
	for _, tag := range []string{"e", "f"} {
		if _, err := add(tag, 86400); err != nil {
			t.Fatal(err)
		}
	}
	before := len(s.list())
	if _, err := add("g", 1800); !errors.Is(err, errSnippetStoreFull) {
		t.Fatalf("only protected items remain: %v", err)
	}
	if _, err := s.update(small.ID, snippetUpdate{Body: strPtr(largeText("grow", 20<<10))}, 1); !errors.Is(err, errSnippetStoreFull) {
		t.Fatalf("growing an item past the budget: %v", err)
	}
	if len(s.list()) != before || len(textFiles(t, dir)) != 4 || s.file.fault != nil {
		t.Fatalf("a refusal changed the store: %d files=%d", len(s.list()), len(textFiles(t, dir)))
	}
	if _, err := s.create(snippetKindClip, "", "small text still fits", false, ""); err != nil {
		t.Fatal(err)
	}
	if again, err := add("kept", 1800); err != nil || again.ID != kept.ID {
		t.Fatalf("renewing an item needs no room: %v", err)
	}
}

// The production budget holds 64 items of the largest size. The files are
// sparse, so the test costs no disk either, and their content does not match
// the index: a store that read them could not get through this in 8 MiB.
func TestSnippetLargeTextFullBudgetStaysOnDisk(t *testing.T) {
	const items = 64
	dir := shortTestDir(t)
	fastSnippetStore(t, dir)
	now := time.Now().UTC().Add(-time.Minute)
	expires := now.Add(snippetClipTTL)
	f := snippetStoreFile{Version: snippetStoreLargeVersion}
	for i := 0; i < items+1; i++ {
		r := SnippetRecord{ID: fmt.Sprintf("%032x", i+1), Kind: snippetKindSnippet, Label: "kept", Revision: 1, CreatedAt: now, UpdatedAt: now,
			BodyBytes: snippetBodyMaxBytes, BodySHA256: fmt.Sprintf("%064x", i+1), BodyPreview: "start"}
		if i == 0 {
			r.Kind, r.Label, r.RetentionSeconds, r.ExpiresAt = snippetKindClip, "", clipboardDefaultRetention, &expires
		}
		f.Items = append(f.Items, r)
		path := filepath.Join(dir, snippetBodiesDirectory, r.BodySHA256)
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Truncate(path, snippetBodyMaxBytes); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "snippets.json")
	save := func() {
		t.Helper()
		index, err := json.Marshal(f)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, index, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save()
	if _, err := newSnippetStore(path); err == nil || len(textFiles(t, dir)) != items+1 {
		t.Fatalf("a store past its budget must be refused untouched: %v files=%d", err, len(textFiles(t, dir)))
	}
	f.Items = f.Items[:items]
	save()

	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	s, err := newSnippetStore(path)
	if err != nil || len(s.list()) != items {
		t.Fatalf("a full store must load: %v", err)
	}
	if err := s.reap(); err != nil || len(textFiles(t, dir)) != items {
		t.Fatalf("sweep: %v files=%d", err, len(textFiles(t, dir)))
	}
	// One more item needs room, and only the clip may make it.
	if _, err := s.create(snippetKindSnippet, "new", largeText("new", 20<<10), false, ""); err != nil || len(textFiles(t, dir)) != items {
		t.Fatalf("evict: %v files=%d", err, len(textFiles(t, dir)))
	}
	runtime.ReadMemStats(&after)
	if used := after.TotalAlloc - before.TotalAlloc; used > 8<<20 {
		t.Fatalf("handling a full store allocated %d bytes", used)
	}
	if _, err := s.create(snippetKindSnippet, "over", largeText("over", snippetBodyMaxBytes), false, ""); !errors.Is(err, errSnippetStoreFull) {
		t.Fatalf("only kept items remain: %v", err)
	}
}

func TestSnippetLargeTextCrashAndDamage(t *testing.T) {
	dir := shortTestDir(t)
	path := filepath.Join(dir, "snippets.json")
	s := fastSnippetStore(t, dir)
	if _, err := s.create(snippetKindClip, "", "small", false, ""); err != nil {
		t.Fatal(err)
	}
	bodies := map[string]SnippetRecord{}
	for _, tag := range []string{"good", "missing", "short", "link"} {
		r, err := s.create(snippetKindClip, "", largeText(tag, 30<<10), false, "")
		if err != nil {
			t.Fatal(err)
		}
		bodies[tag] = r
	}
	file := func(name string) string { return filepath.Join(dir, snippetBodiesDirectory, name) }
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	// A crash between the text file and the index leaves an unnamed file; one
	// during the write leaves a temp file. Neither is served, both are removed.
	orphan := strings.Repeat("ab", 32)
	must(os.WriteFile(file(orphan), []byte("orphan"), 0600))
	must(os.WriteFile(file("."+orphan+".0123456789abcdef.tmp"), []byte("partial"), 0600))
	must(os.WriteFile(file("operator-note"), []byte("foreign"), 0600))
	must(os.Remove(file(bodies["missing"].BodySHA256)))
	must(os.Truncate(file(bodies["short"].BodySHA256), 100))
	must(os.Remove(file(bodies["link"].BodySHA256)))
	must(os.Symlink(file("operator-note"), file(bodies["link"].BodySHA256)))

	if _, _, err := s.text(bodies["link"].ID); !errors.Is(err, errSnippetStoreUnavailable) {
		t.Fatalf("a symlink was followed: %v", err)
	}
	logged := captureLog(t, func() {
		reopened, err := newSnippetStore(path)
		must(err)
		if got := reopened.list(); len(got) != 2 || readText(t, reopened, bodies["good"].ID) != largeText("good", 30<<10) {
			t.Fatalf("list=%+v", got)
		}
	})
	if !strings.Contains(logged, "event=clipboard_text_missing records=3") {
		t.Fatalf("log=%q", logged)
	}
	if got := textFiles(t, dir); len(got) != 2 {
		t.Fatalf("files=%v want the good text and the foreign file", got)
	}

	// Copying the same text again repairs an item whose file vanished.
	reopened := fastSnippetStore(t, dir)
	must(os.Remove(file(bodies["good"].BodySHA256)))
	if _, err := reopened.create(snippetKindClip, "", largeText("good", 30<<10), false, ""); err != nil || readText(t, reopened, bodies["good"].ID) == "" {
		t.Fatalf("repair: %v", err)
	}
}

func TestSnippetLargeTextFailedWrites(t *testing.T) {
	dir := shortTestDir(t)
	s := fastSnippetStore(t, dir)
	if _, err := s.create(snippetKindClip, "", "small", false, ""); err != nil {
		t.Fatal(err)
	}
	boom := func(*os.File, []byte) (int, error) { return 0, errors.New("no space left") }
	for name, file := range map[string]*durableFile{"text": s.bodies.file, "index": s.file} {
		write := file.writeFile
		file.writeFile = boom
		if _, err := s.create(snippetKindClip, "", largeText(name, 30<<10), false, ""); err == nil {
			t.Fatalf("%s write failure was reported as saved", name)
		}
		file.writeFile = write
		if len(s.list()) != 1 || len(textFiles(t, dir)) != 0 || storedVersion(t, dir) != snippetStoreVersion {
			t.Fatalf("%s write failure left state: %v", name, textFiles(t, dir))
		}
	}
	if _, err := s.create(snippetKindClip, "", largeText("later", 30<<10), false, ""); err != nil {
		t.Fatalf("a failed write must not be sticky: %v", err)
	}
}

func TestSnippetLargeTextExpiryRemovesFile(t *testing.T) {
	dir := shortTestDir(t)
	clock := time.Date(2026, 8, 27, 12, 0, 0, 0, time.UTC)
	s, err := newSnippetStoreWithClock(filepath.Join(dir, "snippets.json"), func() time.Time { return clock })
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.create(snippetKindClip, "", largeText("secret", 30<<10), false, "")
	if err != nil {
		t.Fatal(err)
	}
	_, open, err := s.text(r.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer open.Close()
	clock = clock.Add(snippetClipTTL)
	if _, _, err := s.text(r.ID); !errors.Is(err, errSnippetNotFound) {
		t.Fatalf("expired text is readable: %v", err)
	}
	if err := s.reap(); err != nil || len(textFiles(t, dir)) != 0 || storedVersion(t, dir) != snippetStoreVersion {
		t.Fatalf("reap: %v files=%v", err, textFiles(t, dir))
	}
	// A download that already started finishes.
	if b, err := io.ReadAll(open); err != nil || len(b) != 30<<10 {
		t.Fatalf("open read: %d %v", len(b), err)
	}
}

func TestSnippetLargeTextRejectsMalformedIndex(t *testing.T) {
	now := time.Now().UTC()
	valid := SnippetRecord{ID: "0123456789abcdef0123456789abcdef", Kind: snippetKindClip, Revision: 1, CreatedAt: now, UpdatedAt: now, BodyBytes: 20 << 10, BodySHA256: strings.Repeat("a", 64), BodyPreview: "start"}
	for name, change := range map[string]func(*snippetStoreFile){
		"version_2":    func(f *snippetStoreFile) { f.Version = 2 },
		"traversal":    func(f *snippetStoreFile) { f.Items[0].BodySHA256 = "../snippets.json" },
		"both_forms":   func(f *snippetStoreFile) { f.Items[0].Body = "text" },
		"inline_size":  func(f *snippetStoreFile) { f.Items[0].BodyBytes = snippetInlineMaxBytes },
		"over_size":    func(f *snippetStoreFile) { f.Items[0].BodyBytes = snippetBodyMaxBytes + 1 },
		"long_preview": func(f *snippetStoreFile) { f.Items[0].BodyPreview = strings.Repeat("p", snippetBodyPreviewRunes+1) },
		"inline_over": func(f *snippetStoreFile) {
			f.Items[0] = inlineRecord(valid, strings.Repeat("x", snippetInlineMaxBytes+1))
		},
	} {
		dir := shortTestDir(t)
		f := snippetStoreFile{Version: snippetStoreLargeVersion, Items: []SnippetRecord{valid}}
		change(&f)
		b, err := json.Marshal(f)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "snippets.json")
		if err := os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := newSnippetStore(path); err == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
	// A directory that is not owner-only is refused rather than repaired.
	dir := shortTestDir(t)
	if err := os.Mkdir(filepath.Join(dir, snippetBodiesDirectory), 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := newSnippetStore(filepath.Join(dir, "snippets.json")); err == nil {
		t.Fatal("a group-readable text directory was accepted")
	}
}

func inlineRecord(r SnippetRecord, body string) SnippetRecord {
	r.Body, r.BodyBytes, r.BodySHA256, r.BodyPreview = body, 0, "", ""
	return r
}

func (c snippetClient) postText(body string, mutate func(*http.Request)) *httptest.ResponseRecorder {
	return ergoRequest(c.t, c.s, http.MethodPost, "http://localhost/api/snippets/text", "text/plain;charset=UTF-8", strings.NewReader(body), mutate)
}
func (c snippetClient) getText(id string, mutate func(*http.Request)) *httptest.ResponseRecorder {
	return ergoRequest(c.t, c.s, http.MethodGet, "http://localhost/api/snippets/"+id+"/text", "", nil, mutate)
}

func TestSnippetTextAPI(t *testing.T) {
	cfg := ergoFrontConfig(t)
	s := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	if s.snippetErr != nil {
		t.Fatal(s.snippetErr)
	}
	c := snippetClient{t, s}
	body := largeText(snippetSecret, 3<<20)
	created := c.postText(body, func(r *http.Request) {
		r.Header.Set(clipboardOriginHeader, "phone")
		r.Header.Set(clipboardRetentionHeader, "86400")
	})
	record := decodeSnippet(t, created)
	if created.Code != http.StatusCreated || created.Header().Get("Cache-Control") != "no-store" || created.Body.Len() > 4096 || record.Kind != snippetKindClip || record.BodyBytes != len(body) || record.Origin != "phone" || record.RetentionSeconds != 86400 {
		t.Fatalf("create=%d %+v", created.Code, record)
	}
	got := c.getText(record.ID, nil)
	if got.Code != http.StatusOK || got.Body.String() != body {
		t.Fatalf("get=%d %d bytes", got.Code, got.Body.Len())
	}
	for name, want := range map[string]string{"Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename="clipboard.txt"`, "Cache-Control": "no-store", "Content-Length": "3145728"} {
		if got.Header().Get(name) != want {
			t.Fatalf("%s=%q want %q", name, got.Header().Get(name), want)
		}
	}
	if list := c.get(); list.Body.Len() > 4096 || decodeSnippetList(t, list)[0].BodyBytes != len(body) {
		t.Fatalf("list=%d bytes", list.Body.Len())
	}
	// Small text works through the same routes and uses the shared default.
	small := decodeSnippet(t, c.postText("small", nil))
	if small.Body != "small" || small.RetentionSeconds != clipboardDefaultRetention || c.getText(small.ID, nil).Body.String() != "small" {
		t.Fatalf("small=%+v", small)
	}
	// An OSC 52 copy of 1 MiB of newlines doubles in JSON and still fits.
	if w := c.putOSC(`{"body":"`+strings.Repeat("\\n", 1<<20)+`"}`, nil); w.Code != http.StatusOK || decodeSnippet(t, w).BodyBytes != 1<<20 {
		t.Fatalf("1 MiB OSC 52=%d %.80s", w.Code, w.Body.String())
	}
	before := len(decodeSnippetList(t, c.get()))

	assertBoundedRefusal(t, "over 16 MiB", c.postText(strings.Repeat("s", snippetBodyMaxBytes+1), nil), http.StatusRequestEntityTooLarge, "ssss")
	for name, text := range map[string]string{"empty": "", "carriage return": snippetSecret + "\r\n", "escape": "\x1b[31m" + snippetSecret, "invalid UTF-8": snippetSecret + "\xff"} {
		assertBoundedRefusal(t, name, c.postText(text, nil), http.StatusBadRequest, snippetSecret)
	}
	header := func(name, value string) func(*http.Request) {
		return func(r *http.Request) { r.Header.Set(name, value) }
	}
	for name, mutate := range map[string]func(*http.Request){
		"json":            header("Content-Type", "application/json"),
		"html":            header("Content-Type", "text/html"),
		"latin-1":         header("Content-Type", "text/plain; charset=iso-8859-1"),
		"no media type":   func(r *http.Request) { r.Header.Del("Content-Type") },
		"query":           func(r *http.Request) { r.URL.RawQuery = "x=1" },
		"bad retention":   header(clipboardRetentionHeader, "7"),
		"reserved origin": header(clipboardOriginHeader, snippetOSCID),
	} {
		assertBoundedRefusal(t, name, c.postText(snippetSecret, mutate), http.StatusBadRequest, snippetSecret)
	}
	for _, tc := range ergoIdentityRedCases(cfg) {
		assertBoundedRefusal(t, "GET text "+tc.name, c.getText(record.ID, tc.mutate), tc.status, snippetSecret)
		assertBoundedRefusal(t, "POST text "+tc.name, c.postText(snippetSecret, tc.mutate), tc.status, snippetSecret)
	}
	assertBoundedRefusal(t, "POST text without CSRF", c.postText(snippetSecret, func(r *http.Request) { r.Header.Del("X-Persea-CSRF") }), http.StatusForbidden, snippetSecret)
	for _, id := range []string{strings.Repeat("0", 32), "invalid", snippetOSCID} {
		assertBoundedRefusal(t, "GET text "+id, c.getText(id, nil), http.StatusNotFound)
	}
	s.maxUploadConcurrent = 1
	release, _ := s.admitUploadBytes(0)
	assertBoundedRefusal(t, "too many uploads", c.postText(snippetSecret, nil), http.StatusTooManyRequests, snippetSecret)
	release()
	if after := len(decodeSnippetList(t, c.get())); after != before {
		t.Fatalf("refusals changed the store: %d want %d", after, before)
	}
}

func TestAgentClipboardText(t *testing.T) {
	cfg := ergoFrontConfig(t)
	s := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	if s.snippetErr != nil {
		t.Fatal(s.snippetErr)
	}
	call := func(method, path string, body io.Reader) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "http://localhost"+path, body)
		r.Header.Set("Content-Type", "application/json")
		s.agentSocketHandler().ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), agentPeerKey{}, agentPeerIdentity{uid: uint32(os.Getuid())})))
		return w
	}
	body := largeText("agent", 1<<20)
	payload, _ := json.Marshal(map[string]string{"body": body})
	created := call(http.MethodPost, "/api/agent/v1/clipboard", bytes.NewReader(payload))
	if created.Code != http.StatusCreated {
		t.Fatalf("create=%d %.200s", created.Code, created.Body.String())
	}
	id := decodeSnippet(t, created).ID
	if got := call(http.MethodGet, "/api/agent/v1/clipboard/"+id+"/text", nil); got.Code != http.StatusOK || got.Body.String() != body {
		t.Fatalf("text=%d %d bytes", got.Code, got.Body.Len())
	}
	if got := call(http.MethodGet, "/api/agent/v1/clipboard/"+strings.Repeat("0", 32)+"/text", nil); got.Code != http.StatusNotFound || !strings.Contains(got.Body.String(), "clipboard_item_not_found") {
		t.Fatalf("missing=%d %s", got.Code, got.Body.String())
	}
	if got := call(http.MethodPost, "/api/agent/v1/clipboard", strings.NewReader(`{"body":"`+strings.Repeat("s", snippetRequestMaxBytes)+`"}`)); got.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("over the request bound=%d", got.Code)
	}
}

// Large text must survive a link slower than the server's default deadlines.
func TestSnippetTextTransferDeadlines(t *testing.T) {
	cfg := ergoFrontConfig(t)
	s := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	if s.snippetErr != nil {
		t.Fatal(s.snippetErr)
	}
	s.imageTransferTimeout = 5 * time.Second
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{
		Handler: s.handler(),
		ConnContext: func(ctx context.Context, _ net.Conn) context.Context {
			return context.WithValue(ctx, ingressKey{}, ingressIdentity{uid: cfg.Ingress.PeerUID})
		},
		ReadHeaderTimeout: 500 * time.Millisecond,
		ReadTimeout:       120 * time.Millisecond,
		WriteTimeout:      120 * time.Millisecond,
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	client := &http.Client{Timeout: 10 * time.Second}
	request := func(method, path, media string, body []byte) *http.Response {
		t.Helper()
		var reader io.Reader
		if body != nil {
			reader = &slowChunkReader{data: body, chunk: len(body)/4 + 1, delay: 60 * time.Millisecond}
		}
		r, err := http.NewRequest(method, "http://"+ln.Addr().String()+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		r.ContentLength = int64(len(body))
		r.Host = "localhost"
		for name, value := range map[string]string{"X-Forwarded-Host": cfg.Ingress.CanonicalHost, "X-Forwarded-Proto": "http", "Tailscale-User-Login": cfg.Ingress.OperatorLogin, "Origin": externalOrigin(cfg.Ingress), "Sec-Fetch-Site": "same-origin", "Cookie": csrfCookie + "=" + ergoCSRF, "X-Persea-CSRF": ergoCSRF, "Content-Type": media} {
			r.Header.Set(name, value)
		}
		resp, err := client.Do(r)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		t.Cleanup(func() { _ = resp.Body.Close() })
		return resp
	}
	if resp := request(http.MethodPost, "/api/snippets/text", "text/plain", []byte(largeText("upload", 256<<10))); resp.StatusCode != http.StatusCreated {
		t.Fatalf("slow upload=%d", resp.StatusCode)
	}
	// 4 MiB cannot disappear into socket buffers while the reader sleeps.
	body := largeText("slow", 4<<20)
	record, err := s.snippets.create(snippetKindClip, "", body, false, "")
	if err != nil {
		t.Fatal(err)
	}
	download := request(http.MethodGet, "/api/snippets/"+record.ID+"/text", "", nil)
	var got bytes.Buffer
	for buf := make([]byte, 256<<10); ; time.Sleep(15 * time.Millisecond) {
		n, err := download.Body.Read(buf)
		got.Write(buf[:n])
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatalf("slow download after %d bytes: %v", got.Len(), err)
		}
	}
	if got.String() != body {
		t.Fatalf("slow download returned %d bytes", got.Len())
	}
	osc, _ := json.Marshal(map[string]string{"body": largeText("osc", 256<<10)})
	if resp := request(http.MethodPut, "/api/snippets/osc52", "application/json", osc); resp.StatusCode != http.StatusOK {
		t.Fatalf("slow OSC 52=%d", resp.StatusCode)
	}
}
