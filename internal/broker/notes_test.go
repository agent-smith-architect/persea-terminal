package broker

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func setupTestNoteStore(t *testing.T) (string, *noteStore, *time.Time) {
	t.Helper()
	parent, err := os.MkdirTemp("", "persea-notes-test-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(parent) })
	dir := filepath.Join(parent, "local")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ns, err := newNoteStore("local", dir, nil)
	if err != nil {
		t.Fatalf("newNoteStore: %v", err)
	}
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	ns.now = func() time.Time { return now }
	return dir, ns, &now
}

func TestNewNoteStoreRejectsUnsafeDirsAndBrowseOverlap(t *testing.T) {
	parent, err := os.MkdirTemp("", "persea-notes-reject-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(parent) })

	rootDir := filepath.Join(parent, "work")
	insideDir := filepath.Join(rootDir, "notes")
	if err := os.MkdirAll(insideDir, 0700); err != nil {
		t.Fatal(err)
	}
	fb := newFileBrowser(&config.FileBrowser{
		Enabled: true,
		Roots:   []config.FileBrowserRoot{{Label: "work", Path: rootDir}},
	})
	defer fb.Close()
	if _, err := newNoteStore("local", insideDir, fb); err == nil {
		t.Fatal("expected notes_dir inside file_browser root to be rejected")
	}

	looseDir := filepath.Join(parent, "loose")
	if err := os.MkdirAll(looseDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(looseDir, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := newNoteStore("local", looseDir, nil); err == nil {
		t.Fatal("expected non-0700 notes_dir to be rejected")
	}

	gwParent := filepath.Join(parent, "gw")
	child := filepath.Join(gwParent, "notes")
	if err := os.MkdirAll(child, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(gwParent, 0770); err != nil {
		t.Fatal(err)
	}
	if _, err := newNoteStore("local", child, nil); err == nil {
		t.Fatal("expected group-writable ancestor to be rejected")
	}

	target := filepath.Join(parent, "real")
	if err := os.MkdirAll(target, 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(parent, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if _, err := newNoteStore("local", link, nil); err == nil {
		t.Fatal("expected symlinked notes_dir to be rejected")
	}
}

func TestNoteStoreLifecyclePureBytesTitlesCASAndIdempotency(t *testing.T) {
	dir, ns, now := setupTestNoteStore(t)

	// Create note with If-None-Match: * equivalent ("create").
	body1 := "# Launch Plan\n\nCheck migration scripts.\n"
	put1, code := ns.putNote("launch.md", "create", "", []byte(body1))
	if code != "" || put1.Conflict || put1.Document == nil {
		t.Fatalf("create failed: code=%q res=%+v", code, put1)
	}
	if put1.Document.DisplayTitle != "Launch Plan" || put1.Document.Title != "" || put1.Document.DerivedTitle != "Launch Plan" {
		t.Fatalf("unexpected initial title: %+v", put1.Document)
	}
	// Disk bytes MUST be pure UTF-8 with zero hidden metadata comments.
	diskBytes, err := os.ReadFile(filepath.Join(dir, "launch.md"))
	if err != nil {
		t.Fatalf("read disk note: %v", err)
	}
	if string(diskBytes) != body1 {
		t.Fatalf("disk bytes diverged: got %q want %q", string(diskBytes), body1)
	}
	// Duplicate create returns conflict with current doc.
	dup, code := ns.putNote("launch.md", "create", "", []byte("other"))
	if code != "" || !dup.Conflict || dup.Current == nil || dup.Current.Content != body1 {
		t.Fatalf("expected create conflict with current doc, got code=%q res=%+v", code, dup)
	}

	// Custom title via set_title with expected_title CAS, without changing file mtime or bytes.
	infoBefore, err := os.Stat(filepath.Join(dir, "launch.md"))
	if err != nil {
		t.Fatal(err)
	}
	*now = now.Add(5 * time.Minute)
	emptyExpected := ""
	titleRes, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "launch.md",
		Title:         "Q4 Launch Checklist",
		ExpectedTitle: &emptyExpected,
	})
	if code != "" || titleRes.Conflict || titleRes.DisplayTitle != "Q4 Launch Checklist" || titleRes.Title != "Q4 Launch Checklist" {
		t.Fatalf("set_title failed: code=%q res=%+v", code, titleRes)
	}
	infoAfter, err := os.Stat(filepath.Join(dir, "launch.md"))
	if err != nil {
		t.Fatal(err)
	}
	if !infoAfter.ModTime().Equal(infoBefore.ModTime()) {
		t.Fatalf("set_title touched markdown file mtime: before=%v after=%v", infoBefore.ModTime(), infoAfter.ModTime())
	}

	// Stale expected_title triggers conflict.
	staleExpected := "Wrong Title"
	titleConflict, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "launch.md",
		Title:         "Overwrite Attempt",
		ExpectedTitle: &staleExpected,
	})
	if code != "" || !titleConflict.Conflict || titleConflict.CurrentTitle != "Q4 Launch Checklist" {
		t.Fatalf("expected title conflict, got code=%q res=%+v", code, titleConflict)
	}

	// Replace with matching SHA succeeds; stale SHA returns conflict + current doc.
	body2 := "# Launch Plan\n\nCheck migration scripts.\n- Verified backup\n"
	put2, code := ns.putNote("launch.md", "replace", put1.Document.SHA256, []byte(body2))
	if code != "" || put2.Conflict || put2.Document == nil || put2.Document.SHA256 == put1.Document.SHA256 {
		t.Fatalf("replace failed: code=%q res=%+v", code, put2)
	}
	// Idempotent no-op retry: re-sending exact body2 with stale expected SHA succeeds!
	retryRes, code := ns.putNote("launch.md", "replace", put1.Document.SHA256, []byte(body2))
	if code != "" || retryRes.Conflict || retryRes.Document == nil || retryRes.Document.SHA256 != put2.Document.SHA256 {
		t.Fatalf("idempotent retry should succeed: code=%q res=%+v", code, retryRes)
	}
	// Conflicting replace with different body returns conflict with Current.
	confRes, code := ns.putNote("launch.md", "replace", put1.Document.SHA256, []byte("divergent edit"))
	if code != "" || !confRes.Conflict || confRes.Current == nil || confRes.Current.Content != body2 {
		t.Fatalf("expected replace conflict with current doc, got code=%q res=%+v", code, confRes)
	}

	// Corrupt .titles.json falls back cleanly to derived title on read and is
	// quarantined to .titles.json.corrupt on next title write without losing the note.
	if err := os.WriteFile(filepath.Join(dir, noteTitlesFile), []byte("{corrupt json"), 0600); err != nil {
		t.Fatal(err)
	}
	doc, code := ns.getNote("launch.md", "")
	if code != "" || doc == nil || doc.DisplayTitle != "Launch Plan" || doc.Title != "" {
		t.Fatalf("get after corrupt titles sidecar failed: code=%q doc=%+v", code, doc)
	}
	emptyRecover := ""
	if _, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "launch.md",
		Title:         "Recovered Title",
		ExpectedTitle: &emptyRecover,
	}); code != "" {
		t.Fatalf("set_title recovery after corrupt sidecar failed: %q", code)
	}
	if _, err := os.Stat(filepath.Join(dir, noteTitlesCorruptFile)); err != nil {
		t.Fatalf("expected .titles.json.corrupt backup: %v", err)
	}
}

func TestNoteStoreTrashReservationRestoreAndDeletionTimestampPurge(t *testing.T) {
	dir, ns, now := setupTestNoteStore(t)

	// Create a note and backdate its mtime to 2020 to prove purge uses deletion
	// timestamp, NEVER the file's mtime!
	putRes, code := ns.putNote("ancient.md", "create", "", []byte("old content"))
	if code != "" || putRes.Document == nil {
		t.Fatalf("create failed: %q", code)
	}
	oldTime := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(filepath.Join(dir, "ancient.md"), oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	// Set custom title so we also verify restore preserves custom title.
	emptyBefore := ""
	titleRes, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "ancient.md",
		Title:         "Preserved Alias",
		ExpectedTitle: &emptyBefore,
	})
	if code != "" || titleRes.Title != "Preserved Alias" {
		t.Fatalf("set_title failed: code=%q res=%+v", code, titleRes)
	}

	// Delete note.
	delRes, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:      "delete",
		Name:        "ancient.md",
		ExpectedSHA: putRes.Document.SHA256,
	})
	if code != "" || delRes.TrashID == "" {
		t.Fatalf("delete failed: code=%q res=%+v", code, delRes)
	}
	if _, err := os.Stat(filepath.Join(dir, "ancient.md")); !os.IsNotExist(err) {
		t.Fatalf("expected deleted note to be removed from live dir")
	}

	// Immediately pruning 10 seconds later must NOT purge the trashed note even
	// though its file mtime is from 2020!
	*now = now.Add(10 * time.Second)
	ns.lastPrune = time.Time{}
	ns.maybePruneLocked()
	if _, err := os.Stat(filepath.Join(ns.trashDir, delRes.TrashID+".md")); err != nil {
		t.Fatalf("trashed note with old mtime was prematurely purged: %v", err)
	}

	// Within the 30s Undo reservation window, creating ancient.md must conflict.
	blocked, code := ns.putNote("ancient.md", "create", "", []byte("collision"))
	if code != "" || !blocked.Conflict {
		t.Fatalf("expected 30s Undo reservation conflict, got code=%q res=%+v", code, blocked)
	}

	// Restore brings back the exact file and custom title via atomic link().
	restored, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:  "restore",
		TrashID: delRes.TrashID,
	})
	if code != "" || restored.Conflict || restored.Document == nil || restored.Document.Content != "old content" || restored.Document.Title != "Preserved Alias" {
		t.Fatalf("restore failed: code=%q res=%+v", code, restored)
	}

	// Delete again and advance clock 31 days: deletion-timestamp purge removes it.
	delRes2, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:      "delete",
		Name:        "ancient.md",
		ExpectedSHA: restored.Document.SHA256,
	})
	if code != "" || delRes2.TrashID == "" {
		t.Fatalf("second delete failed: %q", code)
	}
	*now = now.Add(31 * 24 * time.Hour)
	ns.lastPrune = time.Time{}
	ns.maybePruneLocked()
	if _, err := os.Stat(filepath.Join(ns.trashDir, delRes2.TrashID+".md")); !os.IsNotExist(err) {
		t.Fatalf("expected trashed note older than 30 days since deletion to be purged")
	}
	// After reservation expires, creating ancient.md succeeds.
	recreated, code := ns.putNote("ancient.md", "create", "", []byte("fresh"))
	if code != "" || recreated.Conflict || recreated.Document == nil {
		t.Fatalf("expected create after expiry to succeed, got code=%q res=%+v", code, recreated)
	}
}

