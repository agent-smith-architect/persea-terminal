package broker

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	fileReadChunkBytes      = 32 * 1024
	fileListMaxJSON         = 4 << 20
	fileSniffBytes          = 8 * 1024
	fileStatSniffBytes      = 512
	fileInlineMediaMaxBytes = 25 << 20
	fileListTransferTimeout = 10 * time.Second
	fileReadTransferTimeout = 2 * time.Minute
	fileDetectTimeout       = 3 * time.Second
)

type browserRoot struct {
	label string
	path  string
	root  *os.Root
}

// fileBrowser serves read-only, root-confined file metadata, directory
// listings, and bounded file reads under the broker's own Unix UID.
// Containment is kernel-enforced via Go's os.Root (openat2 RESOLVE_IN_ROOT on
// Linux) plus O_NONBLOCK and fd fstat checks so symlinks cannot escape roots
// and FIFOs/devices cannot hang or leak.
type fileBrowser struct {
	mu               sync.Mutex
	roots            []*browserRoot
	maxPreviewBytes  int64
	maxDownloadBytes int64
	maxEntries       int
	magika           *magikaDetector
	homeDirOverride  string
}

func newFileBrowser(cfg *config.FileBrowser) *fileBrowser {
	if cfg == nil || !cfg.Enabled || len(cfg.Roots) == 0 {
		return nil
	}
	maxPreview := cfg.MaxPreviewBytes
	if maxPreview <= 0 {
		maxPreview = config.DefaultFileBrowserMaxPreviewBytes
	}
	maxDownload := cfg.MaxDownloadBytes
	if maxDownload <= 0 {
		maxDownload = config.DefaultFileBrowserMaxDownloadBytes
	}
	maxEntries := cfg.MaxEntries
	if maxEntries <= 0 {
		maxEntries = config.DefaultFileBrowserMaxEntries
	}
	roots := make([]*browserRoot, 0, len(cfg.Roots))
	for _, r := range cfg.Roots {
		cleaned := filepath.Clean(r.Path)
		opened, _ := os.OpenRoot(cleaned)
		roots = append(roots, &browserRoot{
			label: r.Label,
			path:  cleaned,
			root:  opened,
		})
	}
	return &fileBrowser{
		roots:            roots,
		maxPreviewBytes:  maxPreview,
		maxDownloadBytes: maxDownload,
		maxEntries:       maxEntries,
		magika:           newMagikaDetector(cfg.MagikaBin),
	}
}

func (fb *fileBrowser) Close() error {
	if fb == nil {
		return nil
	}
	fb.mu.Lock()
	defer fb.mu.Unlock()
	var errs []error
	for _, r := range fb.roots {
		if r.root != nil {
			if err := r.root.Close(); err != nil {
				errs = append(errs, err)
			}
			r.root = nil
		}
	}
	return errors.Join(errs...)
}

func (fb *fileBrowser) listRoots() []proto.FileRootInfo {
	if fb == nil {
		return nil
	}
	out := make([]proto.FileRootInfo, 0, len(fb.roots))
	for _, r := range fb.roots {
		out = append(out, proto.FileRootInfo{Label: r.label, Path: r.path})
	}
	return out
}

func pathMatchesFileRoots(candidate string, roots []*browserRoot) bool {
	if candidate == "" || candidate == "/" || !strings.HasPrefix(candidate, "/") {
		return false
	}
	for _, r := range roots {
		if r.path == "" || r.path == "/" {
			continue
		}
		if candidate == r.path || strings.HasPrefix(candidate, r.path+"/") || strings.HasPrefix(r.path, candidate+"/") {
			return true
		}
	}
	return false
}

// homeDirForClient returns the broker UID's home directory ONLY when it
// coincides with, sits inside, or contains at least one configured file-browser
// root (so `~/...` links can expand cleanly without disclosing unrelated home
// paths). Never returns "/".
func (fb *fileBrowser) homeDirForClient(uid uint32) string {
	if fb == nil || len(fb.roots) == 0 {
		return ""
	}
	home := fb.homeDirOverride
	if home == "" {
		home = homeDirForUID(uid)
	}
	if home == "" || !filepath.IsAbs(home) {
		return ""
	}
	clean := filepath.Clean(home)
	if clean == "/" {
		return ""
	}
	if pathMatchesFileRoots(clean, fb.roots) {
		return clean
	}
	if resolved, err := filepath.EvalSymlinks(clean); err == nil && filepath.IsAbs(resolved) {
		cleanResolved := filepath.Clean(resolved)
		if cleanResolved != "/" && pathMatchesFileRoots(cleanResolved, fb.roots) {
			return cleanResolved
		}
	}
	return ""
}

