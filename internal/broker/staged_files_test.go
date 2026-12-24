package broker

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func stagedFixture(t *testing.T) (*Server, *imageStager, string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	stager, err := newImageStager(dir)
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "repo.txt"), []byte("repo"), 0600); err != nil {
		t.Fatal(err)
	}
	fb := newFileBrowser(&config.FileBrowser{Enabled: true, Roots: []config.FileBrowserRoot{{Label: "repo", Path: root}}, MaxPreviewBytes: 4096})
	fb.staging = stager
	t.Cleanup(func() { _ = fb.Close() })
	return &Server{files: fb, images: stager}, stager, root
}

func fileCall(t *testing.T, call func(*lockedWriter, proto.Control), ctrl proto.Control) (proto.Control, []byte) {
	t.Helper()
	var buf bytes.Buffer
	call(&lockedWriter{w: &buf}, ctrl)
	ctrls, data := readBrokerFrames(t, &buf)
	if len(ctrls) == 0 {
		t.Fatal("no reply")
	}
	return ctrls[0], data
}

func stagedPut(t *testing.T, s *Server, path, sha string, body []byte) proto.Control {
	t.Helper()
	client, server := net.Pipe()
	// The handler answers before it frees its upload slot, and there are only two.
	handled := make(chan struct{})
	defer func() { _ = client.Close(); <-handled }()
	go func() {
		defer close(handled)
		defer server.Close()
		s.stagedTextPut(server, &lockedWriter{w: server}, proto.Control{Type: proto.ControlStagedTextPut, FilePath: path, ExpectedSHA: sha, Bytes: len(body)})
	}()
	_ = client.SetDeadline(time.Now().Add(5 * time.Second))
	if err := proto.WriteFrame(client, proto.FrameFile, body); err != nil {
		t.Fatal(err)
	}
	return readImageControl(t, client)
}

func shaHex(body string) string {
	sum := sha256.Sum256([]byte(body))
	return hex.EncodeToString(sum[:])
}

func mustStage(t *testing.T, s *imageStager, ext, body string) string {
	t.Helper()
	got := s.stageFile(ext, []byte(body))
	if got.Type != proto.ControlFileStaged {
		t.Fatalf("stage: %+v", got)
	}
	return got.Path
}

