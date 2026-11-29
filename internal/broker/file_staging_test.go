package broker

import (
	"bytes"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/proto"
)

func exchangeFile(t *testing.T, conn net.Conn, ext string, declared int, payload []byte) proto.Control {
	t.Helper()
	imageControl(t, conn, proto.Control{Type: proto.ControlFileStage, FileExt: ext, Bytes: declared})
	if err := proto.WriteFrame(conn, proto.FrameFile, payload); err != nil {
		t.Fatalf("WriteFrame(FrameFile): %v", err)
	}
	frame, err := proto.ReadFrame(conn)
	if err != nil {
		t.Fatalf("ReadFrame: %v", err)
	}
	if frame.Type != proto.FrameControl {
		t.Fatalf("response frame type = 0x%02x, want control", byte(frame.Type))
	}
	got, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		t.Fatalf("DecodeControl: %v", err)
	}
	return got
}

func TestBrokerStagesArbitraryFilesWithStrictNamingAndMode(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	conn := dialImageBroker(t, startImageBroker(t, dir))
	defer conn.Close()

	cases := []struct {
		name    string
		ext     string
		payload []byte
	}{
		{"pdf", ".pdf", []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")},
		{"docx", ".docx", []byte("PK\x03\x04dummy-docx-zip")},
		{"tar_gz", ".tar.gz", []byte{0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02}},
		{"extensionless", "", []byte("all:\n\t@echo ok\n")},
		{"empty_txt", ".txt", []byte{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := exchangeFile(t, conn, tc.ext, len(tc.payload), tc.payload)
			if got.Type != proto.ControlFileStaged {
				t.Fatalf("got %+v, want file_staged", got)
			}
			wantBase := "file-" + got.ID + tc.ext
			if filepath.Dir(got.Path) != dir || filepath.Base(got.Path) != wantBase {
				t.Fatalf("unexpected path %q (want %q in %q)", got.Path, wantBase, dir)
			}
			info, err := os.Lstat(got.Path)
			if err != nil {
				t.Fatalf("lstat staged file: %v", err)
			}
			if info.Mode().Perm() != 0600 {
				t.Fatalf("staged file mode = %04o, want 0600", info.Mode().Perm())
			}
			raw, err := os.ReadFile(got.Path)
			if err != nil {
				t.Fatalf("read staged file: %v", err)
			}
			if !bytes.Equal(raw, tc.payload) {
				t.Fatalf("staged bytes mismatch: got %q want %q", raw, tc.payload)
			}
		})
	}
}

func TestBrokerFileStageRefusesBadControlsDisabledAndOversize(t *testing.T) {
	t.Parallel()
	t.Run("disabled_staging", func(t *testing.T) {
		conn := dialImageBroker(t, startImageBroker(t, ""))
		defer conn.Close()
		got := exchangeFile(t, conn, ".pdf", 4, []byte("test"))
		if got.Type != proto.ControlFileRefused || got.Code != proto.ImageRefusalImagesDisabled {
			t.Fatalf("disabled refusal = %+v", got)
		}
	})

	t.Run("oversize_declaration", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Chmod(dir, 0700); err != nil {
			t.Fatal(err)
		}
		conn := dialImageBroker(t, startImageBroker(t, dir))
		defer conn.Close()
		imageControl(t, conn, proto.Control{Type: proto.ControlFileStage, FileExt: ".bin", Bytes: proto.MaxFile + 1})
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			t.Fatalf("ReadFrame: %v", err)
		}
		got, err := proto.DecodeControl(frame.Payload)
		if err != nil || got.Type != proto.ControlFileRefused || got.Code != proto.ImageRefusalTooLarge {
			t.Fatalf("oversize refusal = %+v err=%v", got, err)
		}
	})

	for _, badExt := range []string{"../x", ".PDF", ".a/b", ".pdf;id", "pdf"} {
		t.Run("bad_ext_"+badExt, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.Chmod(dir, 0700); err != nil {
				t.Fatal(err)
			}
			conn := dialImageBroker(t, startImageBroker(t, dir))
			defer conn.Close()
			imageControl(t, conn, proto.Control{Type: proto.ControlFileStage, FileExt: badExt, Bytes: 3})
			frame, err := proto.ReadFrame(conn)
			if err != nil {
				t.Fatalf("ReadFrame: %v", err)
			}
			got, err := proto.DecodeControl(frame.Payload)
			if err != nil || got.Type != "error" || got.Code != "bad_control" {
				t.Fatalf("bad ext %q response = %+v err=%v", badExt, got, err)
			}
		})
	}
}