func TestNoteStoreRejectsSymlinkHardlinkInvalidUTF8AndQuotas(t *testing.T) {
	dir, ns, _ := setupTestNoteStore(t)

	// Invalid UTF-8 rejected.
	if _, code := ns.putNote("bad.md", "create", "", []byte{0xff, 0xfe, 0xfd}); code != proto.FileErrorNoteInvalid {
		t.Fatalf("expected note_invalid for non-UTF8, got %q", code)
	}
	// Oversized doc rejected.
	big := bytes.Repeat([]byte("a"), proto.NoteMaxBytes+1)
	if _, code := ns.putNote("big.md", "create", "", big); code != proto.FileErrorTooLarge {
		t.Fatalf("expected too_large, got %q", code)
	}
	// Symlink in notes_dir is hidden from list and rejected on get/put.
	outside := filepath.Join(t.TempDir(), "secret.md")
	if err := os.WriteFile(outside, []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "sym.md")); err != nil {
		t.Fatal(err)
	}
	if _, code := ns.getNote("sym.md", ""); code == "" {
		t.Fatal("expected symlink get to fail")
	}
	// Hardlink (Nlink == 2) is rejected on get/list.
	target := filepath.Join(dir, "orig.md")
	if err := os.WriteFile(target, []byte("hello"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(target, filepath.Join(dir, "hard.md")); err != nil {
		t.Fatal(err)
	}
	if _, code := ns.getNote("hard.md", ""); code == "" {
		t.Fatal("expected hardlink get to fail")
	}
	listRes, code := ns.listNotes()
	if code != "" {
		t.Fatalf("list failed: %q", code)
	}
	for _, n := range listRes.Items {
		if n.Name == "sym.md" || n.Name == "hard.md" || n.Name == "orig.md" {
			t.Fatalf("unexpected unsafe entry in list: %+v", n)
		}
	}
	// Verify JSON metadata sidecar contains valid deleted_at when deleting a valid file.
	if err := os.Remove(filepath.Join(dir, "hard.md")); err != nil {
		t.Fatal(err)
	}
	origDoc, code := ns.getNote("orig.md", "")
	if code != "" || origDoc == nil {
		t.Fatalf("get orig.md failed: %q", code)
	}
	delRes, code := ns.mutateNote(proto.NoteMutateRequest{Action: "delete", Name: "orig.md", ExpectedSHA: origDoc.SHA256})
	if code != "" || delRes.TrashID == "" {
		t.Fatalf("delete orig.md failed: %q", code)
	}
	metaRaw, err := os.ReadFile(filepath.Join(ns.trashDir, delRes.TrashID+".json"))
	if err != nil {
		t.Fatalf("missing trash sidecar: %v", err)
	}
	var meta noteTrashMeta
	if err := json.Unmarshal(metaRaw, &meta); err != nil || meta.DeletedAt <= 0 {
		t.Fatalf("invalid trash sidecar: %q err=%v", string(metaRaw), err)
	}
}
