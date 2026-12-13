package broker

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"persea-terminal/internal/proto"
)

func makeTestPNG(t *testing.T, w, h int, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

func makeSyntheticVP8XWebP(w, h uint32) []byte {
	// 30-byte minimal RIFF/WEBP/VP8X header carrying (w-1), (h-1).
	b := make([]byte, 30)
	copy(b[0:4], "RIFF")
	binary.LittleEndian.PutUint32(b[4:8], 22)
	copy(b[8:12], "WEBP")
	copy(b[12:16], "VP8X")
	binary.LittleEndian.PutUint32(b[16:20], 10)
	wm := w - 1
	hm := h - 1
	b[24], b[25], b[26] = byte(wm), byte(wm>>8), byte(wm>>16)
	b[27], b[28], b[29] = byte(hm), byte(hm>>8), byte(hm>>16)
	return b
}

func TestNoteImageDimensionValidationRejectsBombsAndChecksWebP(t *testing.T) {
	smallPNG := makeTestPNG(t, 4, 3, color.RGBA{R: 10, G: 20, B: 30, A: 255})
	if !proto.ValidNoteImageDimensions("image/png", smallPNG) {
		t.Fatal("expected valid small PNG to pass")
	}
	// Craft a valid-looking PNG IHDR claiming 10000x10000 (100 MP > 50 MP cap).
	bombPNG := append([]byte(nil), smallPNG...)
	binary.BigEndian.PutUint32(bombPNG[16:20], 10000)
	binary.BigEndian.PutUint32(bombPNG[20:24], 10000)
	if proto.ValidNoteImageDimensions("image/png", bombPNG) {
		t.Fatal("expected 100 MP PNG image bomb to be rejected")
	}

	okWebP := makeSyntheticVP8XWebP(1920, 1080)
	if !proto.ValidNoteImageDimensions("image/webp", okWebP) {
		t.Fatal("expected 1920x1080 VP8X WebP to pass")
	}
	bombWebP := makeSyntheticVP8XWebP(16000, 16000)
	if proto.ValidNoteImageDimensions("image/webp", bombWebP) {
		t.Fatal("expected 256 MP VP8X WebP bomb to be rejected")
	}

	// Craft a GIF89a with a tiny 1x1 logical screen canvas BUT a 16000x16000 image descriptor frame!
	gifBomb := []byte{
		'G', 'I', 'F', '8', '9', 'a',
		1, 0, 1, 0, // 1x1 logical screen
		0x00, 0, 0, // no GCT
		0x2c,       // Image Descriptor
		0, 0, 0, 0, // left=0, top=0
		0x80, 0x3e, // fw = 16000 (0x3e80)
		0x80, 0x3e, // fh = 16000
		0x00,       // no LCT
		2, 0,       // min LZW size + block terminator
		0x3b,       // trailer
	}
	if proto.ValidNoteImageDimensions("image/gif", gifBomb) {
		t.Fatal("expected 1x1 canvas GIF carrying 16000x16000 frame bomb to be rejected")
	}
}

func TestNoteAssetPutDedupeRepairAndOrphanGC(t *testing.T) {
	dir, ns, now := setupTestNoteStore(t)
	ns.lastPrune = time.Time{}

	pngA := makeTestPNG(t, 3, 2, color.RGBA{R: 255, G: 0, B: 0, A: 255})
	pngB := makeTestPNG(t, 3, 2, color.RGBA{R: 0, G: 255, B: 0, A: 255})
	pngC := makeTestPNG(t, 3, 2, color.RGBA{R: 0, G: 0, B: 255, A: 255})
	pngD := makeTestPNG(t, 3, 2, color.RGBA{R: 255, G: 255, B: 0, A: 255})
	pngE := makeTestPNG(t, 3, 2, color.RGBA{R: 0, G: 255, B: 255, A: 255})

	// 1. First upload creates file; second upload deduplicates and refreshes mtime.
	resA1, code := ns.putNoteAsset("image/png", pngA)
	if code != "" || resA1 == nil || resA1.Deduplicated {
		t.Fatalf("putNoteAsset A1: res=%+v code=%q", resA1, code)
	}
	if !proto.ValidNoteAssetName(resA1.Name) || resA1.RelPath != "assets/"+resA1.Name {
		t.Fatalf("unexpected asset naming: %+v", resA1)
	}
	// Backdate mtime by 3 days then re-upload identical bytes -> mtime refreshes!
	oldTime := now.Add(-3 * 24 * time.Hour)
	if err := os.Chtimes(resA1.Path, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	resA2, code := ns.putNoteAsset("image/png", pngA)
	if code != "" || resA2 == nil || !resA2.Deduplicated || resA2.Name != resA1.Name {
		t.Fatalf("putNoteAsset A2 dedupe: res=%+v code=%q", resA2, code)
	}
	infoA, err := os.Stat(resA1.Path)
	if err != nil {
		t.Fatal(err)
	}
	if infoA.ModTime().Before(now.Add(-time.Minute)) {
		t.Fatalf("dedupe hit did not refresh mtime: got %v want near %v", infoA.ModTime(), *now)
	}

	// 2. Corrupt file on disk -> re-uploading identical bytes detects corruption and atomically repairs it!
	if err := os.WriteFile(resA1.Path, bytes.Repeat([]byte("X"), len(pngA)), 0600); err != nil {
		t.Fatal(err)
	}
	resA3, code := ns.putNoteAsset("image/png", pngA)
	if code != "" || resA3 == nil || resA3.Deduplicated {
		t.Fatalf("expected corrupt file repair (Deduplicated=false), got res=%+v code=%q", resA3, code)
	}
	repaired, err := os.ReadFile(resA1.Path)
	if err != nil || !bytes.Equal(repaired, pngA) {
		t.Fatalf("repaired bytes mismatch: err=%v len=%d", err, len(repaired))
	}

	// 3. Upload B (referenced via assets/<name>), C (referenced via absolute path),
	//    D (referenced only in .trash), E (unreferenced).
	resB, _ := ns.putNoteAsset("image/png", pngB)
	resC, _ := ns.putNoteAsset("image/png", pngC)
	resD, _ := ns.putNoteAsset("image/png", pngD)
	resE, _ := ns.putNoteAsset("image/png", pngE)

	if _, code := ns.putNote("live.md", "create", "", []byte("![b](assets/"+resB.Name+")\n"+resC.Path+"\n")); code != "" {
		t.Fatalf("put live.md: %q", code)
	}
	trashPut, code := ns.putNote("to-trash.md", "create", "", []byte("![d](assets/"+resD.Name+")\n"))
	if code != "" || trashPut.Document == nil {
		t.Fatalf("put to-trash.md: %q", code)
	}
	if _, code := ns.mutateNote(proto.NoteMutateRequest{Action: "delete", Name: "to-trash.md", ExpectedSHA: trashPut.Document.SHA256}); code != "" {
		t.Fatalf("delete to-trash.md: %q", code)
	}

	// Plant a non-matching custom file and an old .tmp-* file in assets/.
	customFile := filepath.Join(dir, "assets", "keep-custom.txt")
	if err := os.WriteFile(customFile, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	staleTmp := filepath.Join(dir, "assets", ".tmp-deadbeef")
	if err := os.WriteFile(staleTmp, []byte("partial"), 0600); err != nil {
		t.Fatal(err)
	}

	// Age all asset files & staleTmp by 5 days (within 7d grace): E must survive, staleTmp must be pruned.
	// First GC scan records A and E in `.assets-gc.json` with firstSeen = *now.
	fiveDaysAgo := now.Add(-5 * 24 * time.Hour)
	for _, p := range []string{resA1.Path, resB.Path, resC.Path, resD.Path, resE.Path, customFile, staleTmp} {
		if err := os.Chtimes(p, fiveDaysAgo, fiveDaysAgo); err != nil {
			t.Fatal(err)
		}
	}
	*now = now.Add(25 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()
	if _, err := os.Stat(staleTmp); !os.IsNotExist(err) {
		t.Fatal("expected stale .tmp-* in assets/ to be pruned")
	}
	if _, err := os.Stat(resE.Path); err != nil {
		t.Fatalf("expected unreferenced asset on first GC sighting to survive: %v", err)
	}

	// Advance clock by 5 days (< 7d since firstSeen): A and E MUST STILL SURVIVE (grace starts from first-seen-unused!).
	*now = now.Add(5 * 24 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()
	for _, stillGrace := range []string{resA1.Path, resE.Path} {
		if _, err := os.Stat(stillGrace); err != nil {
			t.Fatalf("expected asset %s to survive until 7d after first-seen-unused: %v", stillGrace, err)
		}
	}

	// Advance clock by 3 more days (>= 7d since firstSeen AND mtime): A and E deleted;
	// B (rel ref), C (abs ref), D (trash ref), and customFile MUST survive!
	*now = now.Add(3 * 24 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()
	for _, shouldDelete := range []string{resA1.Path, resE.Path} {
		if _, err := os.Stat(shouldDelete); !os.IsNotExist(err) {
			t.Fatalf("expected orphan %s to be pruned after 7d from first-seen-unused", shouldDelete)
		}
	}
	for _, shouldKeep := range []string{resB.Path, resC.Path, resD.Path, customFile} {
		if _, err := os.Stat(shouldKeep); err != nil {
			t.Fatalf("expected referenced/non-asset file %s to survive GC: %v", shouldKeep, err)
		}
	}
}

func TestNoteAssetOrphanGCFailsClosedAndScansLargeNotes(t *testing.T) {
	dir, ns, now := setupTestNoteStore(t)
	ns.lastPrune = time.Time{}

	pngLarge := makeTestPNG(t, 2, 2, color.RGBA{R: 11, G: 22, B: 33, A: 255})
	pngFailClosed := makeTestPNG(t, 2, 2, color.RGBA{R: 44, G: 55, B: 66, A: 255})
	resLarge, _ := ns.putNoteAsset("image/png", pngLarge)
	resFail, _ := ns.putNoteAsset("image/png", pngFailClosed)

	// 1. Agent-grown note > 1 MiB referencing resLarge near the very end MUST protect resLarge!
	bigBody := bytes.Repeat([]byte("a"), proto.NoteMaxBytes+128*1024)
	bigBody = append(bigBody, []byte("\n![tail](assets/"+resLarge.Name+")\n")...)
	if err := os.WriteFile(filepath.Join(dir, "huge-agent.md"), bigBody, 0600); err != nil {
		t.Fatal(err)
	}
	old := now.Add(-15 * 24 * time.Hour)
	_ = os.Chtimes(resLarge.Path, old, old)
	_ = os.Chtimes(resFail.Path, old, old)

	// First scan marks resFail as orphan (resLarge is found via streaming scan!).
	*now = now.Add(25 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()

	// 2. Plant an unreadable note (0000) before advancing past 7 days: GC MUST fail closed and keep resFail!
	unreadableNote := filepath.Join(dir, "locked.md")
	if err := os.WriteFile(unreadableNote, []byte("secret"), 0000); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(unreadableNote, 0600)

	*now = now.Add(10 * 24 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()
	if _, err := os.Stat(resLarge.Path); err != nil {
		t.Fatalf("streaming GC must preserve asset referenced in >1 MiB note: %v", err)
	}
	if _, err := os.Stat(resFail.Path); err != nil {
		t.Fatalf("fail-closed GC must NOT delete assets when a note is unreadable: %v", err)
	}

	// Restore readability -> resFail is pruned cleanly while resLarge (>1 MiB ref) STILL survives!
	if err := os.Chmod(unreadableNote, 0600); err != nil {
		t.Fatal(err)
	}
	*now = now.Add(25 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()
	if _, err := os.Stat(resLarge.Path); err != nil {
		t.Fatalf("streaming GC must keep asset referenced in >1 MiB note after cleanup: %v", err)
	}
	if _, err := os.Stat(resFail.Path); !os.IsNotExist(err) {
		t.Fatal("expected unreferenced asset to be pruned once all notes are readable")
	}
}

func TestNoteAssetPutNoteDefersOrphanGCAndRepairChecksQuota(t *testing.T) {
	_, ns, now := setupTestNoteStore(t)

	// P2-4: Upload an asset, let it become an orphan past the 7-day grace window,
	// then restore its reference in a putNote() call whose daily prune cadence is
	// due. Orphan GC MUST run AFTER putNote publishes so the asset survives!
	png := makeTestPNG(t, 4, 4, color.RGBA{R: 10, G: 20, B: 30, A: 255})
	uploaded, code := ns.putNoteAsset("image/png", png)
	if code != "" || uploaded == nil {
		t.Fatalf("upload failed: %q", code)
	}
	old := now.Add(-10 * 24 * time.Hour)
	_ = os.Chtimes(uploaded.Path, old, old)

	// First prune marks it first-seen-unused.
	*now = now.Add(25 * time.Hour)
	ns.mu.Lock()
	ns.maybePruneLocked()
	ns.mu.Unlock()

	// Advance past 7-day grace + 24h prune cadence so the NEXT prune WOULD delete it.
	*now = now.Add(9 * 24 * time.Hour)
	// Now commit a note that re-references the asset!
	putRes, pcode := ns.putNote("recovered.md", "create", "", []byte("Restored: ![img]("+uploaded.RelPath+")\n"))
	if pcode != "" || putRes == nil || putRes.Document == nil {
		t.Fatalf("putNote failed: %q", pcode)
	}
	if _, err := os.Stat(uploaded.Path); err != nil {
		t.Fatalf("asset re-referenced by incoming putNote must NOT be pruned before publish: %v", err)
	}

	// P2-8: Repairing a smaller corrupt asset into a larger valid asset must
	// enforce positive byte growth against NoteAssetMaxTotalBytes.
	largePNG := append(append([]byte(nil), png...), bytes.Repeat([]byte{0x00}, 64*1024)...)
	res2, code := ns.putNoteAsset("image/png", largePNG)
	if code != "" || res2 == nil {
		t.Fatalf("upload largePNG failed: %q", code)
	}
	// Corrupt res2 on disk by truncating it to 16 bytes.
	if err := os.WriteFile(res2.Path, []byte("corrupt-16-bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	// Plant a valid-named filler asset so total asset bytes are 1024 bytes below cap.
	_, curAssetBytes, err := ns.assetUsageLocked()
	if err != nil {
		t.Fatal(err)
	}
	fillerName := "0123456789abcdef0123456789abcdef.png"
	fillerPath := filepath.Join(ns.assetsDir, fillerName)
	fillerSize := proto.NoteAssetMaxTotalBytes - curAssetBytes - 1024
	if fillerSize > 0 {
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
	if _, rcode := ns.putNoteAsset("image/png", largePNG); rcode != proto.FileErrorNoteQuota {
		t.Fatalf("expected FileErrorNoteQuota when corrupt asset repair exceeds cap, got %q", rcode)
	}
}
