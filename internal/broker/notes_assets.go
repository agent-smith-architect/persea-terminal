package broker

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"persea-terminal/internal/proto"
)

const (
	noteAssetDirName     = "assets"
	noteAssetGCFile      = ".assets-gc.json"
	noteAssetOrphanGrace = 7 * 24 * time.Hour
	noteAssetStreamChunk = 32 * 1024
	noteAssetScanChunk   = 64 * 1024
	noteAssetScanOverlap = 48
	noteAssetGCMaxBytes  = 128 * 1024
)

var noteAssetRefSearchRE = regexp.MustCompile(`[0-9a-f]{32}\.(?:png|jpg|gif|webp)`)

type noteAssetGCDoc struct {
	V           int              `json:"v"`
	OrphanSince map[string]int64 `json:"orphan_since"`
}

type verifiedAssetStat struct {
	dev  uint64
	ino  uint64
	size int64
}

func (ns *noteStore) ensureAssetsDir() error {
	return ensurePrivateSubdir(ns.assetsDir, uint32(os.Geteuid()))
}

// renameNoReplace atomically moves oldPath to newPath without overwriting an
// existing destination and without ever leaving a 2-hardlink intermediate state
// (unlike link + unlink). Falls back to link + unlink on non-amd64/arm64 or if
// the underlying filesystem does not implement RENAME_NOREPLACE.
func renameNoReplace(oldPath, newPath string) error {
	var sysno uintptr
	switch runtime.GOARCH {
	case "amd64":
		sysno = 316 // SYS_RENAMEAT2 on linux/amd64
	case "arm64":
		sysno = 276 // SYS_RENAMEAT2 on linux/arm64
	}
	if sysno != 0 {
		pOld, err := syscall.BytePtrFromString(oldPath)
		if err != nil {
			return err
		}
		pNew, err := syscall.BytePtrFromString(newPath)
		if err != nil {
			return err
		}
		const atFDCWD = ^uintptr(99) // -100
		const renameNoReplaceFlag = 1
		_, _, errno := syscall.Syscall6(
			sysno,
			atFDCWD, uintptr(unsafe.Pointer(pOld)),
			atFDCWD, uintptr(unsafe.Pointer(pNew)),
			renameNoReplaceFlag, 0,
		)
		if errno == 0 {
			return nil
		}
		if errno == syscall.EEXIST {
			return os.ErrExist
		}
		if errno != syscall.ENOSYS && errno != syscall.EINVAL {
			return errno
		}
	}
	if err := os.Link(oldPath, newPath); err != nil {
		return err
	}
	_ = os.Remove(oldPath)
	return nil
}