func TestStagedAttachmentIsReadableByExactPathOnly(t *testing.T) {
	t.Parallel()
	s, stager, root := stagedFixture(t)
	path := mustStage(t, stager, ".txt", "one\ntwo\n")
	name := filepath.Base(path)

	stat, _ := fileCall(t, s.fileStat, proto.Control{FilePath: path})
	if stat.Type != proto.ControlFileStatResult || stat.FileStat.Path != path || stat.FileStat.Size != 8 || stat.FileStat.Name != name {
		t.Fatalf("stat=%+v", stat)
	}
	// The file is its own root, so nothing invites a walk up into staging.
	if stat.FileStat.RootPath != path || stat.FileStat.RelPath != "." {
		t.Fatalf("stat exposes a parent: %+v", stat.FileStat)
	}
	if staged := stat.FileStat.Staged; staged == nil || staged.EditMaxBytes != 4096 {
		t.Fatalf("staged=%+v", staged)
	} else if at, err := time.Parse(time.RFC3339Nano, staged.ExpiresAt); err != nil || time.Until(at) > imageTTL || time.Until(at) < imageTTL-time.Minute {
		t.Fatalf("expires_at=%q %v", staged.ExpiresAt, err)
	}
	if meta, body := fileCall(t, s.fileRead, proto.Control{FilePath: path}); meta.Type != proto.ControlFileReadMeta || string(body) != "one\ntwo\n" {
		t.Fatalf("read=%+v %q", meta, body)
	}
	if got, _ := fileCall(t, s.fileDetect, proto.Control{FilePath: path}); got.Type != proto.ControlFileDetectResult {
		t.Fatalf("detect=%+v", got)
	}
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("pixels")...)
	image := stager.stage("image/png", png)
	if got, _ := fileCall(t, s.fileStat, proto.Control{FilePath: image.Path}); got.FileStat == nil || got.FileStat.SniffedMIME != "image/png" || got.FileStat.Staged == nil || got.FileStat.Staged.EditMaxBytes != 0 {
		t.Fatalf("image stat=%+v", got)
	}
	if got, _ := fileCall(t, s.fileStat, proto.Control{FilePath: filepath.Join(root, "repo.txt")}); got.FileStat == nil || got.FileStat.Staged != nil {
		t.Fatalf("a repository file is marked staged: %+v", got)
	}

	// Staging is never a root and cannot be listed or walked.
	for _, r := range s.files.listRoots() {
		if strings.HasPrefix(stager.dir, r.Path) {
			t.Fatalf("staging is listed as a root: %+v", r)
		}
	}
	write := func(name, body string, mode os.FileMode) string {
		p := filepath.Join(stager.dir, name)
		if err := os.WriteFile(p, []byte(body), mode); err != nil {
			t.Fatal(err)
		}
		return p
	}
	secret := write("secret.txt", "secret", 0600)
	hexID := func(c string) string { return strings.Repeat(c, 32) }
	link := filepath.Join(stager.dir, "file-"+hexID("a")+".txt")
	if err := os.Symlink(secret, link); err != nil {
		t.Fatal(err)
	}
	hard := filepath.Join(stager.dir, "file-"+hexID("b")+".txt")
	if err := os.Link(secret, hard); err != nil {
		t.Fatal(err)
	}
	loose := write("file-"+hexID("c")+".txt", "loose", 0600)
	if err := os.Chmod(loose, 0644); err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(stager.dir, "file-"+hexID("d"))
	if err := os.Mkdir(directory, 0700); err != nil {
		t.Fatal(err)
	}
	old := write("file-"+hexID("e")+".txt", "old", 0600)
	past := time.Now().Add(-imageTTL - time.Second)
	if err := os.Chtimes(old, past, past); err != nil {
		t.Fatal(err)
	}
	for p, want := range map[string]string{
		stager.dir: proto.FileErrorOutsideRoots,
		secret:     proto.FileErrorOutsideRoots,
		filepath.Join(stager.dir, ".file-"+hexID("a")+".tmp"):     proto.FileErrorOutsideRoots,
		filepath.Join(stager.dir, "x", "file-"+hexID("a")+".txt"): proto.FileErrorOutsideRoots,
		filepath.Join(filepath.Dir(stager.dir), "other", name):    proto.FileErrorOutsideRoots,
		filepath.Join(stager.dir, "file-"+hexID("f")+".txt"):      proto.FileErrorNotFound,
		old:       proto.FileErrorNotFound,
		link:      proto.FileErrorNotAFile,
		hard:      proto.FileErrorNotAFile,
		loose:     proto.FileErrorNotAFile,
		directory: proto.FileErrorNotAFile,
	} {
		for label, call := range map[string]func(*lockedWriter, proto.Control){"stat": s.fileStat, "read": s.fileRead, "detect": s.fileDetect} {
			if got, body := fileCall(t, call, proto.Control{FilePath: p}); got.Type != proto.ControlFileError || got.Code != want || len(body) != 0 {
				t.Fatalf("%s %s = %+v %q, want %s", label, p, got, body, want)
			}
		}
	}
	for _, p := range []string{stager.dir, path} {
		if got, _ := fileCall(t, s.fileList, proto.Control{FilePath: p}); got.Code != proto.FileErrorOutsideRoots {
			t.Fatalf("list %s = %+v", p, got)
		}
	}
}