func TestFileStagerSharesTTLAndQuotaWithImages(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	stager, err := newImageStager(dir)
	if err != nil {
		t.Fatal(err)
	}
	stager.now = func() time.Time { return now }

	// An expired staged file and expired temp file are reaped; an unmanaged
	// file is accounted for but never deleted.
	oldFile := filepath.Join(dir, "file-"+strings.Repeat("a", 32)+".pdf")
	oldTmp := filepath.Join(dir, ".file-"+strings.Repeat("b", 32)+".tmp")
	unmanaged := filepath.Join(dir, "keep-me.txt")
	for _, path := range []string{oldFile, oldTmp, unmanaged} {
		if err := os.WriteFile(path, []byte("old"), 0600); err != nil {
			t.Fatal(err)
		}
		expired := now.Add(-imageTTL - time.Minute)
		if err := os.Chtimes(path, expired, expired); err != nil {
			t.Fatal(err)
		}
	}

	got := stager.stageFile(".md", []byte("# notes\n"))
	if got.Type != proto.ControlFileStaged {
		t.Fatalf("stageFile got %+v", got)
	}
	if _, err := os.Lstat(oldFile); !os.IsNotExist(err) {
		t.Fatalf("expired managed file was not reaped: err=%v", err)
	}
	if _, err := os.Lstat(oldTmp); !os.IsNotExist(err) {
		t.Fatalf("expired managed temp file was not reaped: err=%v", err)
	}
	if _, err := os.Lstat(unmanaged); err != nil {
		t.Fatalf("unmanaged file should not be removed: err=%v", err)
	}
}

func TestFileStagerQuotaEvictionAndWriteFailurePreservesLiveFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	stager, err := newImageStager(dir)
	if err != nil {
		t.Fatal(err)
	}
	stager.now = func() time.Time { return now }

	// Fill to imageFileLimit (64) with live managed files (oldest mtime first).
	var firstPath string
	for i := 0; i < imageFileLimit; i++ {
		ts := now.Add(time.Duration(i) * time.Second)
		stager.now = func() time.Time { return ts }
		res := stager.stageFile(".txt", []byte("doc"))
		if res.Type != proto.ControlFileStaged {
			t.Fatalf("stage %d failed: %+v", i, res)
		}
		if err := os.Chtimes(res.Path, ts, ts); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			firstPath = res.Path
		}
	}

	// A write failure must NOT evict any existing live staged file.
	origWrite := stager.writeFile
	stager.writeFile = func(*os.File, []byte) (int, error) { return 0, os.ErrPermission }
	stager.now = func() time.Time { return now.Add(2 * time.Minute) }
	if failed := stager.stageFile(".txt", []byte("fail")); failed.Type != proto.ControlFileRefused || failed.Code != proto.ImageRefusalIO {
		t.Fatalf("expected IO refusal on write error, got %+v", failed)
	}
	if _, err := os.Lstat(firstPath); err != nil {
		t.Fatalf("write failure evicted existing live staged file %q: %v", firstPath, err)
	}
	stager.writeFile = origWrite

	// A succeeding 65th file evicts the oldest live file and keeps total <= 64.
	if res := stager.stageFile(".pdf", []byte("%PDF-1.7")); res.Type != proto.ControlFileStaged {
		t.Fatalf("65th stage failed: %+v", res)
	}
	if _, err := os.Lstat(firstPath); !os.IsNotExist(err) {
		t.Fatalf("oldest live file was not evicted at file quota: err=%v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != imageFileLimit {
		t.Fatalf("staging dir count = %d, want %d", len(entries), imageFileLimit)
	}
}
