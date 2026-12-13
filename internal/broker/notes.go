package broker

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

const (
	noteTransferTimeout   = 15 * time.Second
	noteTrashRetention    = 30 * 24 * time.Hour
	noteUndoReserveWindow = 30 * time.Second
	noteTempRetention     = 1 * time.Hour
	notePruneInterval     = 24 * time.Hour
	noteTitlesFile        = ".titles.json"
	noteTitlesCorruptFile = ".titles.json.corrupt"
	noteTrashDirName      = ".trash"
	noteDerivedPeekBytes  = 4096
)

type noteTitlesDoc struct {
	V      int               `json:"v"`
	Titles map[string]string `json:"titles"`
}

type noteTrashMeta struct {
	V         int    `json:"v"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	Title     string `json:"title,omitempty"`
	DeletedAt int64  `json:"deleted_at"`
	SHA256    string `json:"sha256,omitempty"`
}

// noteStore manages durable, broker-owned plain Markdown notes under an
// exact-0700 directory outside all file_browser roots and front-door state.
// Agents running under the realm UID can read (and edit) the `.md` files
// directly; custom display titles live in a broker-managed `.titles.json`
// sidecar so changing a title never renames the file or breaks shared paths.
type noteStore struct {
	realm     string
	dir       string
	trashDir  string
	assetsDir string
	mu        sync.Mutex
	lastPrune time.Time
	now       func() time.Time
}

func newNoteStore(realm, dir string, fb *fileBrowser) (*noteStore, error) {
	if dir == "" || !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return nil, fmt.Errorf("notes directory must be a clean absolute path")
	}
	uid := uint32(os.Geteuid())
	if err := validateReviewAncestors(dir, uid); err != nil {
		return nil, fmt.Errorf("notes ancestor validation: %w", err)
	}
	if err := validateReviewDirectory(dir, uid); err != nil {
		return nil, fmt.Errorf("notes directory validation: %w", err)
	}
	resDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, fmt.Errorf("resolve notes directory %q: %w", dir, err)
	}
	if fb != nil {
		for _, r := range fb.roots {
			if pathOverlapsStrict(dir, r.path) || pathOverlapsStrict(resDir, r.path) {
				return nil, fmt.Errorf("notes directory %q overlaps browse root %q", dir, r.path)
			}
			if resRoot, rerr := filepath.EvalSymlinks(r.path); rerr == nil {
				if pathOverlapsStrict(dir, resRoot) || pathOverlapsStrict(resDir, resRoot) {
					return nil, fmt.Errorf("notes directory %q overlaps resolved browse root %q", dir, resRoot)
				}
			}
		}
	}
	trashDir := filepath.Join(dir, noteTrashDirName)
	if err := ensurePrivateSubdir(trashDir, uid); err != nil {
		return nil, fmt.Errorf("notes trash directory: %w", err)
	}
	assetsDir := filepath.Join(dir, noteAssetDirName)
	if err := ensurePrivateSubdir(assetsDir, uid); err != nil {
		return nil, fmt.Errorf("notes assets directory: %w", err)
	}
	ns := &noteStore{
		realm:     realm,
		dir:       dir,
		trashDir:  trashDir,
		assetsDir: assetsDir,
		now:       time.Now,
	}
	ns.maybePruneLocked()
	return ns, nil
}

func ensurePrivateSubdir(dir string, uid uint32) error {
	_, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		if mkErr := os.Mkdir(dir, 0700); mkErr != nil {
			return mkErr
		}
		_, err = os.Lstat(dir)
	}
	if err != nil {
		return err
	}
	return validateReviewDirectory(dir, uid)
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func deriveNoteTitle(name string, data []byte) string {
	limit := min(len(data), noteDerivedPeekBytes)
	snippet := string(data[:limit])
	for _, rawLine := range strings.Split(strings.ReplaceAll(snippet, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		trimmed := strings.TrimLeft(line, "#")
		if len(trimmed) < len(line) && (trimmed == "" || strings.HasPrefix(trimmed, " ") || strings.HasPrefix(trimmed, "\t")) {
			line = strings.TrimSpace(trimmed)
		}
		if line == "" {
			continue
		}
		var b strings.Builder
		count := 0
		for _, r := range line {
			if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
				continue
			}
			b.WriteRune(r)
			count++
			if count >= proto.NoteMaxTitleRunes {
				break
			}
		}
		if candidate := strings.TrimSpace(b.String()); candidate != "" {
			return candidate
		}
	}
	return strings.TrimSuffix(name, ".md")
}

func effectiveDisplayTitle(custom, derived string) string {
	if custom != "" {
		return custom
	}
	return derived
}

func readSafeRegularFile(path string, maxBytes int64) ([]byte, os.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, nil, fmt.Errorf("not a regular file")
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Nlink != 1 {
		return nil, nil, fmt.Errorf("hardlinked or unverified file rejected")
	}
	if info.Size() > maxBytes {
		return nil, nil, fmt.Errorf("file exceeds limit")
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	finfo, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	fst, ok := finfo.Sys().(*syscall.Stat_t)
	if !ok || !finfo.Mode().IsRegular() || fst.Nlink != 1 || fst.Dev != st.Dev || fst.Ino != st.Ino {
		return nil, nil, fmt.Errorf("file changed during open")
	}
	if finfo.Size() > maxBytes {
		return nil, nil, fmt.Errorf("file exceeds limit")
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, nil, fmt.Errorf("file exceeds limit")
	}
	return raw, finfo, nil
}

type postPublishSyncError struct {
	err error
}

func (e postPublishSyncError) Error() string { return e.err.Error() }
func (e postPublishSyncError) Unwrap() error { return e.err }

func isPostPublishSyncError(err error) bool {
	var pe postPublishSyncError
	return errors.As(err, &pe)
}

func atomicWriteInDir(dir, targetPath string, data []byte, noReplace bool) error {
	var randBuf [8]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return err
	}
	tmpPath := filepath.Join(dir, ".tmp-"+hex.EncodeToString(randBuf[:]))
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if noReplace {
		if err := os.Link(tmpPath, targetPath); err != nil {
			return err
		}
		_ = os.Remove(tmpPath)
	} else {
		if err := os.Rename(tmpPath, targetPath); err != nil {
			return err
		}
	}
	cleanup = false
	if err := syncDir(dir); err != nil {
		return postPublishSyncError{err: err}
	}
	return nil
}

func syncDir(dir string) error {
	dirF, err := os.Open(dir)
	if err != nil {
		return fmt.Errorf("open dir for fsync: %w", err)
	}
	syncErr := dirF.Sync()
	closeErr := dirF.Close()
	if syncErr != nil {
		return fmt.Errorf("fsync dir: %w", syncErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close dir: %w", closeErr)
	}
	return nil
}

// readTitlesUnlocked reads .titles.json as untrusted broker-managed metadata.
// Malformed/oversized/invalid files never break note reads; malformed=true lets
// writeTitlesUnlocked preserve a recovery backup before rewriting clean JSON.
func (ns *noteStore) readTitlesUnlocked() (titles map[string]string, malformed bool) {
	titles = make(map[string]string)
	path := filepath.Join(ns.dir, noteTitlesFile)
	raw, _, err := readSafeRegularFile(path, proto.NoteMaxTitlesBytes)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return titles, false
		}
		return titles, true
	}
	var doc noteTitlesDoc
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&doc); err != nil || doc.V != 1 || doc.Titles == nil {
		return titles, true
	}
	if len(doc.Titles) > proto.NoteMaxTitleEntries {
		return titles, true
	}
	for name, title := range doc.Titles {
		if !proto.ValidNoteName(name) || title == "" || !proto.ValidNoteTitle(title) {
			malformed = true
			continue
		}
		titles[name] = title
	}
	return titles, malformed
}

var errNoteQuotaExceeded = errors.New("note storage quota exceeded")

func (ns *noteStore) writeTitlesUnlocked(titles map[string]string, preserveMalformed bool, enforceQuota bool, quotaCredit int64) error {
	titlesPath := filepath.Join(ns.dir, noteTitlesFile)
	var curTitlesSize int64
	if info, err := os.Lstat(titlesPath); err == nil && info.Mode().IsRegular() {
		curTitlesSize = info.Size()
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	// Prune stale entries for notes that no longer exist on disk during write.
	clean := make(map[string]string, len(titles))
	for name, title := range titles {
		if !proto.ValidNoteName(name) || title == "" || !proto.ValidNoteTitle(title) {
			continue
		}
		if _, err := os.Lstat(filepath.Join(ns.dir, name)); err != nil {
			continue
		}
		clean[name] = title
		if len(clean) >= proto.NoteMaxTitleEntries {
			break
		}
	}
	raw, err := json.Marshal(noteTitlesDoc{V: 1, Titles: clean})
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	if len(raw) > proto.NoteMaxTitlesBytes {
		return fmt.Errorf("titles sidecar exceeds limit")
	}
	var corruptPrevRaw []byte
	corruptPath := filepath.Join(ns.dir, noteTitlesCorruptFile)
	if preserveMalformed {
		if _, err := os.Lstat(corruptPath); errors.Is(err, os.ErrNotExist) {
			if prevRaw, _, rerr := readSafeRegularFile(titlesPath, proto.NoteMaxTitlesBytes); rerr == nil {
				corruptPrevRaw = prevRaw
			}
		}
	}
	if enforceQuota {
		// Account for both replacement sidecar size delta AND any newly preserved
		// .titles.json.corrupt copy so malformed recovery cannot bypass quota.
		delta := int64(len(raw)) - curTitlesSize + int64(len(corruptPrevRaw)) - quotaCredit
		if delta > 0 {
			_, totalBytes, uerr := ns.usageStatsLocked()
			if uerr != nil {
				return uerr
			}
			if totalBytes+delta > proto.NoteMaxTotalBytes {
				return errNoteQuotaExceeded
			}
		}
	}
	if len(corruptPrevRaw) > 0 {
		_ = atomicWriteInDir(ns.dir, corruptPath, corruptPrevRaw, true)
	}
	return atomicWriteInDir(ns.dir, titlesPath, raw, false)
}

func (ns *noteStore) pruneTempsAndTrashLocked(now time.Time) {
	// Remove orphaned .tmp-* files older than 1h in notes dir, .trash, and assets.
	for _, d := range []string{ns.dir, ns.trashDir, ns.assetsDir} {
		entries, err := os.ReadDir(d)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if !strings.HasPrefix(entry.Name(), ".tmp-") {
				continue
			}
			full := filepath.Join(d, entry.Name())
			info, err := os.Lstat(full)
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			if now.Sub(info.ModTime()) > noteTempRetention {
				_ = os.Remove(full)
			}
		}
	}

	// Purge trash entries using recorded deletion timestamp (never preserved mtime).
	trashEntries, err := os.ReadDir(ns.trashDir)
	if err != nil {
		return
	}
	cutoffMs := now.Add(-noteTrashRetention).UnixMilli()
	for _, entry := range trashEntries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if !proto.ValidNoteTrashID(id) {
			continue
		}
		metaPath := filepath.Join(ns.trashDir, name)
		raw, _, rerr := readSafeRegularFile(metaPath, 16*1024)
		if rerr != nil {
			continue
		}
		var meta noteTrashMeta
		if err := json.Unmarshal(raw, &meta); err != nil || meta.V != 1 || meta.DeletedAt <= 0 {
			continue
		}
		if meta.DeletedAt < cutoffMs {
			_ = os.Remove(filepath.Join(ns.trashDir, id+".md"))
			_ = os.Remove(metaPath)
		}
	}
}

func (ns *noteStore) maybePruneLocked() {
	now := ns.now()
	if !ns.lastPrune.IsZero() && now.Sub(ns.lastPrune) < notePruneInterval {
		return
	}
	ns.lastPrune = now
	ns.pruneTempsAndTrashLocked(now)
	ns.pruneOrphanAssetsLocked(now)
}

func (ns *noteStore) isReservedByRecentTrashLocked(name string) bool {
	entries, err := os.ReadDir(ns.trashDir)
	if err != nil {
		return false
	}
	nowMs := ns.now().UnixMilli()
	for _, entry := range entries {
		fname := entry.Name()
		if !strings.HasSuffix(fname, ".json") {
			continue
		}
		id := strings.TrimSuffix(fname, ".json")
		if !proto.ValidNoteTrashID(id) {
			continue
		}
		raw, _, err := readSafeRegularFile(filepath.Join(ns.trashDir, fname), 16*1024)
		if err != nil {
			continue
		}
		var meta noteTrashMeta
		if err := json.Unmarshal(raw, &meta); err != nil || meta.V != 1 {
			continue
		}
		if meta.Name == name && nowMs-meta.DeletedAt <= noteUndoReserveWindow.Milliseconds() {
			return true
		}
	}
	return false
}

func (ns *noteStore) usageStatsLocked() (activeDocs int, totalBytes int64, err error) {
	entries, err := os.ReadDir(ns.dir)
	if err != nil {
		return 0, 0, err
	}
	for _, entry := range entries {
		name := entry.Name()
		if name == noteTrashDirName || name == noteAssetDirName {
			continue
		}
		info, lerr := os.Lstat(filepath.Join(ns.dir, name))
		if lerr != nil {
			if errors.Is(lerr, os.ErrNotExist) {
				continue
			}
			return 0, 0, lerr
		}
		if !info.Mode().IsRegular() {
			continue
		}
		totalBytes += info.Size()
		if proto.ValidNoteName(name) {
			activeDocs++
		}
	}
	trashEntries, terr := os.ReadDir(ns.trashDir)
	if terr != nil && !errors.Is(terr, os.ErrNotExist) {
		return 0, 0, terr
	}
	for _, entry := range trashEntries {
		info, lerr := os.Lstat(filepath.Join(ns.trashDir, entry.Name()))
		if lerr != nil {
			if errors.Is(lerr, os.ErrNotExist) {
				continue
			}
			return 0, 0, lerr
		}
		if !info.Mode().IsRegular() {
			continue
		}
		totalBytes += info.Size()
	}
	return activeDocs, totalBytes, nil
}

func (ns *noteStore) buildDocUnlocked(name string, titles map[string]string) (*proto.NoteDocument, string) {
	fullPath := filepath.Join(ns.dir, name)
	raw, info, err := readSafeRegularFile(fullPath, proto.NoteMaxBytes)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, proto.FileErrorNoteNotFound
		}
		if strings.Contains(err.Error(), "exceeds limit") {
			return nil, proto.FileErrorTooLarge
		}
		return nil, proto.FileErrorNoteInvalid
	}
	if !utf8.Valid(raw) {
		return nil, proto.FileErrorNoteInvalid
	}
	custom := titles[name]
	derived := deriveNoteTitle(name, raw)
	bodySHA := sha256Hex(raw)
	return &proto.NoteDocument{
		Realm:        ns.realm,
		Name:         name,
		Path:         fullPath,
		Title:        custom,
		DerivedTitle: derived,
		DisplayTitle: effectiveDisplayTitle(custom, derived),
		SHA256:       bodySHA,
		ETag:         proto.NoteDocETag(bodySHA, custom),
		Size:         int64(len(raw)),
		ModTimeMs:    info.ModTime().UnixMilli(),
		Content:      string(raw),
	}, ""
}

func (ns *noteStore) listNotes() (*proto.NoteListResponse, string) {
	ns.mu.Lock()
	defer ns.mu.Unlock()
	ns.maybePruneLocked()

	entries, err := os.ReadDir(ns.dir)
	if err != nil {
		return nil, proto.FileErrorIO
	}
	titles, _ := ns.readTitlesUnlocked()
	items := make([]proto.NoteSummary, 0, min(len(entries), proto.NoteMaxDocs))
	truncated := false
	for _, entry := range entries {
		name := entry.Name()
		if !proto.ValidNoteName(name) {
			continue
		}
		fullPath := filepath.Join(ns.dir, name)
		info, err := os.Lstat(fullPath)
		if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			continue
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || st.Nlink != 1 || info.Size() > proto.NoteMaxBytes {
			continue
		}
		// Read only the first 4 KiB to derive title without hashing/reading up to 500 MiB.
		var peek []byte
		if f, oerr := os.OpenFile(fullPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0); oerr == nil {
			peek, _ = io.ReadAll(io.LimitReader(f, noteDerivedPeekBytes))
			_ = f.Close()
		}
		if !utf8.Valid(peek) && len(peek) < int(info.Size()) {
			// Trim potentially split trailing UTF-8 rune on the 4 KiB boundary.
			for len(peek) > 0 && !utf8.Valid(peek) {
				peek = peek[:len(peek)-1]
			}
		}
		custom := titles[name]
		derived := deriveNoteTitle(name, peek)
		items = append(items, proto.NoteSummary{
			Name:         name,
			Path:         fullPath,
			Title:        custom,
			DerivedTitle: derived,
			DisplayTitle: effectiveDisplayTitle(custom, derived),
			Size:         info.Size(),
			ModTimeMs:    info.ModTime().UnixMilli(),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].ModTimeMs != items[j].ModTimeMs {
			return items[i].ModTimeMs > items[j].ModTimeMs
		}
		return items[i].Name < items[j].Name
	})
	if len(items) > proto.NoteMaxDocs {
		items = items[:proto.NoteMaxDocs]
		truncated = true
	}
	return &proto.NoteListResponse{
		Realm:     ns.realm,
		NotesDir:  ns.dir,
		Items:     items,
		Truncated: truncated,
	}, ""
}

func (ns *noteStore) getNote(name, expectedETag string) (*proto.NoteDocument, string) {
	if !proto.ValidNoteName(name) {
		return nil, proto.FileErrorNoteInvalid
	}
	ns.mu.Lock()
	defer ns.mu.Unlock()
	titles, _ := ns.readTitlesUnlocked()
	doc, code := ns.buildDocUnlocked(name, titles)
	if code != "" {
		return nil, code
	}
	if expectedETag != "" && doc.ETag == expectedETag {
		return &proto.NoteDocument{
			Realm:        doc.Realm,
			Name:         doc.Name,
			Path:         doc.Path,
			Title:        doc.Title,
			DerivedTitle: doc.DerivedTitle,
			DisplayTitle: doc.DisplayTitle,
			SHA256:       doc.SHA256,
			ETag:         doc.ETag,
			Size:         doc.Size,
			ModTimeMs:    doc.ModTimeMs,
			NotModified:  true,
		}, ""
	}
	return doc, ""
}

func (ns *noteStore) putNote(name, mode, expectedSHA string, body []byte) (*proto.NotePutResponse, string) {
	if len(body) > proto.NoteMaxBytes {
		return nil, proto.FileErrorTooLarge
	}
	if !proto.ValidNoteName(name) || !utf8.Valid(body) {
		return nil, proto.FileErrorNoteInvalid
	}
	if mode != "create" && mode != "replace" {
		return nil, proto.FileErrorNoteInvalid
	}
	if mode == "replace" && !proto.ValidNoteSHA256(expectedSHA) {
		return nil, proto.FileErrorNoteInvalid
	}
	ns.mu.Lock()
	defer ns.mu.Unlock()
	// Reclaim expired temp/trash space before quota checks, but defer orphan
	// asset GC until AFTER publishing so an incoming save that restores an old
	// image reference can never race ahead of orphan deletion.
	now := ns.now()
	if ns.lastPrune.IsZero() || now.Sub(ns.lastPrune) >= notePruneInterval {
		ns.pruneTempsAndTrashLocked(now)
	}

	fullPath := filepath.Join(ns.dir, name)
	titles, _ := ns.readTitlesUnlocked()
	activeDocs, totalBytes, uerr := ns.usageStatsLocked()
	if uerr != nil {
		return nil, proto.FileErrorIO
	}

	if mode == "create" {
		if ns.isReservedByRecentTrashLocked(name) {
			return &proto.NotePutResponse{Conflict: true, Code: proto.FileErrorNoteConflict}, ""
		}
		if _, err := os.Lstat(fullPath); err == nil {
			cur, _ := ns.buildDocUnlocked(name, titles)
			return &proto.NotePutResponse{Conflict: true, Code: proto.FileErrorNoteConflict, Current: cur}, ""
		}
		if activeDocs >= proto.NoteMaxDocs || totalBytes+int64(len(body)) > proto.NoteMaxTotalBytes {
			return nil, proto.FileErrorNoteQuota
		}
		if err := atomicWriteInDir(ns.dir, fullPath, body, true); err != nil {
			if errors.Is(err, os.ErrExist) {
				cur, _ := ns.buildDocUnlocked(name, titles)
				return &proto.NotePutResponse{Conflict: true, Code: proto.FileErrorNoteConflict, Current: cur}, ""
			}
			return nil, proto.FileErrorIO
		}
		ns.maybePruneLocked()
		doc, code := ns.buildDocUnlocked(name, titles)
		if code != "" {
			return nil, code
		}
		return &proto.NotePutResponse{Document: doc}, ""
	}

	// Replace mode: strict SHA-256 CAS with no-op idempotent retry shortcut.
	cur, curCode := ns.buildDocUnlocked(name, titles)
	if curCode != "" {
		if curCode == proto.FileErrorNoteNotFound {
			return nil, proto.FileErrorNoteNotFound
		}
		return nil, curCode
	}
	newSHA := sha256Hex(body)
	if cur.SHA256 == newSHA {
		// Content already matches on disk (idempotent retry); skip disk write!
		ns.maybePruneLocked()
		return &proto.NotePutResponse{Document: cur}, ""
	}
	if cur.SHA256 != expectedSHA {
		return &proto.NotePutResponse{Conflict: true, Code: proto.FileErrorNoteConflict, Current: cur}, ""
	}
	growth := int64(len(body)) - cur.Size
	if growth > 0 && totalBytes+growth > proto.NoteMaxTotalBytes {
		return nil, proto.FileErrorNoteQuota
	}
	if err := atomicWriteInDir(ns.dir, fullPath, body, false); err != nil {
		return nil, proto.FileErrorIO
	}
	ns.maybePruneLocked()
	doc, code := ns.buildDocUnlocked(name, titles)
	if code != "" {
		return nil, code
	}
	return &proto.NotePutResponse{Document: doc}, ""
}

func (ns *noteStore) mutateNote(req proto.NoteMutateRequest) (*proto.NoteMutateResponse, string) {
	ns.mu.Lock()
	defer ns.mu.Unlock()
	ns.maybePruneLocked()

	switch req.Action {
	case "set_title":
		if !proto.ValidNoteName(req.Name) || !proto.ValidNoteTitle(req.Title) || req.ExpectedTitle == nil {
			return nil, proto.FileErrorNoteInvalid
		}
		titles, malformed := ns.readTitlesUnlocked()
		doc, code := ns.buildDocUnlocked(req.Name, titles)
		if code != "" {
			return nil, code
		}
		currentTitle := titles[req.Name]
		if currentTitle != *req.ExpectedTitle {
			return &proto.NoteMutateResponse{
				OK:           false,
				Conflict:     true,
				Code:         proto.FileErrorNoteConflict,
				Name:         req.Name,
				Path:         doc.Path,
				CurrentTitle: currentTitle,
				DerivedTitle: doc.DerivedTitle,
				DisplayTitle: doc.DisplayTitle,
			}, ""
		}
		if req.Title == currentTitle {
			// True no-op (including clearing an already-absent custom title):
			// never create or touch .titles.json on disk.
			return &proto.NoteMutateResponse{
				OK:           true,
				Name:         req.Name,
				Path:         doc.Path,
				Title:        req.Title,
				DerivedTitle: doc.DerivedTitle,
				DisplayTitle: effectiveDisplayTitle(req.Title, doc.DerivedTitle),
				ETag:         proto.NoteDocETag(doc.SHA256, req.Title),
			}, ""
		}
		if req.Title == "" {
			delete(titles, req.Name)
		} else {
			titles[req.Name] = req.Title
		}
		if err := ns.writeTitlesUnlocked(titles, malformed, req.Title != "" || malformed, 0); err != nil && !isPostPublishSyncError(err) {
			if errors.Is(err, errNoteQuotaExceeded) {
				return nil, proto.FileErrorNoteQuota
			}
			return nil, proto.FileErrorIO
		}
		return &proto.NoteMutateResponse{
			OK:           true,
			Name:         req.Name,
			Path:         doc.Path,
			Title:        req.Title,
			DerivedTitle: doc.DerivedTitle,
			DisplayTitle: effectiveDisplayTitle(req.Title, doc.DerivedTitle),
			ETag:         proto.NoteDocETag(doc.SHA256, req.Title),
		}, ""

	case "delete":
		if !proto.ValidNoteName(req.Name) || !proto.ValidNoteSHA256(req.ExpectedSHA) {
			return nil, proto.FileErrorNoteInvalid
		}
		titles, malformed := ns.readTitlesUnlocked()
		cur, code := ns.buildDocUnlocked(req.Name, titles)
		if code != "" {
			return nil, code
		}
		if cur.SHA256 != req.ExpectedSHA {
			return &proto.NoteMutateResponse{
				OK:       false,
				Conflict: true,
				Code:     proto.FileErrorNoteConflict,
				Name:     req.Name,
				Current:  cur,
			}, ""
		}
		var randBuf [8]byte
		if _, err := rand.Read(randBuf[:]); err != nil {
			return nil, proto.FileErrorIO
		}
		nowMs := ns.now().UnixMilli()
		trashID := fmt.Sprintf("%d-%s", nowMs, hex.EncodeToString(randBuf[:]))
		trashMdPath := filepath.Join(ns.trashDir, trashID+".md")
		trashMetaPath := filepath.Join(ns.trashDir, trashID+".json")
		prevTitle := titles[req.Name]
		metaBytes, err := json.Marshal(noteTrashMeta{
			V:         1,
			ID:        trashID,
			Name:      req.Name,
			Title:     prevTitle,
			DeletedAt: nowMs,
			SHA256:    cur.SHA256,
		})
		if err != nil {
			return nil, proto.FileErrorIO
		}
		metaPayload := append(metaBytes, '\n')
		if _, totalBytes, uerr := ns.usageStatsLocked(); uerr != nil {
			return nil, proto.FileErrorIO
		} else if totalBytes+int64(len(metaPayload)) > proto.NoteMaxTotalBytes {
			return nil, proto.FileErrorNoteQuota
		}
		if err := atomicWriteInDir(ns.trashDir, trashMetaPath, metaPayload, true); err != nil {
			return nil, proto.FileErrorIO
		}
		srcPath := filepath.Join(ns.dir, req.Name)
		if err := os.Rename(srcPath, trashMdPath); err != nil {
			_ = os.Remove(trashMetaPath)
			return nil, proto.FileErrorIO
		}
		if prevTitle != "" {
			delete(titles, req.Name)
			if err := ns.writeTitlesUnlocked(titles, malformed, malformed, 0); err != nil && !isPostPublishSyncError(err) {
				// Only remove trash metadata if rolling back the Markdown rename
				// actually succeeded; otherwise retain trashMetaPath for recovery.
				if os.Rename(trashMdPath, srcPath) == nil {
					_ = os.Remove(trashMetaPath)
				}
				if errors.Is(err, errNoteQuotaExceeded) {
					return nil, proto.FileErrorNoteQuota
				}
				return nil, proto.FileErrorIO
			}
		}
		_ = syncDir(ns.dir)
		_ = syncDir(ns.trashDir)
		return &proto.NoteMutateResponse{
			OK:            true,
			Name:          req.Name,
			TrashID:       trashID,
			PreviousTitle: prevTitle,
		}, ""

	case "restore":
		if !proto.ValidNoteTrashID(req.TrashID) {
			return nil, proto.FileErrorNoteInvalid
		}
		trashMetaPath := filepath.Join(ns.trashDir, req.TrashID+".json")
		trashMdPath := filepath.Join(ns.trashDir, req.TrashID+".md")
		metaRaw, _, err := readSafeRegularFile(trashMetaPath, 16*1024)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil, proto.FileErrorNoteNotFound
			}
			return nil, proto.FileErrorNoteInvalid
		}
		var meta noteTrashMeta
		if err := json.Unmarshal(metaRaw, &meta); err != nil || meta.V != 1 || !proto.ValidNoteName(meta.Name) {
			return nil, proto.FileErrorNoteInvalid
		}
		trashMdRaw, _, rerr := readSafeRegularFile(trashMdPath, proto.NoteMaxBytes)
		if rerr != nil {
			if errors.Is(rerr, os.ErrNotExist) {
				return nil, proto.FileErrorNoteNotFound
			}
			return nil, proto.FileErrorNoteInvalid
		}
		activeDocs, _, uerr := ns.usageStatsLocked()
		if uerr != nil {
			return nil, proto.FileErrorIO
		}
		if activeDocs >= proto.NoteMaxDocs {
			return nil, proto.FileErrorNoteQuota
		}
		destPath := filepath.Join(ns.dir, meta.Name)
		// Atomic no-replace restore via link(2) + unlink(2) so restore never
		// overwrites a concurrent new file.
		if err := os.Link(trashMdPath, destPath); err != nil {
			if errors.Is(err, os.ErrExist) {
				return &proto.NoteMutateResponse{
					OK:       false,
					Conflict: true,
					Code:     proto.FileErrorNoteConflict,
					Name:     meta.Name,
				}, ""
			}
			return nil, proto.FileErrorIO
		}
		// Persist any restored custom title BEFORE deleting trash metadata so
		// failure cleanly rolls back destPath and leaves trash fully intact.
		// Credit the trash files about to be unlinked so linking destPath
		// doesn't momentarily double-count the restored note against quota.
		titles, malformed := ns.readTitlesUnlocked()
		if meta.Title != "" && proto.ValidNoteTitle(meta.Title) {
			titles[meta.Name] = meta.Title
			trashCredit := int64(len(trashMdRaw)) + int64(len(metaRaw))
			if err := ns.writeTitlesUnlocked(titles, malformed, true, trashCredit); err != nil && !isPostPublishSyncError(err) {
				_ = os.Remove(destPath)
				if errors.Is(err, errNoteQuotaExceeded) {
					return nil, proto.FileErrorNoteQuota
				}
				return nil, proto.FileErrorIO
			}
		}
		_ = os.Remove(trashMdPath)
		_ = os.Remove(trashMetaPath)
		_ = syncDir(ns.dir)
		_ = syncDir(ns.trashDir)

		persistedTitles, _ := ns.readTitlesUnlocked()
		doc, code := ns.buildDocUnlocked(meta.Name, persistedTitles)
		if code != "" {
			return nil, code
		}
		return &proto.NoteMutateResponse{
			OK:           true,
			Name:         doc.Name,
			Path:         doc.Path,
			Title:        doc.Title,
			DerivedTitle: doc.DerivedTitle,
			DisplayTitle: doc.DisplayTitle,
			ETag:         doc.ETag,
			Document:     doc,
		}, ""

	default:
		return nil, proto.FileErrorNoteInvalid
	}
}

// --- Broker Wire Handlers (streamed via FrameData) ---

func writeNoteJSONStream(writer *lockedWriter, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil || len(raw) > proto.NoteMaxWirePayloadBytes {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorTooLarge, Msg: "note payload too large"})
		return
	}
	for off := 0; off < len(raw); off += fileReadChunkBytes {
		end := min(off+fileReadChunkBytes, len(raw))
		if err := writer.frame(proto.FrameData, raw[off:end]); err != nil {
			return
		}
	}
	_ = writer.control(proto.Control{Type: proto.ControlNoteDone})
}

func (s *Server) noteList(writer *lockedWriter) {
	if s.notes == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotesDisabled, Msg: "notes disabled"})
		return
	}
	res, code := s.notes.listNotes()
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "note list failed"})
		return
	}
	writeNoteJSONStream(writer, res)
}

func (s *Server) noteGet(writer *lockedWriter, ctrl proto.Control) {
	if s.notes == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotesDisabled, Msg: "notes disabled"})
		return
	}
	res, code := s.notes.getNote(ctrl.Name, ctrl.ExpectedSHA)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "note read failed"})
		return
	}
	writeNoteJSONStream(writer, res)
}

func (s *Server) notePut(conn net.Conn, writer *lockedWriter, ctrl proto.Control) {
	if s.notes == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotesDisabled, Msg: "notes disabled"})
		return
	}
	var buf bytes.Buffer
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorIO, Msg: "note put read failed"})
			return
		}
		if frame.Type == proto.FrameData {
			if buf.Len()+len(frame.Payload) > ctrl.Bytes || buf.Len()+len(frame.Payload) > proto.NoteMaxBytes {
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorTooLarge, Msg: "note body exceeds declared size"})
				return
			}
			_, _ = buf.Write(frame.Payload)
			continue
		}
		if frame.Type == proto.FrameControl {
			endCtrl, derr := proto.DecodeControl(frame.Payload)
			if derr != nil || endCtrl.Type != proto.ControlNotePutEnd {
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "invalid note_put terminator"})
				return
			}
			break
		}
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "unexpected frame during note_put"})
		return
	}
	if buf.Len() != ctrl.Bytes {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "note body length mismatch"})
		return
	}
	res, code := s.notes.putNote(ctrl.Name, ctrl.Mode, ctrl.ExpectedSHA, buf.Bytes())
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "note save failed"})
		return
	}
	writeNoteJSONStream(writer, res)
}

func (s *Server) noteMutate(conn net.Conn, writer *lockedWriter, ctrl proto.Control) {
	if s.notes == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNotesDisabled, Msg: "notes disabled"})
		return
	}
	var buf bytes.Buffer
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorIO, Msg: "note mutate read failed"})
			return
		}
		if frame.Type == proto.FrameData {
			if buf.Len()+len(frame.Payload) > ctrl.Bytes || buf.Len()+len(frame.Payload) > proto.NoteMaxMutateBytes {
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorTooLarge, Msg: "note mutate payload too large"})
				return
			}
			_, _ = buf.Write(frame.Payload)
			continue
		}
		if frame.Type == proto.FrameControl {
			endCtrl, derr := proto.DecodeControl(frame.Payload)
			if derr != nil || endCtrl.Type != proto.ControlNoteMutateEnd {
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "invalid note_mutate terminator"})
				return
			}
			break
		}
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "unexpected frame during note_mutate"})
		return
	}
	if buf.Len() != ctrl.Bytes {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "note mutate length mismatch"})
		return
	}
	var req proto.NoteMutateRequest
	dec := json.NewDecoder(bytes.NewReader(buf.Bytes()))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "invalid note mutate payload"})
		return
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorNoteInvalid, Msg: "trailing note mutate data"})
		return
	}
	res, code := s.notes.mutateNote(req)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "note mutate failed"})
		return
	}
	writeNoteJSONStream(writer, res)
}