// verifyExistingAsset opens targetPath without following symlinks and verifies
// it is a single-link regular file whose exact bytes match expectedHash.
// Returns the verified (dev, ino, size) so the caller can confirm identity and
// refresh mtime atomically under ns.mu without racing orphan GC.
func verifyExistingAsset(targetPath string, expectedHash [32]byte, expectedSize int64) (exists bool, valid bool, vstat verifiedAssetStat, err error) {
	info, lerr := os.Lstat(targetPath)
	if lerr != nil {
		if errors.Is(lerr, os.ErrNotExist) {
			return false, false, verifiedAssetStat{}, nil
		}
		return false, false, verifiedAssetStat{}, lerr
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return true, false, verifiedAssetStat{}, nil
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Nlink != 1 || info.Size() != expectedSize {
		return true, false, verifiedAssetStat{}, nil
	}
	f, oerr := os.OpenFile(targetPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if oerr != nil {
		if errors.Is(oerr, os.ErrNotExist) {
			return false, false, verifiedAssetStat{}, nil
		}
		return true, false, verifiedAssetStat{}, nil
	}
	defer f.Close()
	finfo, serr := f.Stat()
	if serr != nil {
		return true, false, verifiedAssetStat{}, nil
	}
	fst, ok := finfo.Sys().(*syscall.Stat_t)
	if !ok || !finfo.Mode().IsRegular() || fst.Nlink != 1 || fst.Dev != st.Dev || fst.Ino != st.Ino || finfo.Size() != expectedSize {
		return true, false, verifiedAssetStat{}, nil
	}
	h := sha256.New()
	n, cerr := io.Copy(h, io.LimitReader(f, expectedSize+1))
	if cerr != nil || n != expectedSize {
		return true, false, verifiedAssetStat{}, nil
	}
	if !bytesEqual32(h.Sum(nil), expectedHash) {
		return true, false, verifiedAssetStat{}, nil
	}
	return true, true, verifiedAssetStat{dev: fst.Dev, ino: fst.Ino, size: finfo.Size()}, nil
}

// touchVerifiedAssetLocked opens targetPath with O_NOFOLLOW while holding ns.mu,
// confirms it still refers to the exact verified (dev, ino, size), and refreshes
// its mtime via Futimes so concurrent orphan GC can never unlink a file reported
// as a dedupe hit.
func touchVerifiedAssetLocked(targetPath string, want verifiedAssetStat, now time.Time) bool {
	f, err := os.OpenFile(targetPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	finfo, err := f.Stat()
	if err != nil {
		return false
	}
	fst, ok := finfo.Sys().(*syscall.Stat_t)
	if !ok || !finfo.Mode().IsRegular() || fst.Nlink != 1 || fst.Dev != want.dev || fst.Ino != want.ino || finfo.Size() != want.size {
		return false
	}
	tv := syscall.NsecToTimeval(now.UnixNano())
	_ = syscall.Futimes(int(f.Fd()), []syscall.Timeval{tv, tv})
	return true
}

func bytesEqual32(a []byte, b [32]byte) bool {
	if len(a) != 32 {
		return false
	}
	for i := 0; i < 32; i++ {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// writeTempAssetFile writes and fsyncs a private temp file inside assetsDir
// outside ns.mu so large image writes never block concurrent note saves.
func writeTempAssetFile(assetsDir string, data []byte) (string, error) {
	var randBuf [8]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return "", err
	}
	tmpPath := filepath.Join(assetsDir, ".tmp-"+hex.EncodeToString(randBuf[:]))
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return "", err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return "", err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	cleanup = false
	return tmpPath, nil
}

func (ns *noteStore) assetUsageLocked() (count int, totalBytes int64, err error) {
	entries, err := os.ReadDir(ns.assetsDir)
	if err != nil {
		return 0, 0, err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !proto.ValidNoteAssetName(name) {
			continue
		}
		info, lerr := os.Lstat(filepath.Join(ns.assetsDir, name))
		if lerr != nil {
			if errors.Is(lerr, os.ErrNotExist) {
				continue
			}
			return 0, 0, lerr
		}
		if !info.Mode().IsRegular() {
			continue
		}
		count++
		totalBytes += info.Size()
	}
	return count, totalBytes, nil
}

func (ns *noteStore) putNoteAsset(declaredMedia string, data []byte) (*proto.NoteAssetPutResponse, string) {
	if len(data) == 0 || len(data) > proto.MaxImage {
		return nil, proto.FileErrorTooLarge
	}
	ext, sniffed := sniffImage(data)
	if ext == "" || sniffed == "" || sniffed != declaredMedia {
		return nil, proto.FileErrorNoteInvalid
	}
	if !proto.ValidNoteImageDimensions(sniffed, data) {
		return nil, proto.FileErrorNoteInvalid
	}
	if err := ns.ensureAssetsDir(); err != nil {
		return nil, proto.FileErrorIO
	}

	fullHash := sha256.Sum256(data)
	name := hex.EncodeToString(fullHash[:16]) + ext
	if !proto.ValidNoteAssetName(name) {
		return nil, proto.FileErrorNoteInvalid
	}
	targetPath := filepath.Join(ns.assetsDir, name)
	size := int64(len(data))

	// Fast dedupe check BEFORE temp write and quota enforcement: verify bytes
	// outside ns.mu, then confirm inode identity & refresh mtime under ns.mu so
	// concurrent orphan GC cannot unlink a file reported as deduplicated.
	exists, valid, vstat, verr := verifyExistingAsset(targetPath, fullHash, size)
	if verr != nil {
		return nil, proto.FileErrorIO
	}
	if exists && valid {
		ns.mu.Lock()
		stillThere := touchVerifiedAssetLocked(targetPath, vstat, ns.now())
		if stillThere {
			ns.clearOrphanTimestampLocked(name)
			ns.maybePruneLocked()
			ns.mu.Unlock()
			return &proto.NoteAssetPutResponse{
				Name:         name,
				RelPath:      noteAssetDirName + "/" + name,
				Path:         targetPath,
				MIME:         sniffed,
				Size:         size,
				Deduplicated: true,
			}, ""
		}
		ns.mu.Unlock()
		// File was removed or replaced between verify and lock; proceed to write fresh copy.
		exists = false
	}

	// Write and fsync the temp file OUTSIDE ns.mu so concurrent note saves stay responsive.
	tmpPath, err := writeTempAssetFile(ns.assetsDir, data)
	if err != nil {
		return nil, proto.FileErrorIO
	}
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	ns.mu.Lock()
	ns.maybePruneLocked()
	if err := ns.ensureAssetsDir(); err != nil {
		ns.mu.Unlock()
		return nil, proto.FileErrorIO
	}

	// Re-check whether targetPath exists (concurrent upload or pre-existing corrupt file).
	linfo, lerr := os.Lstat(targetPath)
	if lerr == nil {
		if linfo.Mode()&os.ModeSymlink != 0 || !linfo.Mode().IsRegular() {
			ns.mu.Unlock()
			return nil, proto.FileErrorIO
		}
		if !exists {
			// A concurrent upload raced in; verify outside lock, then confirm under lock.
			ns.mu.Unlock()
			_, raceValid, raceStat, _ := verifyExistingAsset(targetPath, fullHash, size)
			if raceValid {
				ns.mu.Lock()
				if touchVerifiedAssetLocked(targetPath, raceStat, ns.now()) {
					ns.clearOrphanTimestampLocked(name)
					ns.mu.Unlock()
					return &proto.NoteAssetPutResponse{
						Name:         name,
						RelPath:      noteAssetDirName + "/" + name,
						Path:         targetPath,
						MIME:         sniffed,
						Size:         size,
						Deduplicated: true,
					}, ""
				}
				ns.mu.Unlock()
			}
			ns.mu.Lock()
			if err := ns.ensureAssetsDir(); err != nil {
				ns.mu.Unlock()
				return nil, proto.FileErrorIO
			}
			if freshInfo, ferr := os.Lstat(targetPath); ferr == nil {
				if freshInfo.Mode()&os.ModeSymlink != 0 || !freshInfo.Mode().IsRegular() {
					ns.mu.Unlock()
					return nil, proto.FileErrorIO
				}
				linfo = freshInfo
			} else if !errors.Is(ferr, os.ErrNotExist) {
				ns.mu.Unlock()
				return nil, proto.FileErrorIO
			} else {
				// Disappeared while unlocked: check full creation quota before publishing.
				linfo = nil
			}
		}
		// Existing file was corrupted/tampered (or vanished after unlock); enforce
		// positive byte growth (and count if vanished) against the asset quota.
		var curSize int64
		if linfo != nil {
			curSize = linfo.Size()
		}
		if linfo == nil || size > curSize {
			count, totalBytes, uerr := ns.assetUsageLocked()
			if uerr != nil {
				ns.mu.Unlock()
				return nil, proto.FileErrorIO
			}
			if (linfo == nil && count >= proto.NoteAssetMaxCount) || totalBytes+(size-curSize) > proto.NoteAssetMaxTotalBytes {
				ns.mu.Unlock()
				return nil, proto.FileErrorNoteQuota
			}
		}
		if err := os.Rename(tmpPath, targetPath); err != nil {
			ns.mu.Unlock()
			return nil, proto.FileErrorIO
		}
		tmpPath = ""
		ns.clearOrphanTimestampLocked(name)
		if err := syncDir(ns.assetsDir); err != nil {
			ns.mu.Unlock()
			return nil, proto.FileErrorIO
		}
		ns.mu.Unlock()
		return &proto.NoteAssetPutResponse{
			Name:    name,
			RelPath: noteAssetDirName + "/" + name,
			Path:    targetPath,
			MIME:    sniffed,
			Size:    size,
		}, ""
	}
	if !errors.Is(lerr, os.ErrNotExist) {
		ns.mu.Unlock()
		return nil, proto.FileErrorIO
	}

	// Enforce separate note-assets quota so images never starve text notes.
	count, totalBytes, err := ns.assetUsageLocked()
	if err != nil {
		ns.mu.Unlock()
		return nil, proto.FileErrorIO
	}
	if count >= proto.NoteAssetMaxCount || totalBytes+size > proto.NoteAssetMaxTotalBytes {
		ns.mu.Unlock()
		return nil, proto.FileErrorNoteQuota
	}

	// Publish via RENAME_NOREPLACE so Nlink stays 1 (never transiently 2) and
	// concurrent creators resolve cleanly via EEXIST.
	if err := renameNoReplace(tmpPath, targetPath); err != nil {
		if errors.Is(err, os.ErrExist) {
			ns.mu.Unlock()
			_, raceValid, raceStat, _ := verifyExistingAsset(targetPath, fullHash, size)
			if raceValid {
				ns.mu.Lock()
				if touchVerifiedAssetLocked(targetPath, raceStat, ns.now()) {
					ns.clearOrphanTimestampLocked(name)
					ns.mu.Unlock()
					return &proto.NoteAssetPutResponse{
						Name:         name,
						RelPath:      noteAssetDirName + "/" + name,
						Path:         targetPath,
						MIME:         sniffed,
						Size:         size,
						Deduplicated: true,
					}, ""
				}
				ns.mu.Unlock()
			}
			return nil, proto.FileErrorIO
		}
		ns.mu.Unlock()
		return nil, proto.FileErrorIO
	}
	tmpPath = ""
	ns.clearOrphanTimestampLocked(name)
	if err := syncDir(ns.assetsDir); err != nil {
		ns.mu.Unlock()
		return nil, proto.FileErrorIO
	}
	ns.mu.Unlock()
	return &proto.NoteAssetPutResponse{
		Name:    name,
		RelPath: noteAssetDirName + "/" + name,
		Path:    targetPath,
		MIME:    sniffed,
		Size:    size,
	}, ""
}

func (ns *noteStore) openNoteAssetForRead(name string) (*os.File, string, int64, string) {
	if !proto.ValidNoteAssetName(name) {
		return nil, "", 0, proto.FileErrorNoteInvalid
	}
	if err := ns.ensureAssetsDir(); err != nil {
		return nil, "", 0, proto.FileErrorIO
	}
	targetPath := filepath.Join(ns.assetsDir, name)
	info, err := os.Lstat(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, "", 0, proto.FileErrorNoteNotFound
		}
		return nil, "", 0, proto.FileErrorIO
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, "", 0, proto.FileErrorNoteNotFound
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Nlink != 1 || info.Size() <= 0 || info.Size() > proto.MaxImage {
		return nil, "", 0, proto.FileErrorNoteNotFound
	}
	f, err := os.OpenFile(targetPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, "", 0, proto.FileErrorNoteNotFound
		}
		return nil, "", 0, proto.FileErrorIO
	}
	finfo, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, "", 0, proto.FileErrorIO
	}
	fst, ok := finfo.Sys().(*syscall.Stat_t)
	if !ok || !finfo.Mode().IsRegular() || fst.Nlink != 1 || fst.Dev != st.Dev || fst.Ino != st.Ino || finfo.Size() <= 0 || finfo.Size() > proto.MaxImage {
		_ = f.Close()
		return nil, "", 0, proto.FileErrorNoteNotFound
	}
	var head [512]byte
	n, rerr := io.ReadFull(f, head[:min(int64(len(head)), finfo.Size())])
	if rerr != nil && !errors.Is(rerr, io.EOF) && !errors.Is(rerr, io.ErrUnexpectedEOF) {
		_ = f.Close()
		return nil, "", 0, proto.FileErrorIO
	}
	ext, media := sniffImage(head[:n])
	if ext == "" || media == "" || !strings.HasSuffix(name, ext) {
		_ = f.Close()
		return nil, "", 0, proto.FileErrorNoteInvalid
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		_ = f.Close()
		return nil, "", 0, proto.FileErrorIO
	}
	return f, media, finfo.Size(), ""
}

func (ns *noteStore) readOrphanSinceLocked() map[string]int64 {
	out := make(map[string]int64)
	raw, _, err := readSafeRegularFile(filepath.Join(ns.assetsDir, noteAssetGCFile), noteAssetGCMaxBytes)
	if err != nil {
		return out
	}
	var doc noteAssetGCDoc
	if err := json.Unmarshal(raw, &doc); err != nil || doc.V != 1 || doc.OrphanSince == nil {
		return out
	}
	for name, ts := range doc.OrphanSince {
		if proto.ValidNoteAssetName(name) && ts > 0 {
			out[name] = ts
		}
	}
	return out
}

func (ns *noteStore) writeOrphanSinceLocked(orphanSince map[string]int64) {
	gcPath := filepath.Join(ns.assetsDir, noteAssetGCFile)
	if len(orphanSince) == 0 {
		_ = os.Remove(gcPath)
		return
	}
	raw, err := json.Marshal(noteAssetGCDoc{V: 1, OrphanSince: orphanSince})
	if err != nil || len(raw)+1 > noteAssetGCMaxBytes {
		return
	}
	raw = append(raw, '\n')
	_ = atomicWriteInDir(ns.assetsDir, gcPath, raw, false)
}

func (ns *noteStore) clearOrphanTimestampLocked(name string) {
	orphanSince := ns.readOrphanSinceLocked()
	if _, ok := orphanSince[name]; !ok {
		return
	}
	delete(orphanSince, name)
	ns.writeOrphanSinceLocked(orphanSince)
}

// scanNoteFileRefsStream scans a note file in bounded 64 KiB overlapping chunks
// so agent-grown notes > 1 MiB are never skipped by orphan GC. Returns an error
// on any unreadable regular file (other than ENOENT) so GC fails closed.
func scanNoteFileRefsStream(path string, referenced map[string]struct{}) error {
	info, err := os.Lstat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return errors.New("non-regular note entry")
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	defer f.Close()
	buf := make([]byte, noteAssetScanChunk+noteAssetScanOverlap)
	carry := 0
	for {
		n, rerr := f.Read(buf[carry : carry+noteAssetScanChunk])
		if n > 0 {
			window := buf[:carry+n]
			for _, match := range noteAssetRefSearchRE.FindAll(window, -1) {
				referenced[string(match)] = struct{}{}
			}
			if len(window) > noteAssetScanOverlap {
				copy(buf[:noteAssetScanOverlap], window[len(window)-noteAssetScanOverlap:])
				carry = noteAssetScanOverlap
			} else {
				carry = len(window)
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				return nil
			}
			return rerr
		}
	}
}

// pruneOrphanAssetsLocked fails closed on any directory or note read error so
// live images are NEVER deleted when a note is temporarily unreadable or larger
// than 1 MiB. Tracks first-seen-unused timestamps in `.assets-gc.json` so even
// an old image unlinked today receives a full 7-day grace window before deletion.
func (ns *noteStore) pruneOrphanAssetsLocked(now time.Time) {
	if err := ns.ensureAssetsDir(); err != nil {
		return
	}
	assetEntries, err := os.ReadDir(ns.assetsDir)
	if err != nil || len(assetEntries) == 0 {
		return
	}
	referenced := make(map[string]struct{})
	scanDir := func(dir string, accept func(string) bool) error {
		entries, rerr := os.ReadDir(dir)
		if rerr != nil {
			return rerr
		}
		for _, entry := range entries {
			if !accept(entry.Name()) {
				continue
			}
			if err := scanNoteFileRefsStream(filepath.Join(dir, entry.Name()), referenced); err != nil {
				return err
			}
		}
		return nil
	}
	// Fail closed: abort the entire GC pass if either live notes or .trash cannot
	// be fully read.
	if err := scanDir(ns.dir, proto.ValidNoteName); err != nil {
		return
	}
	if err := scanDir(ns.trashDir, func(name string) bool {
		return strings.HasSuffix(name, ".md") && proto.ValidNoteTrashID(strings.TrimSuffix(name, ".md"))
	}); err != nil {
		return
	}

	orphanSince := ns.readOrphanSinceLocked()
	gcChanged := false
	presentAssets := make(map[string]struct{}, len(assetEntries))
	nowMs := now.UnixMilli()

	for _, entry := range assetEntries {
		name := entry.Name()
		if !proto.ValidNoteAssetName(name) {
			continue
		}
		presentAssets[name] = struct{}{}
		if _, kept := referenced[name]; kept {
			if _, had := orphanSince[name]; had {
				delete(orphanSince, name)
				gcChanged = true
			}
			continue
		}
		full := filepath.Join(ns.assetsDir, name)
		info, lerr := os.Lstat(full)
		if lerr != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			continue
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || st.Nlink != 1 {
			continue
		}
		firstSeenMs, seen := orphanSince[name]
		if !seen {
			orphanSince[name] = nowMs
			gcChanged = true
			continue
		}
		firstSeen := time.UnixMilli(firstSeenMs)
		if now.Sub(firstSeen) >= noteAssetOrphanGrace && now.Sub(info.ModTime()) >= noteAssetOrphanGrace {
			if err := os.Remove(full); err == nil {
				delete(orphanSince, name)
				gcChanged = true
			}
		}
	}

	// Clean stale GC entries for files that no longer exist on disk.
	for name := range orphanSince {
		if _, ok := presentAssets[name]; !ok {
			delete(orphanSince, name)
			gcChanged = true
		}
	}
	if gcChanged {
		ns.writeOrphanSinceLocked(orphanSince)
	}
}

func (s *Server) noteAssetPut(conn net.Conn, writer *lockedWriter, ctrl proto.Control) {
	if err := conn.SetDeadline(time.Now().Add(s.imageStageDeadline())); err != nil {
		return
	}
	var releaseStage func()
	frame, err := proto.ReadFrameWithAdmission(conn, func(t proto.FrameType, n uint32) error {
		if t != proto.FrameImage || int(n) != ctrl.Bytes {
			return errStageFrameMismatch
		}
		rel, ok := s.admitStagePayload(int64(n))
		if !ok {
			return errStageBudgetFull
		}
		releaseStage = rel
		return nil
	})
	if err != nil {
		if releaseStage != nil {
			releaseStage()
		}
		switch {
		case errors.Is(err, errStageBudgetFull):
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteQuota, Msg: "upload memory budget full"})
		default:
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "invalid note asset frame"})
		}
		return
	}
	defer releaseStage()
	if s.notes == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotesDisabled, Msg: "notes disabled"})
		return
	}
	res, code := s.notes.putNoteAsset(ctrl.MediaType, frame.Payload)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "note asset save failed"})
		return
	}
	writeNoteJSONStream(writer, res)
}

func (s *Server) noteAssetGet(writer *lockedWriter, ctrl proto.Control) {
	if s.notes == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotesDisabled, Msg: "notes disabled"})
		return
	}
	f, media, size, code := s.notes.openNoteAssetForRead(ctrl.Name)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "note asset unavailable"})
		return
	}
	defer f.Close()

	if err := writer.control(proto.Control{
		Type:       proto.ControlNoteAssetMeta,
		MediaType:  media,
		TotalBytes: size,
	}); err != nil {
		return
	}
	buf := make([]byte, noteAssetStreamChunk)
	var remaining = size
	for remaining > 0 {
		toRead := int64(len(buf))
		if remaining < toRead {
			toRead = remaining
		}
		n, rerr := f.Read(buf[:toRead])
		if n > 0 {
			if werr := writer.frame(proto.FrameData, buf[:n]); werr != nil {
				return
			}
			remaining -= int64(n)
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) && remaining == 0 {
				break
			}
			return
		}
	}
	_ = writer.control(proto.Control{Type: proto.ControlNoteAssetDone})
}
