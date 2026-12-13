package broker

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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

func TestNoteStoreETagTitleChangeRestoreRollbackAndQuotas(t *testing.T) {
	dir, ns, _ := setupTestNoteStore(t)

	// 1. P3-1: Title-only mutation updates representation ETag so conditional GET
	// does NOT return 304 for a changed display title.
	put1, code := ns.putNote("plan.md", "create", "", []byte("Same body\n"))
	if code != "" || put1.Document == nil {
		t.Fatalf("create failed: %q", code)
	}
	etagNoTitle := put1.Document.ETag
	if etagNoTitle != put1.Document.SHA256 {
		t.Fatalf("expected untitled ETag to equal body SHA, got %q vs %q", etagNoTitle, put1.Document.SHA256)
	}
	empty := ""
	setRes, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "plan.md",
		Title:         "Custom Plan",
		ExpectedTitle: &empty,
	})
	if code != "" || !setRes.OK || setRes.ETag == "" || setRes.ETag == etagNoTitle {
		t.Fatalf("set_title should change ETag: res=%+v code=%q", setRes, code)
	}
	// Conditional GET with old untitled ETag must return full doc (NotModified == false).
	gotChanged, code := ns.getNote("plan.md", etagNoTitle)
	if code != "" || gotChanged.NotModified || gotChanged.Title != "Custom Plan" || gotChanged.ETag != setRes.ETag {
		t.Fatalf("expected modified doc after title change, got %+v code=%q", gotChanged, code)
	}
	// Conditional GET with updated ETag returns NotModified == true.
	got304, code := ns.getNote("plan.md", setRes.ETag)
	if code != "" || !got304.NotModified || got304.ETag != setRes.ETag {
		t.Fatalf("expected NotModified with matching representation ETag, got %+v code=%q", got304, code)
	}

	// 2. P2-7: Restore preserves trash & rolls back destPath if .titles.json write fails.
	delRes, code := ns.mutateNote(proto.NoteMutateRequest{
		Action:      "delete",
		Name:        "plan.md",
		ExpectedSHA: put1.Document.SHA256,
	})
	if code != "" || !delRes.OK || delRes.TrashID == "" {
		t.Fatalf("delete failed: res=%+v code=%q", delRes, code)
	}
	// Plant a directory at .titles.json to force writeTitlesUnlocked I/O failure during restore.
	titlesPath := filepath.Join(dir, noteTitlesFile)
	_ = os.Remove(titlesPath)
	if err := os.Mkdir(titlesPath, 0700); err != nil {
		t.Fatal(err)
	}
	if _, rcode := ns.mutateNote(proto.NoteMutateRequest{Action: "restore", TrashID: delRes.TrashID}); rcode == "" {
		t.Fatal("expected restore to fail when .titles.json cannot be written")
	}
	// Both rollback of destPath AND intact trash files must hold!
	if _, err := os.Lstat(filepath.Join(dir, "plan.md")); !os.IsNotExist(err) {
		t.Fatalf("failed restore must roll back destPath, stat err=%v", err)
	}
	if _, err := os.Lstat(filepath.Join(ns.trashDir, delRes.TrashID+".json")); err != nil {
		t.Fatalf("failed restore must preserve trash metadata for retry: %v", err)
	}
	if err := os.Remove(titlesPath); err != nil {
		t.Fatal(err)
	}
	// Retry restore now succeeds and restores the custom title cleanly.
	restored, rcode := ns.mutateNote(proto.NoteMutateRequest{Action: "restore", TrashID: delRes.TrashID})
	if rcode != "" || !restored.OK || restored.Title != "Custom Plan" || restored.ETag != setRes.ETag {
		t.Fatalf("retry restore failed: res=%+v code=%q", restored, rcode)
	}

	// 3. P2-7: 500 max-length 120-rune multilingual titles fit inside NoteMaxTitlesBytes.
	bigTitles := make(map[string]string, proto.NoteMaxDocs)
	multiTitle := strings.Repeat("語", proto.NoteMaxTitleRunes)
	for i := 0; i < proto.NoteMaxDocs; i++ {
		bigTitles[fmt.Sprintf("note-%03d.md", i)] = multiTitle
	}
	rawBigTitles, err := json.Marshal(noteTitlesDoc{V: 1, Titles: bigTitles})
	if err != nil {
		t.Fatal(err)
	}
	if len(rawBigTitles)+1 > proto.NoteMaxTitlesBytes {
		t.Fatalf("500 max-length multilingual titles (%d bytes) exceed NoteMaxTitlesBytes (%d)", len(rawBigTitles)+1, proto.NoteMaxTitlesBytes)
	}

	// 4. P2-8: Aggregate quota checks positive title growth while still allowing clearing/shrinking.
	// Plant a regular filler file inside notes dir bringing totalBytes to NoteMaxTotalBytes - 10.
	_, curBytes, err := ns.usageStatsLocked()
	if err != nil {
		t.Fatal(err)
	}
	fillerSize := proto.NoteMaxTotalBytes - curBytes - 10
	if fillerSize > 0 {
		fillerPath := filepath.Join(dir, ".quota-filler")
		f, ferr := os.OpenFile(fillerPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
		if ferr != nil {
			t.Fatal(ferr)
		}
		if err := f.Truncate(fillerSize); err != nil {
			_ = f.Close()
			t.Fatal(err)
		}
		_ = f.Close()
		defer os.Remove(fillerPath)
	}
	curTitle := "Custom Plan"
	longTitle := strings.Repeat("X", proto.NoteMaxTitleRunes)
	if _, qcode := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "plan.md",
		Title:         longTitle,
		ExpectedTitle: &curTitle,
	}); qcode != proto.FileErrorNoteQuota {
		t.Fatalf("expected FileErrorNoteQuota on title growth past ceiling, got %q", qcode)
	}
	// Clearing a title (shrinking) MUST still succeed even at the quota ceiling.
	clearRes, ccode := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "plan.md",
		Title:         "",
		ExpectedTitle: &curTitle,
	})
	if ccode != "" || !clearRes.OK {
		t.Fatalf("clearing title must succeed even at quota ceiling: res=%+v code=%q", clearRes, ccode)
	}

	// P2-E: Clearing an already-absent custom title when .titles.json is absent
	// must be a true no-op (must NOT create .titles.json or bypass quota).
	_ = os.Remove(titlesPath)
	emptyTitle := ""
	noopRes, ncode := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "plan.md",
		Title:         "",
		ExpectedTitle: &emptyTitle,
	})
	if ncode != "" || !noopRes.OK {
		t.Fatalf("clearing already-absent title failed: res=%+v code=%q", noopRes, ncode)
	}
	if _, err := os.Lstat(titlesPath); !os.IsNotExist(err) {
		t.Fatalf("clearing absent title must not create .titles.json, stat err=%v", err)
	}

	// P2-E: Malformed .titles.json recovery must count the new .titles.json.corrupt
	// backup copy against NoteMaxTotalBytes so quota cannot be exceeded.
	if err := os.WriteFile(titlesPath, []byte("{malformed-json-payload-for-corrupt-backup}"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, qcode := ns.mutateNote(proto.NoteMutateRequest{
		Action:        "set_title",
		Name:          "plan.md",
		Title:         "A",
		ExpectedTitle: &emptyTitle,
	}); qcode != proto.FileErrorNoteQuota {
		t.Fatalf("malformed-title recovery with .titles.json.corrupt copy should enforce quota, got %q", qcode)
	}

	// P3-1: Delete must ALSO enforce positive quota growth when preserving a
	// partially malformed .titles.json into .titles.json.corrupt, and roll back
	// plan.md cleanly out of .trash when quota is exceeded!
	// Remove the previous .quota-filler and plant 4 small notes with long valid
	// titles so the rewritten clean .titles.json (~500 bytes) + .titles.json.corrupt
	// causes net growth of ~500 bytes while trash metadata (~120 bytes) fits inside
	// a 300-byte headroom — guaranteeing Delete passes its initial trash-meta quota
	// check and exercises the real title-write quota failure + trash rollback path.
	fillerPath := filepath.Join(dir, ".quota-filler")
	_ = os.Remove(fillerPath)
	validLong := strings.Repeat("K", 100)
	titleMap := map[string]string{
		"plan.md": "Keep",
		"../bad":  "invalid-name-triggers-malformed",
	}
	for i := 1; i <= 4; i++ {
		kname := fmt.Sprintf("keep%d.md", i)
		if err := os.WriteFile(filepath.Join(dir, kname), []byte("k"), 0600); err != nil {
			t.Fatal(err)
		}
		titleMap[kname] = validLong
	}
	partialBytes, err := json.Marshal(noteTitlesDoc{V: 1, Titles: titleMap})
	if err != nil {
		t.Fatal(err)
	}
	partialBytes = append(partialBytes, '\n')
	if err := os.WriteFile(titlesPath, partialBytes, 0600); err != nil {
		t.Fatal(err)
	}
	_, curBytes, uerr := ns.usageStatsLocked()
	if uerr != nil {
		t.Fatal(uerr)
	}
	targetFree := int64(300)
	reFillerSize := proto.NoteMaxTotalBytes - curBytes - targetFree
	if reFillerSize <= 0 {
		t.Fatalf("unexpected negative filler size: curBytes=%d", curBytes)
	}
	rf, rferr := os.OpenFile(fillerPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if rferr != nil {
		t.Fatal(rferr)
	}
	if err := rf.Truncate(reFillerSize); err != nil {
		_ = rf.Close()
		t.Fatal(err)
	}
	_ = rf.Close()
	_, verifyBytes, verr := ns.usageStatsLocked()
	if verr != nil {
		t.Fatal(verr)
	}
	if free := proto.NoteMaxTotalBytes - verifyBytes; free != targetFree {
		t.Fatalf("expected exact %d-byte free headroom before delete, got %d", targetFree, free)
	}
	planDoc, pcode := ns.getNote("plan.md", "")
	if pcode != "" {
		t.Fatalf("get plan.md failed: %q", pcode)
	}
	if _, dcode := ns.mutateNote(proto.NoteMutateRequest{
		Action:      "delete",
		Name:        "plan.md",
		ExpectedSHA: planDoc.SHA256,
	}); dcode != proto.FileErrorNoteQuota {
		t.Fatalf("delete with partially malformed .titles.json exceeding quota should return note_quota, got %q", dcode)
	}
	restoredPlan, rerr := os.ReadFile(filepath.Join(dir, "plan.md"))
	if rerr != nil || string(restoredPlan) != planDoc.Content {
		t.Fatalf("plan.md must be rolled back verbatim on disk after delete quota failure: err=%v len=%d", rerr, len(restoredPlan))
	}
	gotTitles, terr := os.ReadFile(titlesPath)
	if terr != nil || !bytes.Equal(gotTitles, partialBytes) {
		t.Fatalf(".titles.json must remain intact after rolled-back delete: err=%v", terr)
	}
	if _, err := os.Lstat(filepath.Join(dir, noteTitlesCorruptFile)); !os.IsNotExist(err) {
		t.Fatalf(".titles.json.corrupt must not be created when delete quota check fails: %v", err)
	}
	if trashEntries, err := os.ReadDir(ns.trashDir); err != nil || len(trashEntries) != 0 {
		t.Fatalf(".trash must have zero residue after delete rollback, got err=%v count=%d", err, len(trashEntries))
	}
}