func validateRequestedFilePath(raw string) (string, bool) {
	if raw == "" || len(raw) > 4096 || !utf8.ValidString(raw) {
		return "", false
	}
	for _, ch := range raw {
		if ch < 0x20 || ch == 0x7f {
			return "", false
		}
	}
	if !strings.HasPrefix(raw, "/") {
		return "", false
	}
	for _, seg := range strings.Split(raw, "/") {
		if seg == ".." {
			return "", false
		}
	}
	cleaned := path.Clean(raw)
	if !strings.HasPrefix(cleaned, "/") || cleaned == "/" {
		return "", false
	}
	return cleaned, true
}

// resolveRoot maps a validated absolute path to its longest-prefix configured
// root and root-relative path ("." for the root itself).
func (fb *fileBrowser) resolveRoot(absPath string) (*browserRoot, string, bool) {
	var best *browserRoot
	for _, r := range fb.roots {
		if absPath == r.path || strings.HasPrefix(absPath, r.path+"/") {
			if best == nil || len(r.path) > len(best.path) {
				best = r
			}
		}
	}
	if best == nil {
		return nil, "", false
	}
	if absPath == best.path {
		return best, ".", true
	}
	rel := strings.TrimPrefix(absPath, best.path+"/")
	if rel == "" || strings.HasPrefix(rel, "/") {
		return nil, "", false
	}
	return best, rel, true
}

func (fb *fileBrowser) rootHandle(r *browserRoot) (*os.Root, string) {
	fb.mu.Lock()
	defer fb.mu.Unlock()
	if r.root != nil {
		return r.root, ""
	}
	opened, err := os.OpenRoot(r.path)
	if err != nil {
		return nil, mapFileOpenError(err)
	}
	r.root = opened
	return opened, ""
}

func mapFileOpenError(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ENOTDIR) {
		return proto.FileErrorNotFound
	}
	if errors.Is(err, os.ErrPermission) || errors.Is(err, syscall.EACCES) || errors.Is(err, syscall.EPERM) {
		return proto.FileErrorPermissionDenied
	}
	// os.Root returns an error whose text mentions escaping the root when a
	// symlink or traversal crosses outside the root boundary.
	if strings.Contains(strings.ToLower(err.Error()), "escapes") || errors.Is(err, syscall.EXDEV) || errors.Is(err, syscall.ELOOP) {
		return proto.FileErrorOutsideRoots
	}
	return proto.FileErrorIO
}

func openConfined(root *os.Root, rel string) (*os.File, os.FileInfo, string) {
	f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, mapFileOpenError(err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, mapFileOpenError(err)
	}
	if !info.Mode().IsRegular() && !info.IsDir() {
		_ = f.Close()
		return nil, nil, proto.FileErrorNotAFile
	}
	return f, info, ""
}

func isAVIFFtyp(sample []byte) bool {
	if len(sample) < 16 || !bytes.Equal(sample[4:8], []byte("ftyp")) {
		return false
	}
	boxSize := binary.BigEndian.Uint32(sample[:4])
	if boxSize < 16 {
		return false
	}
	end := len(sample)
	if int64(boxSize) < int64(end) {
		end = int(boxSize)
	}
	if bytes.Equal(sample[8:12], []byte("avif")) || bytes.Equal(sample[8:12], []byte("avis")) {
		return true
	}
	for off := 16; off+4 <= end; off += 4 {
		if bytes.Equal(sample[off:off+4], []byte("avif")) || bytes.Equal(sample[off:off+4], []byte("avis")) {
			return true
		}
	}
	return false
}

