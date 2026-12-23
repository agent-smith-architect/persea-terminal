package broker

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func readBrokerFrames(t *testing.T, buf *bytes.Buffer) ([]proto.Control, []byte) {
	t.Helper()
	var ctrls []proto.Control
	var data []byte
	for buf.Len() > 0 {
		frame, err := proto.ReadFrame(buf)
		if err != nil {
			t.Fatalf("ReadFrame: %v", err)
		}
		switch frame.Type {
		case proto.FrameControl:
			ctrl, err := proto.DecodeControl(frame.Payload)
			if err != nil {
				t.Fatalf("DecodeControl: %v", err)
			}
			ctrls = append(ctrls, ctrl)
		case proto.FrameData:
			data = append(data, frame.Payload...)
		default:
			t.Fatalf("unexpected frame type 0x%02x", byte(frame.Type))
		}
	}
	return ctrls, data
}

func TestFileBrowserSecurityAndOperations(t *testing.T) {
	rootDir := t.TempDir()
	outsideDir := t.TempDir()

	// Create fixtures inside rootDir and one secret outside.
	subDir := filepath.Join(rootDir, "sub")
	if err := os.Mkdir(subDir, 0o700); err != nil {
		t.Fatal(err)
	}
	helloPath := filepath.Join(subDir, "hello.txt")
	if err := os.WriteFile(helloPath, []byte("line1\nline2\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Oversize file (>2048 preview limit, <4096 download limit) and huge file (>4096 download limit).
	bigPreviewPath := filepath.Join(rootDir, "big.txt")
	if err := os.WriteFile(bigPreviewPath, bytes.Repeat([]byte("a"), 3000), 0o600); err != nil {
		t.Fatal(err)
	}
	tooHugePath := filepath.Join(rootDir, "huge.bin")
	if err := os.WriteFile(tooHugePath, bytes.Repeat([]byte("z"), 5000), 0o600); err != nil {
		t.Fatal(err)
	}
	// Binary, PNG, SVG, and HTML files.
	binPath := filepath.Join(rootDir, "data.bin")
	if err := os.WriteFile(binPath, []byte{0x01, 0x00, 0x02, 0x03}, 0o600); err != nil {
		t.Fatal(err)
	}
	pngPath := filepath.Join(rootDir, "pic.png")
	pngBytes := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("fake-ihdr")...)
	if err := os.WriteFile(pngPath, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	svgPath := filepath.Join(rootDir, "vector.svg")
	if err := os.WriteFile(svgPath, []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), 0o600); err != nil {
		t.Fatal(err)
	}
	htmlPath := filepath.Join(rootDir, "page.html")
	if err := os.WriteFile(htmlPath, []byte(`<!doctype html><script>alert(1)</script>`), 0o600); err != nil {
		t.Fatal(err)
	}
	// Secret outside root + symlink inside root pointing to it.
	secretPath := filepath.Join(outsideDir, "secret.txt")
	if err := os.WriteFile(secretPath, []byte("TOP_SECRET"), 0o600); err != nil {
		t.Fatal(err)
	}
	escapeLink := filepath.Join(rootDir, "escape.txt")
	if err := os.Symlink(secretPath, escapeLink); err != nil {
		t.Fatal(err)
	}
	// Inside-root symlink is allowed because os.OpenRoot confines it inside rootDir.
	okLink := filepath.Join(rootDir, "ok-link.txt")
	if err := os.Symlink("sub/hello.txt", okLink); err != nil {
		t.Fatal(err)
	}
	// Named FIFO inside root must be rejected immediately without blocking.
	fifoPath := filepath.Join(rootDir, "pipe.fifo")
	if err := syscall.Mkfifo(fifoPath, 0o600); err != nil {
		t.Fatal(err)
	}

	// Disabled server refuses cleanly.
	disabledSrv := &Server{}
	{
		var buf bytes.Buffer
		disabledSrv.fileRoots(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRoots})
		ctrls, _ := readBrokerFrames(t, &buf)
		if len(ctrls) != 1 || ctrls[0].Type != proto.ControlFileError || ctrls[0].Code != proto.FileErrorDisabled {
			t.Fatalf("disabled fileRoots = %+v", ctrls)
		}
	}

	fb := newFileBrowser(&config.FileBrowser{
		Enabled:          true,
		Roots:            []config.FileBrowserRoot{{Label: "work", Path: rootDir}},
		MaxPreviewBytes:  2048,
		MaxDownloadBytes: 4096,
		MaxEntries:       50,
	})
	defer func() { _ = fb.Close() }()
	srv := &Server{files: fb}

	// 1. Roots
	{
		var buf bytes.Buffer
		srv.fileRoots(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRoots})
		ctrls, _ := readBrokerFrames(t, &buf)
		if len(ctrls) != 1 || ctrls[0].Type != proto.ControlFileRootsResult || len(ctrls[0].FileRoots) != 1 || ctrls[0].FileRoots[0].Path != rootDir || ctrls[0].HomeDir != "" {
			t.Fatalf("fileRoots = %+v", ctrls)
		}
	}

	// 2. Traversal, outside root, symlink escape, and FIFO must all fail safely.
	for _, tc := range []struct {
		name string
		path string
		code string
	}{
		{"dotdot", rootDir + "/../etc/passwd", proto.FileErrorInvalidPath},
		{"relative", "sub/hello.txt", proto.FileErrorInvalidPath},
		{"outside", secretPath, proto.FileErrorOutsideRoots},
		{"symlink_escape", escapeLink, proto.FileErrorOutsideRoots},
		{"fifo", fifoPath, proto.FileErrorNotAFile},
	} {
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: tc.path})
		ctrls, data := readBrokerFrames(t, &buf)
		if len(data) != 0 || len(ctrls) != 1 || ctrls[0].Type != proto.ControlFileError || ctrls[0].Code != tc.code {
			t.Fatalf("%s: got ctrls=%+v data=%q, want code=%s", tc.name, ctrls, string(data), tc.code)
		}
	}

	// 3. Regular text read + inside-root symlink read.
	for _, p := range []string{helloPath, okLink} {
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: p})
		ctrls, data := readBrokerFrames(t, &buf)
		if len(ctrls) != 2 || ctrls[0].Type != proto.ControlFileReadMeta || ctrls[1].Type != proto.ControlFileReadDone {
			t.Fatalf("read %s ctrls=%+v", p, ctrls)
		}
		if ctrls[0].IsBinary || ctrls[0].Truncated || ctrls[0].SniffedMIME != "" || string(data) != "line1\nline2\n" {
			t.Fatalf("read %s meta=%+v data=%q", p, ctrls[0], string(data))
		}
	}

	// 4. Oversize preview truncates; download succeeds within download cap and fails above it.
	{
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: bigPreviewPath})
		ctrls, data := readBrokerFrames(t, &buf)
		if len(ctrls) != 2 || !ctrls[0].Truncated || ctrls[0].TotalBytes != 3000 || len(data) != 2048 {
			t.Fatalf("preview truncate got meta=%+v len=%d", ctrls[0], len(data))
		}
	}
	{
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: bigPreviewPath, Download: true})
		ctrls, data := readBrokerFrames(t, &buf)
		if len(ctrls) != 2 || ctrls[0].Truncated || len(data) != 3000 {
			t.Fatalf("download bigPreview got meta=%+v len=%d", ctrls[0], len(data))
		}
	}
	{
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: tooHugePath, Download: true})
		ctrls, data := readBrokerFrames(t, &buf)
		if len(data) != 0 || len(ctrls) != 1 || ctrls[0].Code != proto.FileErrorTooLarge {
			t.Fatalf("download tooHuge got ctrls=%+v len=%d", ctrls, len(data))
		}
	}

	// 5. Binary, PNG inline image, and SVG/HTML must NEVER sniff as inline image/HTML.
	{
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: binPath})
		ctrls, _ := readBrokerFrames(t, &buf)
		if !ctrls[0].IsBinary || ctrls[0].SniffedMIME != "" {
			t.Fatalf("binary meta=%+v", ctrls[0])
		}
	}
	{
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: pngPath})
		ctrls, data := readBrokerFrames(t, &buf)
		if ctrls[0].SniffedMIME != "image/png" || !bytes.Equal(data, pngBytes) {
			t.Fatalf("png meta=%+v len=%d", ctrls[0], len(data))
		}
	}
	for _, unsafePath := range []string{svgPath, htmlPath} {
		var buf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: unsafePath})
		ctrls, _ := readBrokerFrames(t, &buf)
		if ctrls[0].SniffedMIME != "" {
			t.Fatalf("%s must never sniff an inline MIME, got %q", unsafePath, ctrls[0].SniffedMIME)
		}
	}

	// 6. Directory listing: dirs first, escaping symlink classified as "other".
	{
		var buf bytes.Buffer
		srv.fileList(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileList, FilePath: rootDir})
		ctrls, data := readBrokerFrames(t, &buf)
		if len(ctrls) != 1 || ctrls[0].Type != proto.ControlFileListDone {
			t.Fatalf("fileList ctrls=%+v", ctrls)
		}
		var payload proto.FileListPayload
		if err := json.Unmarshal(data, &payload); err != nil {
			t.Fatalf("unmarshal list: %v", err)
		}
		if payload.ParentPath != "" || len(payload.Entries) == 0 || payload.Entries[0].Name != "sub" || payload.Entries[0].Kind != "dir" {
			t.Fatalf("unexpected list payload: %+v", payload)
		}
		kinds := map[string]string{}
		for _, e := range payload.Entries {
			kinds[e.Name] = e.Kind
		}
		if kinds["escape.txt"] != "other" || kinds["ok-link.txt"] != "file" || kinds["pipe.fifo"] != "other" {
			t.Fatalf("unexpected entry kinds: %+v", kinds)
		}
	}

	// 7. AVIF compatible-brand sniff (mif1 major + avif compatible brand) & offset>0 never sniffs inline media.
	{
		avifBytes := []byte{
			0, 0, 0, 24, 'f', 't', 'y', 'p',
			'm', 'i', 'f', '1', 0, 0, 0, 0,
			'm', 'i', 'a', 'f', 'a', 'v', 'i', 'f',
		}
		avifPath := filepath.Join(rootDir, "compat.avif")
		if err := os.WriteFile(avifPath, avifBytes, 0o600); err != nil {
			t.Fatal(err)
		}
		var statBuf bytes.Buffer
		srv.fileStat(&lockedWriter{w: &statBuf}, proto.Control{Type: proto.ControlFileStat, FilePath: avifPath})
		statCtrls, _ := readBrokerFrames(t, &statBuf)
		if statCtrls[0].FileStat.SniffedMIME != "image/avif" || statCtrls[0].FileStat.MaxDownloadBytes != 4096 {
			t.Fatalf("expected compatible-brand image/avif + max_download_bytes=4096, got %+v", statCtrls[0].FileStat)
		}

		// A file containing %PDF- at offset 5 must NOT sniff application/pdf when read from offset=5.
		embeddedPDF := filepath.Join(rootDir, "suffix.bin")
		if err := os.WriteFile(embeddedPDF, []byte("hello%PDF-1.4\n%%EOF\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		var readBuf bytes.Buffer
		srv.fileRead(&lockedWriter{w: &readBuf}, proto.Control{Type: proto.ControlFileRead, FilePath: embeddedPDF, Offset: 5})
		readCtrls, _ := readBrokerFrames(t, &readBuf)
		if readCtrls[0].SniffedMIME != "" {
			t.Fatalf("offset>0 read must never sniff whole-document media MIME, got %q", readCtrls[0].SniffedMIME)
		}
	}
}

func TestBrokerFileBrowserMediaCapRespectsSmallerDownloadLimit(t *testing.T) {
	rootDir := t.TempDir()
	pdfPath := filepath.Join(rootDir, "over.pdf")
	pdfBytes := append([]byte("%PDF-1.4\n"), bytes.Repeat([]byte("A"), 1500)...)
	if err := os.WriteFile(pdfPath, pdfBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	fb := newFileBrowser(&config.FileBrowser{
		Enabled:          true,
		Roots:            []config.FileBrowserRoot{{Label: "work", Path: rootDir}},
		MaxPreviewBytes:  2048,
		MaxDownloadBytes: 1024,
		MaxEntries:       50,
	})
	defer fb.Close()
	srv := &Server{files: fb}

	var buf bytes.Buffer
	srv.fileRead(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRead, FilePath: pdfPath})
	ctrls, data := readBrokerFrames(t, &buf)
	if !ctrls[0].Truncated || len(data) != 1024 {
		t.Fatalf("expected PDF > smaller download cap (1024) to truncate at 1024, got truncated=%v len=%d", ctrls[0].Truncated, len(data))
	}
}

func TestBrokerFileRootsHomeDirDisclosure(t *testing.T) {
	base := t.TempDir()
	homeEqual := filepath.Join(base, "home-equal")
	homeParent := filepath.Join(base, "home-parent")
	rootInsideHome := filepath.Join(homeParent, "projects")
	rootParent := filepath.Join(base, "root-parent")
	homeInsideRoot := filepath.Join(rootParent, "alice")
	unrelatedHome := filepath.Join(base, "unrelated")
	symlinkHome := filepath.Join(base, "symlink-home")
	for _, d := range []string{homeEqual, rootInsideHome, homeInsideRoot, unrelatedHome} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(homeEqual, symlinkHome); err != nil {
		t.Fatal(err)
	}
	realHomeEqual, err := filepath.EvalSymlinks(homeEqual)
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name     string
		rootPath string
		home     string
		mode     string
		want     string
	}{
		{"equal_legacy_omits", homeEqual, homeEqual, "", ""},
		{"equal_with_cap", homeEqual, homeEqual, proto.BrokerCapabilityFileHome, homeEqual},
		{"home_inside_root", rootParent, homeInsideRoot, proto.BrokerCapabilityFileHome, homeInsideRoot},
		{"home_contains_root", rootInsideHome, homeParent, proto.BrokerCapabilityFileHome, homeParent},
		{"separate_home_omitted", homeEqual, unrelatedHome, proto.BrokerCapabilityFileHome, ""},
		{"root_slash_omitted", homeEqual, "/", proto.BrokerCapabilityFileHome, ""},
		{"symlink_home_resolved", realHomeEqual, symlinkHome, proto.BrokerCapabilityFileHome, realHomeEqual},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fb := newFileBrowser(&config.FileBrowser{
				Enabled: true,
				Roots:   []config.FileBrowserRoot{{Label: "r", Path: tc.rootPath}},
			})
			defer fb.Close()
			fb.homeDirOverride = tc.home
			srv := &Server{files: fb}

			var buf bytes.Buffer
			srv.fileRoots(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileRoots, Mode: tc.mode})
			ctrls, _ := readBrokerFrames(t, &buf)
			if len(ctrls) != 1 || ctrls[0].Type != proto.ControlFileRootsResult {
				t.Fatalf("unexpected ctrls=%+v", ctrls)
			}
			if ctrls[0].HomeDir != tc.want {
				t.Fatalf("HomeDir = %q, want %q", ctrls[0].HomeDir, tc.want)
			}
		})
	}

	// ~/ paths must still be rejected by fileStat (absolute-only contract).
	fb := newFileBrowser(&config.FileBrowser{
		Enabled: true,
		Roots:   []config.FileBrowserRoot{{Label: "r", Path: homeEqual}},
	})
	defer fb.Close()
	srv := &Server{files: fb}
	var buf bytes.Buffer
	srv.fileStat(&lockedWriter{w: &buf}, proto.Control{Type: proto.ControlFileStat, FilePath: "~/notes.md"})
	ctrls, _ := readBrokerFrames(t, &buf)
	if len(ctrls) != 1 || ctrls[0].Type != proto.ControlFileError || ctrls[0].Code != proto.FileErrorInvalidPath {
		t.Fatalf("tilde stat = %+v, want invalid_path", ctrls)
	}
}