func TestStagedTextReplaceIsAtomicFencedAndKeepsExpiry(t *testing.T) {
	t.Parallel()
	s, stager, root := stagedFixture(t)
	path := mustStage(t, stager, ".txt", "token=abc\n")
	born := time.Now().Add(-2 * time.Hour).Truncate(time.Microsecond)
	if err := os.Chtimes(path, born, born); err != nil {
		t.Fatal(err)
	}
	before, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer before.Close()

	got := stagedPut(t, s, path, shaHex("token=abc\n"), []byte("token=…\n"))
	if got.Type != proto.ControlFileStaged || got.Path != path || got.ID != strings.TrimSuffix(strings.TrimPrefix(filepath.Base(path), "file-"), ".txt") {
		t.Fatalf("put=%+v", got)
	}
	info, err := os.Lstat(path)
	if err != nil || !info.ModTime().Equal(born) || info.Mode().Perm() != 0600 {
		t.Fatalf("an edit must keep mode and age: %v %v", info, err)
	}
	if at, err := time.Parse(time.RFC3339Nano, got.ExpiresAt); err != nil || !at.Equal(born.Add(imageTTL)) {
		t.Fatalf("expires_at=%s want %s", got.ExpiresAt, born.Add(imageTTL))
	}
	body, err := os.ReadFile(path)
	if err != nil || string(body) != "token=…\n" {
		t.Fatalf("body=%q %v", body, err)
	}
	// A reader that already had the file open keeps the whole old text.
	was := make([]byte, 32)
	if n, _ := before.Read(was); string(was[:n]) != "token=abc\n" {
		t.Fatalf("open reader saw %q", was[:n])
	}
	if entries, err := os.ReadDir(stager.dir); err != nil || len(entries) != 1 {
		t.Fatalf("an edit left other files: %v %v", entries, err)
	}

	// A retry of the same save succeeds; an edit based on older text does not.
	if got := stagedPut(t, s, path, shaHex("token=abc\n"), []byte("token=…\n")); got.Type != proto.ControlFileStaged {
		t.Fatalf("retry=%+v", got)
	}
	if got := stagedPut(t, s, path, shaHex("token=abc\n"), []byte("stale")); got.Code != proto.FileErrorConflict {
		t.Fatalf("stale=%+v", got)
	}
	if got := stagedPut(t, s, path, shaHex("token=…\n"), nil); got.Type != proto.ControlFileStaged {
		t.Fatalf("emptying a file: %+v", got)
	}

	binary := mustStage(t, stager, ".bin", "a\x00b")
	latin := mustStage(t, stager, ".txt", "caf\xe9")
	large := mustStage(t, stager, ".txt", strings.Repeat("x", proto.StagedTextMaxBytes+1))
	image := stager.stage("image/png", append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 1))
	repo := filepath.Join(root, "repo.txt")
	gone := filepath.Join(stager.dir, "file-"+strings.Repeat("0", 32)+".txt")
	for name, tc := range map[string]struct {
		path, sha string
		body      []byte
		want      string
	}{
		"repository file": {repo, shaHex("repo"), []byte("x"), proto.FileErrorOutsideRoots},
		"image":           {image.Path, shaHex("x"), []byte("x"), proto.FileErrorOutsideRoots},
		"directory":       {stager.dir, shaHex("x"), []byte("x"), proto.FileErrorOutsideRoots},
		"traversal":       {stager.dir + "/../" + filepath.Base(path), shaHex(""), []byte("x"), proto.FileErrorInvalidPath},
		"missing":         {gone, shaHex("x"), []byte("x"), proto.FileErrorNotFound},
		"binary file":     {binary, shaHex("a\x00b"), []byte("x"), proto.FileErrorNotText},
		"not utf-8 file":  {latin, shaHex("caf\xe9"), []byte("x"), proto.FileErrorNotText},
		"large file":      {large, shaHex(strings.Repeat("x", proto.StagedTextMaxBytes+1)), []byte("x"), proto.FileErrorTooLarge},
		"binary edit":     {path, shaHex(""), []byte("a\x00"), proto.FileErrorNotText},
		"not utf-8 edit":  {path, shaHex(""), []byte("\xff"), proto.FileErrorNotText},
		"large edit":      {path, shaHex(""), bytes.Repeat([]byte("x"), proto.StagedTextMaxBytes+1), proto.FileErrorTooLarge},
	} {
		if got := stagedPut(t, s, tc.path, tc.sha, tc.body); got.Type != proto.ControlFileError || got.Code != tc.want {
			t.Fatalf("%s: %+v, want %s", name, got, tc.want)
		}
	}
	if b, _ := os.ReadFile(repo); string(b) != "repo" {
		t.Fatalf("a repository file was written: %q", b)
	}
	if _, err := os.Lstat(gone); !os.IsNotExist(err) {
		t.Fatalf("an edit created a file: %v", err)
	}

	s.files.staging = nil
	if got := stagedPut(t, s, path, shaHex(""), []byte("x")); got.Code != proto.FileErrorDisabled {
		t.Fatalf("staging off: %+v", got)
	}
	s.files = nil
	if got := stagedPut(t, s, path, shaHex(""), []byte("x")); got.Code != proto.FileErrorDisabled {
		t.Fatalf("file browser off: %+v", got)
	}
}