func sniffInlineMediaMIME(sample []byte) string {
	switch {
	case len(sample) >= 8 && bytes.Equal(sample[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return "image/png"
	case len(sample) >= 3 && sample[0] == 0xff && sample[1] == 0xd8 && sample[2] == 0xff:
		return "image/jpeg"
	case len(sample) >= 6 && (bytes.Equal(sample[:6], []byte("GIF87a")) || bytes.Equal(sample[:6], []byte("GIF89a"))):
		return "image/gif"
	case len(sample) >= 12 && bytes.Equal(sample[:4], []byte("RIFF")) && bytes.Equal(sample[8:12], []byte("WEBP")):
		return "image/webp"
	case len(sample) >= 14 && sample[0] == 'B' && sample[1] == 'M' && sample[6] == 0 && sample[7] == 0 && sample[8] == 0 && sample[9] == 0:
		return "image/bmp"
	case len(sample) >= 6 && sample[0] == 0 && sample[1] == 0 && sample[2] == 1 && sample[3] == 0:
		return "image/x-icon"
	case isAVIFFtyp(sample):
		return "image/avif"
	case len(sample) >= 5 && bytes.Equal(sample[:5], []byte("%PDF-")):
		return "application/pdf"
	default:
		return ""
	}
}

func (fb *fileBrowser) inlineMediaLimit() int64 {
	return min(fb.maxDownloadBytes, fileInlineMediaMaxBytes)
}

func isBinarySample(sample []byte, fullFile bool) bool {
	if len(sample) == 0 {
		return false
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	check := sample
	if !fullFile {
		// Trim up to 3 trailing bytes that could be the start of a multi-byte
		// UTF-8 rune split across the sniff window boundary.
		for trim := 0; trim < 3 && len(check) > 0; trim++ {
			if utf8.Valid(check) {
				return false
			}
			check = check[:len(check)-1]
		}
	}
	return !utf8.Valid(check)
}

func statInfoFromFile(r *browserRoot, absPath, rel string, info os.FileInfo) *proto.FileStatInfo {
	kind := "file"
	size := info.Size()
	if info.IsDir() {
		kind = "dir"
		size = 0
	}
	name := path.Base(absPath)
	if rel == "." {
		name = r.label
	}
	return &proto.FileStatInfo{
		RootLabel: r.label,
		RootPath:  r.path,
		Path:      absPath,
		RelPath:   rel,
		Name:      name,
		Kind:      kind,
		Size:      size,
		ModTime:   info.ModTime().UTC().Format(time.RFC3339),
	}
}

func (s *Server) fileRoots(writer *lockedWriter, ctrl proto.Control) {
	if s.files == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorDisabled, Msg: "file browser disabled"})
		return
	}
	resp := proto.Control{
		Type:      proto.ControlFileRootsResult,
		FileRoots: s.files.listRoots(),
	}
	if ctrl.Mode == proto.BrokerCapabilityFileHome {
		resp.HomeDir = s.files.homeDirForClient(uint32(os.Geteuid()))
	}
	_ = writer.control(resp)
}

func (s *Server) fileStat(writer *lockedWriter, ctrl proto.Control) {
	if s.files == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorDisabled, Msg: "file browser disabled"})
		return
	}
	absPath, ok := validateRequestedFilePath(ctrl.FilePath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorInvalidPath, Msg: "invalid path"})
		return
	}
	r, rel, ok := s.files.resolveRoot(absPath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorOutsideRoots, Msg: "path outside configured roots"})
		return
	}
	root, code := s.files.rootHandle(r)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "root unavailable"})
		return
	}
	f, info, code := openConfined(root, rel)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "stat failed"})
		return
	}
	stat := statInfoFromFile(r, absPath, rel, info)
	if info.Mode().IsRegular() {
		buf := make([]byte, fileStatSniffBytes)
		n, _ := f.Read(buf)
		sample := buf[:n]
		stat.SniffedMIME = sniffInlineMediaMIME(sample)
		stat.IsBinary = stat.SniffedMIME != "" || isBinarySample(sample, int64(n) >= info.Size())
		if stat.SniffedMIME != "" {
			stat.MaxInlineBytes = s.files.inlineMediaLimit()
		} else {
			stat.MaxInlineBytes = s.files.maxPreviewBytes
		}
		stat.MaxDownloadBytes = s.files.maxDownloadBytes
	}
	_ = f.Close()
	_ = writer.control(proto.Control{
		Type:     proto.ControlFileStatResult,
		FileStat: stat,
	})
}

func (s *Server) fileList(writer *lockedWriter, ctrl proto.Control) {
	if s.files == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorDisabled, Msg: "file browser disabled"})
		return
	}
	absPath, ok := validateRequestedFilePath(ctrl.FilePath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorInvalidPath, Msg: "invalid path"})
		return
	}
	r, rel, ok := s.files.resolveRoot(absPath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorOutsideRoots, Msg: "path outside configured roots"})
		return
	}
	root, code := s.files.rootHandle(r)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "root unavailable"})
		return
	}
	f, info, code := openConfined(root, rel)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "open failed"})
		return
	}
	defer f.Close()
	if !info.IsDir() {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotADirectory, Msg: "not a directory"})
		return
	}

	rawEntries, err := f.ReadDir(s.files.maxEntries + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: mapFileOpenError(err), Msg: "read dir failed"})
		return
	}
	truncated := len(rawEntries) > s.files.maxEntries
	if truncated {
		rawEntries = rawEntries[:s.files.maxEntries]
	}

	entries := make([]proto.FileListEntry, 0, len(rawEntries))
	for _, de := range rawEntries {
		name := de.Name()
		if name == "" || name == "." || name == ".." || strings.Contains(name, "/") {
			continue
		}
		childPath := absPath + "/" + name
		childRel := name
		if rel != "." {
			childRel = rel + "/" + name
		}
		kind := "other"
		var size int64
		var modTime string
		mode := de.Type()
		switch {
		case mode.IsDir():
			kind = "dir"
			if fi, err := de.Info(); err == nil {
				modTime = fi.ModTime().UTC().Format(time.RFC3339)
			}
		case mode.IsRegular():
			kind = "file"
			if fi, err := de.Info(); err == nil {
				size = fi.Size()
				modTime = fi.ModTime().UTC().Format(time.RFC3339)
			}
		case mode&os.ModeSymlink != 0:
			// Stat strictly through os.Root: symlinks escaping outside the root
			// fail and stay classified as "other" without disclosing targets.
			if fi, err := root.Stat(childRel); err == nil {
				modTime = fi.ModTime().UTC().Format(time.RFC3339)
				if fi.IsDir() {
					kind = "dir"
				} else if fi.Mode().IsRegular() {
					kind = "file"
					size = fi.Size()
				}
			}
		}
		entries = append(entries, proto.FileListEntry{
			Name:    name,
			Path:    childPath,
			Kind:    kind,
			Size:    size,
			ModTime: modTime,
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		di := entries[i].Kind == "dir"
		dj := entries[j].Kind == "dir"
		if di != dj {
			return di
		}
		li := strings.ToLower(entries[i].Name)
		lj := strings.ToLower(entries[j].Name)
		if li != lj {
			return li < lj
		}
		return entries[i].Name < entries[j].Name
	})

	parentPath := ""
	if rel != "." {
		parentPath = path.Dir(absPath)
	}
	payload, err := json.Marshal(proto.FileListPayload{
		RootLabel:  r.label,
		RootPath:   r.path,
		Path:       absPath,
		ParentPath: parentPath,
		Truncated:  truncated,
		Entries:    entries,
	})
	if err != nil || len(payload) > fileListMaxJSON {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorTooLarge, Msg: "directory listing too large"})
		return
	}
	for off := 0; off < len(payload); off += fileReadChunkBytes {
		end := min(off+fileReadChunkBytes, len(payload))
		if err := writer.frame(proto.FrameData, payload[off:end]); err != nil {
			return
		}
	}
	_ = writer.control(proto.Control{Type: proto.ControlFileListDone})
}