func TestStagedTextReplaceFailuresKeepTheOldText(t *testing.T) {
	t.Parallel()
	_, stager, _ := stagedFixture(t)
	path := mustStage(t, stager, ".txt", "old")
	name := filepath.Base(path)
	boom := errors.New("boom")
	for step, breakIt := range map[string]func(*imageStager){
		"write":  func(s *imageStager) { s.writeFile = func(*os.File, []byte) (int, error) { return 0, boom } },
		"times":  func(s *imageStager) { s.setTimes = func(string, time.Time, time.Time) error { return boom } },
		"sync":   func(s *imageStager) { s.fileSync = func(*os.File) error { return boom } },
		"rename": func(s *imageStager) { s.renameFile = func(string, string) error { return boom } },
	} {
		broken, err := newImageStager(stager.dir)
		if err != nil {
			t.Fatal(err)
		}
		breakIt(broken)
		if _, code := broken.replaceText(name, shaHex("old"), []byte("new")); code != proto.FileErrorIO {
			t.Fatalf("%s: code=%q", step, code)
		}
		entries, _ := os.ReadDir(stager.dir)
		if b, err := os.ReadFile(path); err != nil || string(b) != "old" || len(entries) != 1 {
			t.Fatalf("%s: body=%q entries=%d %v", step, b, len(entries), err)
		}
	}
	// Once renamed, the new text is the only copy: a failed directory sync
	// reports an error but must not delete it, and saving again succeeds.
	broken, err := newImageStager(stager.dir)
	if err != nil {
		t.Fatal(err)
	}
	broken.dirSync = func(*os.File) error { return boom }
	if _, code := broken.replaceText(name, shaHex("old"), []byte("new")); code != proto.FileErrorIO {
		t.Fatalf("dir sync: code=%q", code)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "new" {
		t.Fatalf("dir sync: body=%q %v", b, err)
	}
	if _, code := stager.replaceText(name, shaHex("old"), []byte("new")); code != "" {
		t.Fatalf("saving again: %q", code)
	}
}

func TestStagedTextReplaceCountsAgainstTheQuotaOnce(t *testing.T) {
	t.Parallel()
	_, stager, _ := stagedFixture(t)
	now := time.Now().Add(-time.Hour)
	at := func(path string, offset time.Duration) {
		if err := os.Chtimes(path, now.Add(offset), now.Add(offset)); err != nil {
			t.Fatal(err)
		}
	}
	older := mustStage(t, stager, ".txt", "older")
	at(older, 0)
	edited := mustStage(t, stager, ".txt", "old")
	at(edited, time.Second)
	next := mustStage(t, stager, ".txt", "next")
	at(next, time.Minute)
	filler := mustStage(t, stager, ".bin", "")
	at(filler, 2*time.Minute)
	fill := func(free int64) {
		if err := os.Truncate(filler, imageByteLimit-free); err != nil {
			t.Fatal(err)
		}
		at(filler, 2*time.Minute)
	}
	// Exactly full counting the old text: replacing it with as much fits.
	fill(int64(len("older") + len("old") + len("next")))
	if _, code := stager.replaceText(filepath.Base(edited), shaHex("old"), []byte("new")); code != "" {
		t.Fatalf("same size at the limit: %q", code)
	}
	if _, err := os.Lstat(older); err != nil {
		t.Fatalf("an edit that fits evicted a file: %v", err)
	}
	if err := os.Remove(older); err != nil {
		t.Fatal(err)
	}
	fill(int64(len("new") + len("next")))
	// Growing past the limit evicts the oldest other file, never the edited one,
	// which is now the oldest of all: a failed save must still find it there.
	rename := stager.renameFile
	stager.renameFile = func(string, string) error { return errors.New("rename") }
	if _, code := stager.replaceText(filepath.Base(edited), shaHex("new"), []byte("sad")); code != proto.FileErrorIO {
		t.Fatalf("failed rename: %q", code)
	}
	stager.renameFile = rename
	if b, err := os.ReadFile(edited); err != nil || string(b) != "new" {
		t.Fatalf("a failed save evicted the edited file: %q %v", b, err)
	}
	if _, code := stager.replaceText(filepath.Base(edited), shaHex("new"), []byte("newer")); code != "" {
		t.Fatalf("growing at the limit: %q", code)
	}
	if _, err := os.Lstat(next); !os.IsNotExist(err) {
		t.Fatalf("the oldest other file must go: %v", err)
	}
	if b, err := os.ReadFile(edited); err != nil || string(b) != "newer" {
		t.Fatalf("body=%q %v", b, err)
	}
	// Files this broker did not mint are never evicted, so an edit that needs
	// their space is refused and the text stays.
	foreign := filepath.Join(stager.dir, "foreign")
	if err := os.Rename(filler, foreign); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(foreign, imageByteLimit-5); err != nil {
		t.Fatal(err)
	}
	if _, code := stager.replaceText(filepath.Base(edited), shaHex("newer"), []byte("longest")); code != proto.FileErrorCapacity {
		t.Fatalf("no room: %q", code)
	}
	if b, err := os.ReadFile(edited); err != nil || string(b) != "newer" {
		t.Fatalf("a refused edit changed the file: %q %v", b, err)
	}
}

// The wire request goes through the real accept loop and its strict decoder.
func TestBrokerServesStagedTextPut(t *testing.T) {
	t.Parallel()
	dir, root := t.TempDir(), t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	socket := startConfiguredBroker(t, config.Broker{ImageStagingDir: dir,
		FileBrowser: &config.FileBrowser{Enabled: true, Roots: []config.FileBrowserRoot{{Label: "repo", Path: root}}}})

	conn := dialImageBroker(t, socket)
	staged := exchangeFile(t, conn, ".txt", 3, []byte("old"))
	_ = conn.Close()
	put := func(ctrl proto.Control, body []byte) proto.Control {
		conn := dialImageBroker(t, socket)
		defer conn.Close()
		ctrl.Type = proto.ControlStagedTextPut
		imageControl(t, conn, ctrl)
		if body != nil {
			_ = proto.WriteFrame(conn, proto.FrameFile, body)
		}
		return readImageControl(t, conn)
	}
	if got := put(proto.Control{FilePath: staged.Path, ExpectedSHA: shaHex("old"), Bytes: 3}, []byte("new")); got.Type != proto.ControlFileStaged || got.Path != staged.Path {
		t.Fatalf("put=%+v", got)
	}
	if got := put(proto.Control{FilePath: staged.Path, ExpectedSHA: shaHex("new"), Bytes: 4}, []byte("new")); got.Code != proto.FileErrorIO {
		t.Fatalf("undeclared size=%+v", got)
	}
	for name, ctrl := range map[string]proto.Control{
		"no revision":     {FilePath: staged.Path, Bytes: 3},
		"bad revision":    {FilePath: staged.Path, ExpectedSHA: "new", Bytes: 3},
		"no path":         {ExpectedSHA: shaHex("new"), Bytes: 3},
		"over the limit":  {FilePath: staged.Path, ExpectedSHA: shaHex("new"), Bytes: proto.StagedTextMaxBytes + 1},
		"undefined field": {FilePath: staged.Path, ExpectedSHA: shaHex("new"), Bytes: 3, Mode: "force"},
	} {
		if got := put(ctrl, nil); got.Type != "error" || got.Code != "bad_control" {
			t.Fatalf("%s: %+v", name, got)
		}
	}
	if b, err := os.ReadFile(staged.Path); err != nil || string(b) != "new" {
		t.Fatalf("body=%q %v", b, err)
	}
}