func (s *Server) fileRead(writer *lockedWriter, ctrl proto.Control) {
	if s.files == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorDisabled, Msg: "file browser disabled"})
		return
	}
	absPath, ok := validateRequestedFilePath(ctrl.FilePath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorInvalidPath, Msg: "invalid path"})
		return
	}
	if ctrl.Offset < 0 || ctrl.Limit < 0 {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorInvalidPath, Msg: "invalid byte range"})
		return
	}
	r, rel, ok := s.files.resolveRoot(absPath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorOutsideRoots, Msg: "path outside configured roots"})
		return
	}
	root, code := s.files.rootHandle(r)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "root unavailable"})
		return
	}
	f, info, code := openConfined(root, rel)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "open failed"})
		return
	}
	defer f.Close()
	if !info.Mode().IsRegular() {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotAFile, Msg: "not a regular file"})
		return
	}

	maxAllowed := s.files.maxPreviewBytes
	if ctrl.Download {
		maxAllowed = s.files.maxDownloadBytes
		if info.Size() > maxAllowed {
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorTooLarge, Msg: "file exceeds download limit"})
			return
		}
	}
	readLimit := maxAllowed
	if ctrl.Limit > 0 && ctrl.Limit < readLimit {
		readLimit = ctrl.Limit
	}
	if ctrl.Offset > 0 {
		if ctrl.Offset >= info.Size() {
			readLimit = 0
		} else if _, err := f.Seek(ctrl.Offset, io.SeekStart); err != nil {
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorIO, Msg: "seek failed"})
			return
		}
	}

	// Read initial sniff window (bounded by readLimit).
	sniffCap := min(int64(fileSniffBytes), readLimit)
	sniffBuf := make([]byte, sniffCap)
	sniffN := 0
	for sniffN < len(sniffBuf) {
		n, err := f.Read(sniffBuf[sniffN:])
		sniffN += n
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorIO, Msg: "read failed"})
			return
		}
		if n == 0 {
			break
		}
	}
	sniff := sniffBuf[:sniffN]
	sniffedMIME := ""
	if ctrl.Offset == 0 {
		sniffedMIME = sniffInlineMediaMIME(sniff)
	}
	if !ctrl.Download && sniffedMIME != "" && ctrl.Offset == 0 && ctrl.Limit == 0 {
		// Enforce the media cap in both directions (never raise beyond mediaLimit,
		// and never serve inline above mediaLimit even when maxPreviewBytes > maxDownloadBytes).
		readLimit = s.files.inlineMediaLimit()
	}
	remainingFromOffset := max(int64(0), info.Size()-ctrl.Offset)
	effectiveLimit := min(readLimit, remainingFromOffset)
	truncated := remainingFromOffset > effectiveLimit
	if int64(len(sniff)) > effectiveLimit {
		sniff = sniff[:effectiveLimit]
	}
	isBinary := sniffedMIME != "" || isBinarySample(sniff, int64(len(sniff)) >= remainingFromOffset)
	syntaxLang := ""
	detectAvailable := false
	if !ctrl.Download && ctrl.Offset == 0 && !isBinary {
		var knownExt bool
		syntaxLang, knownExt = detectSyntaxLanguageFast(path.Base(absPath), sniff)
		if syntaxLang == "" && !knownExt && !truncated && info.Size() > 0 && info.Size() <= magikaMaxInputBytes && s.files.magika != nil {
			detectAvailable = true
		}
	}

	if err := writer.control(proto.Control{
		Type:            proto.ControlFileReadMeta,
		FileStat:        statInfoFromFile(r, absPath, rel, info),
		TotalBytes:      info.Size(),
		Truncated:       truncated,
		IsBinary:        isBinary,
		SniffedMIME:     sniffedMIME,
		SyntaxLanguage:  syntaxLang,
		DetectAvailable: detectAvailable,
	}); err != nil {
		return
	}

	if len(sniff) > 0 {
		if err := writer.frame(proto.FrameData, sniff); err != nil {
			return
		}
	}

	left := effectiveLimit - int64(len(sniff))
	if left > 0 {
		lr := io.LimitReader(f, left)
		chunk := make([]byte, fileReadChunkBytes)
		for {
			n, err := lr.Read(chunk)
			if n > 0 {
				if werr := writer.frame(proto.FrameData, chunk[:n]); werr != nil {
					return
				}
			}
			if err != nil {
				if errors.Is(err, io.EOF) {
					break
				}
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorIO, Msg: "read interrupted"})
				return
			}
		}
	}
	_ = writer.control(proto.Control{Type: proto.ControlFileReadDone})
}

func (s *Server) fileDetect(writer *lockedWriter, ctrl proto.Control) {
	if s.files == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorDisabled, Msg: "file browser disabled"})
		return
	}
	absPath, ok := validateRequestedFilePath(ctrl.FilePath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorInvalidPath, Msg: "invalid path"})
		return
	}
	r, rel, ok := s.files.resolveRoot(absPath)
	if !ok {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorOutsideRoots, Msg: "path outside configured roots"})
		return
	}
	root, code := s.files.rootHandle(r)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "root unavailable"})
		return
	}
	f, info, code := openConfined(root, rel)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "open failed"})
		return
	}
	defer f.Close()
	if !info.Mode().IsRegular() {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotAFile, Msg: "not a regular file"})
		return
	}
	if info.Size() == 0 {
		_ = writer.control(proto.Control{Type: proto.ControlFileDetectResult})
		return
	}
	readCap := min(info.Size(), int64(magikaMaxInputBytes))
	buf, err := io.ReadAll(io.LimitReader(f, readCap+1))
	if err != nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorIO, Msg: "read failed"})
		return
	}
	if sniffInlineMediaMIME(buf) != "" || isBinarySample(buf, int64(len(buf)) >= info.Size()) {
		_ = writer.control(proto.Control{Type: proto.ControlFileDetectResult})
		return
	}
	lang, knownExt := detectSyntaxLanguageFast(path.Base(absPath), buf)
	if lang != "" {
		_ = writer.control(proto.Control{
			Type:           proto.ControlFileDetectResult,
			SyntaxLanguage: lang,
			DetectSource:   "fast",
		})
		return
	}
	if knownExt || info.Size() > magikaMaxInputBytes || int64(len(buf)) > magikaMaxInputBytes || s.files.magika == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileDetectResult})
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), fileDetectTimeout)
	defer cancel()
	detected := s.files.magika.detect(ctx, buf)
	source := ""
	if detected != "" {
		source = "magika"
	}
	_ = writer.control(proto.Control{
		Type:           proto.ControlFileDetectResult,
		SyntaxLanguage: detected,
		DetectSource:   source,
	})
}
