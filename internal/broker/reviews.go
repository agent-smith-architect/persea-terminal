package broker

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"regexp"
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
	reviewMaxDocBytes        = 1 << 20
	reviewMaxPayloadBytes    = 4 << 20
	reviewMaxMutateBytes     = 512 * 1024
	reviewMaxThreadsPerDoc   = 200
	reviewMaxRepliesPerThrd  = 100
	reviewMaxAppliedOps      = 64
	reviewMaxCommentRunes    = 8000
	reviewMaxCommentBytes    = 32768
	reviewMaxSuggestionRunes = 4000
	reviewMaxSuggestionBytes = 16384
	reviewMaxReplyRunes      = 4000
	reviewMaxReplyBytes      = 16384
	reviewMaxExactRunes      = 2000
	reviewMaxExactBytes      = 8192
	reviewMaxContextRunes    = 64
	reviewMaxContextBytes    = 256
	reviewMaxHeadingRunes    = 200
	reviewMaxHeadingBytes    = 512
	reviewMaxDisplayName     = 64
	reviewMaxDocsListed      = 500
	reviewTransferTimeout    = 15 * time.Second
	reviewLockPollInterval   = 20 * time.Millisecond
	reviewEmptyRetention     = 24 * time.Hour
	reviewResolvedRetention  = 30 * 24 * time.Hour
	reviewTempRetention      = 1 * time.Hour
	reviewPruneInterval      = 24 * time.Hour
)

var (
	reviewOpIDRE    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{5,63}$`)
	reviewThreadIDRE = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{1,31}$`)
	reviewDocKeyRE  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// reviewStore manages durable, out-of-tree review documents owned by one realm
// broker under an exact-0700 directory outside all read-only file_browser roots.
// Cross-process safety (e.g. a decoupled viewer running under the same UID) is
// ensured via advisory flock(2) on a stable sibling `<docKey>.lock` inode and
// O_EXCL + fsync + rename + dir-fsync atomic replacement of `<docKey>.json`
// and its generated `<docKey>.review.md` projection.
type docMutexEntry struct {
	sem  chan struct{}
	refs int
}

type reviewStore struct {
	realm       string
	dir         string
	docsDir     string
	fb          *fileBrowser
	lockMapMu   sync.Mutex
	docLocks    map[string]*docMutexEntry // per-document lock ordering before flock
	lastPruneMu sync.Mutex
	lastPrune   time.Time
	now         func() time.Time
}

func pathOverlapsStrict(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ca, cb := filepath.Clean(a), filepath.Clean(b)
	if ca == cb {
		return true
	}
	return strings.HasPrefix(ca, cb+string(filepath.Separator)) || strings.HasPrefix(cb, ca+string(filepath.Separator))
}

func validateReviewDirectory(dir string, uid uint32) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != uid {
		return fmt.Errorf("review directory %q must be broker-owned", dir)
	}
	protected := info.Mode() & (os.ModePerm | os.ModeSetuid | os.ModeSetgid | os.ModeSticky)
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || protected != 0700 {
		return fmt.Errorf("review directory %q must be a real directory with exact mode 0700", dir)
	}
	return nil
}

func validateReviewAncestors(dir string, uid uint32) error {
	cursor := filepath.Dir(dir)
	for {
		info, err := os.Lstat(cursor)
		if err != nil {
			return fmt.Errorf("stat review ancestor %q: %w", cursor, err)
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("review ancestor %q must be a real directory (not symlink)", cursor)
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || (st.Uid != 0 && st.Uid != uid) {
			return fmt.Errorf("review ancestor %q must be owned by root or broker UID", cursor)
		}
		if info.Mode()&os.ModeSticky == 0 && info.Mode().Perm()&0022 != 0 {
			return fmt.Errorf("review ancestor %q must not be group- or other-writable", cursor)
		}
		if cursor == "/" {
			break
		}
		next := filepath.Dir(cursor)
		if next == cursor {
			break
		}
		cursor = next
	}
	return nil
}

func newReviewStore(realm, dir string, fb *fileBrowser) (*reviewStore, error) {
	if dir == "" || !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return nil, fmt.Errorf("review directory must be a clean absolute path")
	}
	if fb == nil {
		return nil, fmt.Errorf("review store requires an enabled file browser")
	}
	uid := uint32(os.Geteuid())
	if err := validateReviewAncestors(dir, uid); err != nil {
		return nil, err
	}
	if err := validateReviewDirectory(dir, uid); err != nil {
		return nil, err
	}
	resDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, fmt.Errorf("resolve review directory %q: %w", dir, err)
	}
	for _, r := range fb.roots {
		if pathOverlapsStrict(dir, r.path) || pathOverlapsStrict(resDir, r.path) {
			return nil, fmt.Errorf("review directory %q overlaps browse root %q", dir, r.path)
		}
		if resRoot, rerr := filepath.EvalSymlinks(r.path); rerr == nil {
			if pathOverlapsStrict(dir, resRoot) || pathOverlapsStrict(resDir, resRoot) {
				return nil, fmt.Errorf("review directory %q overlaps resolved browse root %q", dir, resRoot)
			}
		}
	}
	docsDir := filepath.Join(dir, "docs")
	if _, lerr := os.Lstat(docsDir); errors.Is(lerr, os.ErrNotExist) {
		if mkErr := os.Mkdir(docsDir, 0700); mkErr != nil && !errors.Is(mkErr, os.ErrExist) {
			return nil, mkErr
		}
	}
	if err := validateReviewDirectory(docsDir, uid); err != nil {
		return nil, err
	}
	store := &reviewStore{
		realm:    realm,
		dir:      dir,
		docsDir:  docsDir,
		fb:       fb,
		docLocks: make(map[string]*docMutexEntry),
		now:      func() time.Time { return time.Now().UTC() },
	}
	store.maybePruneStaleDocs()
	return store, nil
}

type authorizedSource struct {
	root          *browserRoot
	absPath       string
	canonicalPath string
	displayPath   string
	docKey        string
	rawBytes      []byte
	sha256Hex     string
	truncated     bool
	isBinary      bool
}

func sha256HexBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func reviewDocKey(canonicalPath string) string {
	return sha256HexBytes([]byte(canonicalPath))
}

func (rs *reviewStore) authorizeSource(rawPath string, readBytes bool) (*authorizedSource, string) {
	absPath, ok := validateRequestedFilePath(rawPath)
	if !ok {
		return nil, proto.FileErrorInvalidPath
	}
	r, rel, ok := rs.fb.resolveRoot(absPath)
	if !ok {
		return nil, proto.FileErrorOutsideRoots
	}
	root, code := rs.fb.rootHandle(r)
	if code != "" {
		return nil, code
	}
	f, info, code := openConfined(root, rel)
	if code != "" {
		return nil, code
	}
	defer f.Close()
	if !info.Mode().IsRegular() {
		return nil, proto.FileErrorNotAFile
	}

	resolvedRoot, err := filepath.EvalSymlinks(r.path)
	if err != nil {
		resolvedRoot = r.path
	}
	// Derive canonical identity strictly from the ALREADY-OPEN confined FD
	// (`/proc/self/fd/<fd>`) and fail closed if the descriptor lookup fails,
	// so a concurrent rename can never bind one file's bytes to another docKey.
	// Distinguish kernel's " (deleted)" suffix via fstat Nlink == 0 so a real
	// file literally named `notes (deleted)` remains valid.
	var fdStat syscall.Stat_t
	if err := syscall.Fstat(int(f.Fd()), &fdStat); err != nil {
		return nil, proto.FileErrorIO
	}
	if fdStat.Nlink == 0 {
		return nil, proto.FileErrorNotFound
	}
	canonicalPath, fdErr := os.Readlink(fmt.Sprintf("/proc/self/fd/%d", f.Fd()))
	if fdErr != nil || !filepath.IsAbs(canonicalPath) {
		return nil, proto.FileErrorIO
	}
	canonicalPath = filepath.Clean(canonicalPath)
	if !pathOverlapsStrict(canonicalPath, resolvedRoot) || canonicalPath == resolvedRoot {
		return nil, proto.FileErrorOutsideRoots
	}

	out := &authorizedSource{
		root:          r,
		absPath:       absPath,
		canonicalPath: canonicalPath,
		displayPath:   absPath,
		docKey:        reviewDocKey(canonicalPath),
	}
	if readBytes {
		maxBytes := rs.fb.maxPreviewBytes
		if maxBytes <= 0 {
			maxBytes = config.DefaultFileBrowserMaxPreviewBytes
		}
		if info.Size() > maxBytes {
			out.truncated = true
			buf, rerr := io.ReadAll(io.LimitReader(f, maxBytes))
			if rerr != nil {
				return nil, proto.FileErrorIO
			}
			out.rawBytes = buf
		} else {
			buf, rerr := io.ReadAll(io.LimitReader(f, maxBytes+1))
			if rerr != nil {
				return nil, proto.FileErrorIO
			}
			if int64(len(buf)) > maxBytes {
				out.truncated = true
				out.rawBytes = buf[:maxBytes]
			} else {
				out.rawBytes = buf
				out.sha256Hex = sha256HexBytes(buf)
			}
		}
		out.isBinary = sniffInlineMediaMIME(out.rawBytes) != "" || isBinarySample(out.rawBytes, !out.truncated)
	}
	return out, ""
}

func (rs *reviewStore) acquireDocMutexContext(ctx context.Context, docKey string) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	rs.lockMapMu.Lock()
	entry := rs.docLocks[docKey]
	if entry == nil {
		entry = &docMutexEntry{sem: make(chan struct{}, 1)}
		rs.docLocks[docKey] = entry
	}
	entry.refs++
	rs.lockMapMu.Unlock()

	releaseRef := func() {
		rs.lockMapMu.Lock()
		entry.refs--
		if entry.refs == 0 && rs.docLocks[docKey] == entry {
			delete(rs.docLocks, docKey)
		}
		rs.lockMapMu.Unlock()
	}

	select {
	case <-ctx.Done():
		releaseRef()
		return nil, ctx.Err()
	case entry.sem <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-entry.sem
			releaseRef()
			return nil, err
		}
		return func() {
			<-entry.sem
			releaseRef()
		}, nil
	}
}

func (rs *reviewStore) withDocLock(docKey string, fn func() error) error {
	ctx, cancel := context.WithTimeout(context.Background(), reviewTransferTimeout)
	defer cancel()
	return rs.withDocLockContext(ctx, docKey, fn)
}

func (rs *reviewStore) withDocLockContext(ctx context.Context, docKey string, fn func() error) error {
	if !reviewDocKeyRE.MatchString(docKey) {
		return errors.New("invalid review doc key")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	releaseMu, err := rs.acquireDocMutexContext(ctx, docKey)
	if err != nil {
		return err
	}
	defer releaseMu()

	lockPath := filepath.Join(rs.docsDir, docKey+".lock")
	lf, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lf.Close()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		flockErr := syscall.Flock(int(lf.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if flockErr == nil {
			break
		}
		if !errors.Is(flockErr, syscall.EWOULDBLOCK) && !errors.Is(flockErr, syscall.EAGAIN) {
			return flockErr
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(reviewLockPollInterval):
		}
	}
	defer func() { _ = syscall.Flock(int(lf.Fd()), syscall.LOCK_UN) }()
	if err := ctx.Err(); err != nil {
		return err
	}
	return fn()
}

func (rs *reviewStore) docJSONPath(docKey string) string {
	return filepath.Join(rs.docsDir, docKey+".json")
}

func (rs *reviewStore) docMDPath(docKey string) string {
	return filepath.Join(rs.docsDir, docKey+".review.md")
}

func (rs *reviewStore) docLockPath(docKey string) string {
	return filepath.Join(rs.docsDir, docKey+".lock")
}

func (rs *reviewStore) readDocUnlocked(docKey string) (*proto.ReviewDocument, bool, error) {
	p := rs.docJSONPath(docKey)
	f, err := os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, false, nil
		}
		return nil, false, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if !info.Mode().IsRegular() || info.Size() > reviewMaxDocBytes {
		return nil, false, fmt.Errorf("review document invalid or oversized")
	}
	raw, err := io.ReadAll(io.LimitReader(f, reviewMaxDocBytes+1))
	if err != nil || len(raw) > reviewMaxDocBytes {
		return nil, false, fmt.Errorf("review document read failed")
	}
	var doc proto.ReviewDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, false, err
	}
	if doc.SchemaVersion != proto.ReviewSchemaVersion {
		return nil, false, fmt.Errorf("unsupported review schema version %d", doc.SchemaVersion)
	}
	// Reject misplaced or tampered records whose embedded doc_key or
	// canonical_path digest disagrees with the locked filename key!
	if doc.DocKey != docKey || doc.CanonicalPath == "" || reviewDocKey(doc.CanonicalPath) != docKey {
		return nil, false, fmt.Errorf("review document key/path mismatch for %s", docKey)
	}
	if doc.Threads == nil {
		doc.Threads = []proto.ReviewThread{}
	}
	for i := range doc.Threads {
		if doc.Threads[i].Replies == nil {
			doc.Threads[i].Replies = []proto.ReviewReply{}
		}
	}
	return &doc, true, nil
}

func (rs *reviewStore) atomicWriteFileUnlocked(targetPath string, data []byte) error {
	var randBuf [8]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return err
	}
	tmpPath := filepath.Join(rs.docsDir, ".tmp-"+hex.EncodeToString(randBuf[:]))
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
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return err
	}
	cleanup = false
	dirF, err := os.Open(rs.docsDir)
	if err != nil {
		return fmt.Errorf("open review dir for fsync: %w", err)
	}
	syncErr := dirF.Sync()
	closeErr := dirF.Close()
	if syncErr != nil {
		return fmt.Errorf("fsync review dir: %w", syncErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close review dir: %w", closeErr)
	}
	return nil
}

// replaceFileNoSyncUnlocked atomically writes a derived, regeneratable file
// (such as `.review.md`) via temp file + rename WITHOUT calling f.Sync or
// dirF.Sync. Canonical durability belongs to the fsynced `.json` document; if
// power is lost before the OS flushes `.review.md`, it self-heals on read.
func (rs *reviewStore) replaceFileNoSyncUnlocked(targetPath string, data []byte) error {
	var randBuf [8]byte
	if _, err := rand.Read(randBuf[:]); err != nil {
		return err
	}
	tmpPath := filepath.Join(rs.docsDir, ".tmp-"+hex.EncodeToString(randBuf[:]))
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
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func reviewMDMetaComment(rev uint64) string {
	return fmt.Sprintf("<!-- persea-review-meta rev=%d -->", rev)
}

func reviewMDMatchesMeta(mdPath string, rev uint64) bool {
	f, err := os.OpenFile(mdPath, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	buf := make([]byte, 256)
	n, _ := f.Read(buf)
	if n == 0 {
		return false
	}
	return strings.Contains(string(buf[:n]), reviewMDMetaComment(rev))
}

func clearEphemeralDiskStates(doc *proto.ReviewDocument) {
	if doc == nil {
		return
	}
	for i := range doc.Threads {
		doc.Threads[i].DiskState = ""
	}
}

// refreshProjectionBestEffort updates the derived `<docKey>.review.md` cache
// strictly from canonical JSON (keyed on revision only — never source SHA or
// ephemeral disk_state), with zero fsyncs. Errors are logged and never fail an
// already-committed canonical JSON mutation.
func (rs *reviewStore) refreshProjectionBestEffort(docKey string, doc *proto.ReviewDocument) string {
	mdPath := rs.docMDPath(docKey)
	if doc == nil || len(doc.Threads) == 0 || doc.Revision == 0 {
		_ = os.Remove(mdPath)
		return ""
	}
	if reviewMDMatchesMeta(mdPath, doc.Revision) {
		return mdPath
	}
	cleanCopy := *doc
	cleanCopy.Threads = make([]proto.ReviewThread, len(doc.Threads))
	copy(cleanCopy.Threads, doc.Threads)
	clearEphemeralDiskStates(&cleanCopy)
	md := renderReviewMarkdown(&cleanCopy, rs.realm, "")
	if err := rs.replaceFileNoSyncUnlocked(mdPath, []byte(md)); err != nil {
		log.Printf("component=broker event=review_projection_write_failed doc=%s err=%v", docKey[:min(12, len(docKey))], err)
	}
	return mdPath
}

func (rs *reviewStore) writeDocAndProjectionUnlocked(docKey string, doc *proto.ReviewDocument) (string, error) {
	if !reviewDocKeyRE.MatchString(docKey) || doc.DocKey != docKey || reviewDocKey(doc.CanonicalPath) != docKey {
		return "", fmt.Errorf("refusing review write with mismatched doc_key")
	}
	// Strip ephemeral DiskState before persisting canonical JSON so stale
	// disk_state values are never stored on disk.
	clearEphemeralDiskStates(doc)
	rawJSON, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return "", err
	}
	rawJSON = append(rawJSON, '\n')
	if len(rawJSON) > reviewMaxDocBytes {
		return "", fmt.Errorf("review document exceeds maximum size")
	}
	if err := rs.atomicWriteFileUnlocked(rs.docJSONPath(docKey), rawJSON); err != nil {
		return "", err
	}
	return rs.refreshProjectionBestEffort(docKey, doc), nil
}

func (rs *reviewStore) docTimestamp(doc *proto.ReviewDocument, jsonPath string) time.Time {
	if doc != nil && doc.UpdatedAt != "" {
		if ts, err := time.Parse(time.RFC3339Nano, doc.UpdatedAt); err == nil {
			return ts
		}
		if ts, err := time.Parse(time.RFC3339, doc.UpdatedAt); err == nil {
			return ts
		}
	}
	if info, err := os.Lstat(jsonPath); err == nil {
		return info.ModTime().UTC()
	}
	return rs.now()
}

func (rs *reviewStore) maybePruneStaleDocs() {
	now := rs.now()
	rs.lastPruneMu.Lock()
	if !rs.lastPrune.IsZero() && now.Sub(rs.lastPrune) < reviewPruneInterval {
		rs.lastPruneMu.Unlock()
		return
	}
	rs.lastPrune = now
	rs.lastPruneMu.Unlock()
	_, _ = rs.pruneStaleDocs()
}

// pruneStaleDocs reclaims empty documents older than reviewEmptyRetention (24h)
// and fully-resolved documents older than reviewResolvedRetention (30d).
// Any document with at least one open thread is never auto-pruned.
func (rs *reviewStore) pruneStaleDocs() (int, error) {
	entries, err := os.ReadDir(rs.docsDir)
	if err != nil {
		return 0, err
	}
	now := rs.now()
	pruned := 0
	liveKeys := make(map[string]bool)
	for _, de := range entries {
		name := de.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		docKey := strings.TrimSuffix(name, ".json")
		if !reviewDocKeyRE.MatchString(docKey) {
			continue
		}
		liveKeys[docKey] = true
		removed := false
		_ = rs.withDocLock(docKey, func() error {
			doc, exists, rerr := rs.readDocUnlocked(docKey)
			if rerr != nil || !exists {
				return nil
			}
			age := now.Sub(rs.docTimestamp(doc, rs.docJSONPath(docKey)))
			prunable := false
			if len(doc.Threads) == 0 {
				prunable = age >= reviewEmptyRetention
			} else {
				allResolved := true
				for _, th := range doc.Threads {
					if th.Status != "resolved" {
						allResolved = false
						break
					}
				}
				prunable = allResolved && age >= reviewResolvedRetention
			}
			if !prunable {
				return nil
			}
			_ = os.Remove(rs.docMDPath(docKey))
			if rmErr := os.Remove(rs.docJSONPath(docKey)); rmErr == nil || errors.Is(rmErr, os.ErrNotExist) {
				removed = true
			}
			return nil
		})
		if removed {
			delete(liveKeys, docKey)
			pruned++
		}
	}
	// Sweep aged orphan .lock files that no longer have a .json document.
	for _, de := range entries {
		name := de.Name()
		if !strings.HasSuffix(name, ".lock") {
			continue
		}
		docKey := strings.TrimSuffix(name, ".lock")
		if !reviewDocKeyRE.MatchString(docKey) || liveKeys[docKey] {
			continue
		}
		if _, err := os.Lstat(rs.docJSONPath(docKey)); err == nil {
			continue
		}
		rs.lockMapMu.Lock()
		_, busy := rs.docLocks[docKey]
		rs.lockMapMu.Unlock()
		if busy {
			continue
		}
		lockPath := rs.docLockPath(docKey)
		info, lerr := os.Lstat(lockPath)
		if lerr != nil || info.Mode()&os.ModeSymlink != 0 || now.Sub(info.ModTime().UTC()) < reviewEmptyRetention {
			continue
		}
		lf, oerr := os.OpenFile(lockPath, os.O_RDWR|syscall.O_NOFOLLOW, 0600)
		if oerr != nil {
			continue
		}
		if syscall.Flock(int(lf.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) == nil {
			// Verify the locked fd still refers to the same directory entry inode
			// before unlinking so two processes can never lock separate inodes.
			var fdSt, pathSt syscall.Stat_t
			sameInode := syscall.Fstat(int(lf.Fd()), &fdSt) == nil &&
				syscall.Lstat(lockPath, &pathSt) == nil &&
				fdSt.Dev == pathSt.Dev && fdSt.Ino == pathSt.Ino
			if sameInode {
				if _, jerr := os.Lstat(rs.docJSONPath(docKey)); errors.Is(jerr, os.ErrNotExist) {
					_ = os.Remove(lockPath)
				}
			}
			_ = syscall.Flock(int(lf.Fd()), syscall.LOCK_UN)
		}
		_ = lf.Close()
	}
	// Sweep aged crash-leftover `.tmp-*` files older than 1 hour.
	for _, de := range entries {
		name := de.Name()
		if !strings.HasPrefix(name, ".tmp-") {
			continue
		}
		tmpPath := filepath.Join(rs.docsDir, name)
		info, lerr := os.Lstat(tmpPath)
		if lerr != nil || info.Mode()&os.ModeSymlink != 0 || info.IsDir() {
			continue
		}
		if now.Sub(info.ModTime().UTC()) >= reviewTempRetention {
			_ = os.Remove(tmpPath)
		}
	}
	return pruned, nil
}

func generateReviewID(prefix string) (string, error) {
	var buf [4]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return prefix + "_" + hex.EncodeToString(buf[:]), nil
}

func computeThreadDiskState(th *proto.ReviewThread, src *authorizedSource) string {
	if src == nil {
		return "file_missing"
	}
	if src.isBinary || src.truncated {
		return ""
	}
	text := string(src.rawBytes)
	if th.SourceSpan != nil {
		if th.Kind == "suggestion" && th.Suggestion != nil && th.SourceSpan.ExpectedAfterSHA256 != "" && src.sha256Hex != "" && src.sha256Hex == th.SourceSpan.ExpectedAfterSHA256 {
			return "applied_exact"
		}
		if src.sha256Hex != "" && src.sha256Hex == th.SourceSpan.BaseSHA256 {
			return "unchanged"
		}
		if th.Kind == "suggestion" && th.Suggestion != nil {
			sug := *th.Suggestion
			if sug != "" {
				if isLikelyApplied(text, sug, th.SourceSpan.OriginalText, th.Anchor.Prefix, th.Anchor.Suffix) {
					return "likely_applied"
				}
			} else if th.Anchor.Prefix != "" && th.Anchor.Suffix != "" {
				combined := th.Anchor.Prefix + th.Anchor.Suffix
				if strings.Count(text, combined) == 1 && !strings.Contains(text, th.Anchor.Prefix+th.SourceSpan.OriginalText+th.Anchor.Suffix) {
					return "likely_applied"
				}
			}
		}
		return "file_changed"
	}
	if th.Anchor.Kind == "quote" && th.Anchor.Exact != "" {
		if strings.Contains(text, th.Anchor.Exact) {
			return "unchanged"
		}
		if th.Kind == "suggestion" && th.Suggestion != nil && *th.Suggestion != "" {
			if isLikelyApplied(text, *th.Suggestion, th.Anchor.Exact, th.Anchor.Prefix, th.Anchor.Suffix) {
				return "likely_applied"
			}
		}
		return "file_changed"
	}
	return ""
}

func isLikelyApplied(text, suggestion, original, prefix, suffix string) bool {
	if suggestion == "" {
		return false
	}
	// Always require surrounding anchor context so an unrelated occurrence of
	// the replacement text elsewhere in the file cannot trigger a false badge.
	if prefix == "" && suffix == "" {
		return false
	}
	if original != "" && strings.Contains(text, prefix+original+suffix) {
		return false
	}
	pattern := prefix + suggestion + suffix
	return strings.Count(text, pattern) == 1
}

func enrichDocDiskStates(doc *proto.ReviewDocument, src *authorizedSource) {
	for i := range doc.Threads {
		doc.Threads[i].DiskState = computeThreadDiskState(&doc.Threads[i], src)
	}
}

func safeFenceFor(text string) string {
	maxRun := 2
	run := 0
	for i := 0; i < len(text); i++ {
		if text[i] == '`' {
			run++
			if run > maxRun {
				maxRun = run
			}
		} else {
			run = 0
		}
	}
	return strings.Repeat("`", maxRun+1)
}

func safeInlineBackticks(text string) string {
	maxRun := 0
	run := 0
	for i := 0; i < len(text); i++ {
		if text[i] == '`' {
			run++
			if run > maxRun {
				maxRun = run
			}
		} else {
			run = 0
		}
	}
	fence := strings.Repeat("`", maxRun+1)
	pad := ""
	if strings.HasPrefix(text, "`") || strings.HasSuffix(text, "`") || strings.HasPrefix(text, " ") || strings.HasSuffix(text, " ") {
		pad = " "
	}
	return fence + pad + text + pad + fence
}

func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}

func renderReviewMarkdown(doc *proto.ReviewDocument, realm, currentSHA string) string {
	var b strings.Builder
	b.WriteString("<!-- Generated by Persea review store — DO NOT EDIT THIS FILE; edit the source file below instead. -->\n")
	b.WriteString(reviewMDMetaComment(doc.Revision) + "\n\n")
	fmt.Fprintf(&b, "# Review Notes: %s\n\n", safeInlineBackticks(doc.CanonicalPath))
	openCount := 0
	resolvedCount := 0
	for _, th := range doc.Threads {
		if th.Status == "resolved" {
			resolvedCount++
		} else {
			openCount++
		}
	}
	fmt.Fprintf(&b, "- **Source file (editable):** %s\n", safeInlineBackticks(doc.CanonicalPath))
	if realm != "" {
		fmt.Fprintf(&b, "- **Realm:** `%s`\n", realm)
	}
	fmt.Fprintf(&b, "- **Review revision:** `r%d` · **Open:** %d · **Resolved:** %d\n", doc.Revision, openCount, resolvedCount)
	if currentSHA != "" {
		fmt.Fprintf(&b, "- **Current file SHA-256:** `%s`\n", currentSHA[:min(16, len(currentSHA))])
	}
	quotedPath := shellSingleQuote(doc.CanonicalPath)
	fmt.Fprintf(&b, "- **Agent CLI:** %s · %s · %s\n\n",
		safeInlineBackticks("persea-terminal agent review show --path "+quotedPath),
		safeInlineBackticks("persea-terminal agent review reply --path "+quotedPath+" --thread <id> --body '...'"),
		safeInlineBackticks("persea-terminal agent review resolve --path "+quotedPath+" --thread <id>"))

	writeThreads := func(title, wantStatus string) {
		var list []proto.ReviewThread
		for _, th := range doc.Threads {
			if (wantStatus == "resolved") == (th.Status == "resolved") {
				list = append(list, th)
			}
		}
		if len(list) == 0 {
			return
		}
		fmt.Fprintf(&b, "## %s (%d)\n\n", title, len(list))
		for _, th := range list {
			locParts := []string{}
			if th.SourceSpan != nil && th.SourceSpan.LineStart > 0 {
				if th.SourceSpan.LineEnd > th.SourceSpan.LineStart {
					locParts = append(locParts, fmt.Sprintf("`L%d-L%d`", th.SourceSpan.LineStart, th.SourceSpan.LineEnd))
				} else {
					locParts = append(locParts, fmt.Sprintf("`L%d`", th.SourceSpan.LineStart))
				}
			} else if th.Anchor.StartLine > 0 {
				if th.Anchor.EndLine > th.Anchor.StartLine {
					locParts = append(locParts, fmt.Sprintf("`L%d-L%d`", th.Anchor.StartLine, th.Anchor.EndLine))
				} else {
					locParts = append(locParts, fmt.Sprintf("`L%d`", th.Anchor.StartLine))
				}
			}
			if th.Anchor.SectionHeading != "" {
				locParts = append(locParts, fmt.Sprintf("(§ %s)", safeInlineBackticks(th.Anchor.SectionHeading)))
			}
			if th.DiskState != "" && th.DiskState != "unchanged" {
				locParts = append(locParts, fmt.Sprintf("[%s]", th.DiskState))
			}
			locSuffix := ""
			if len(locParts) > 0 {
				locSuffix = " " + strings.Join(locParts, " ")
			}
			fmt.Fprintf(&b, "### [%s] (%s · %s)%s\n\n", th.ID, th.Kind, th.Status, locSuffix)

			orig := th.Anchor.Exact
			if th.SourceSpan != nil && th.SourceSpan.OriginalText != "" {
				orig = th.SourceSpan.OriginalText
			}
			if th.Kind == "suggestion" && th.Suggestion != nil {
				sug := *th.Suggestion
				if orig != "" {
					if sug == "" {
						fmt.Fprintf(&b, "**Suggested deletion** of:\n")
						fence := safeFenceFor(orig)
						fmt.Fprintf(&b, "%stext\n%s\n%s\n\n", fence, orig, fence)
					} else if !strings.Contains(orig, "\n") && !strings.Contains(sug, "\n") && !strings.Contains(orig, "~>") && !strings.Contains(sug, "~>") && !strings.Contains(orig, "~~}") && !strings.Contains(sug, "~~}") {
						fmt.Fprintf(&b, "**Suggested edit:** %s\n\n", safeInlineBackticks("{~~"+orig+"~>"+sug+"~~}"))
					} else {
						fence := safeFenceFor(orig + "\n" + sug)
						fmt.Fprintf(&b, "**Original:**\n%stext\n%s\n%s\n\n**Suggested replacement:**\n%stext\n%s\n%s\n\n", fence, orig, fence, fence, sug, fence)
					}
				}
			} else if orig != "" {
				if !strings.Contains(orig, "\n") && len(orig) <= 220 {
					fmt.Fprintf(&b, "> %s\n\n", safeInlineBackticks(orig))
				} else {
					fence := safeFenceFor(orig)
					fmt.Fprintf(&b, "%stext\n%s\n%s\n\n", fence, orig, fence)
				}
			}

			if strings.TrimSpace(th.Comment) != "" {
				fmt.Fprintf(&b, "**Comment** (%s · %s):\n%s\n\n", formatActorLabel(th.CreatedBy), th.CreatedAt, strings.TrimSpace(th.Comment))
			}
			if len(th.Replies) > 0 {
				b.WriteString("**Replies:**\n")
				for _, rep := range th.Replies {
					fmt.Fprintf(&b, "- **%s** (%s): %s\n", formatActorLabel(rep.Author), rep.CreatedAt, strings.TrimSpace(rep.Body))
				}
				b.WriteString("\n")
			}
		}
	}

	writeThreads("Open Threads", "open")
	writeThreads("Resolved Threads", "resolved")
	return b.String()
}

func formatActorLabel(a proto.ReviewActor) string {
	if a.DisplayName != "" {
		return fmt.Sprintf("%s [%s:%s]", a.DisplayName, a.ActorType, a.ActorID)
	}
	if a.ActorID != "" {
		return fmt.Sprintf("%s:%s", a.ActorType, a.ActorID)
	}
	return a.ActorType
}

// buildCriticMarkupProjection emits a read-only whole-file CriticMarkup view
// ONLY when the source file is unchanged relative to every open anchored
// thread's base_sha256 AND all open source spans are non-overlapping.
func buildCriticMarkupProjection(doc *proto.ReviewDocument, src *authorizedSource) (string, string) {
	if src == nil || src.truncated || src.isBinary || src.sha256Hex == "" {
		return "", "source file is unavailable, binary, or truncated"
	}
	type spanItem struct {
		start int
		end   int
		th    proto.ReviewThread
	}
	var items []spanItem
	var fileComments []proto.ReviewThread
	for _, th := range doc.Threads {
		if th.Status == "resolved" {
			continue
		}
		if th.SourceSpan == nil {
			if th.Anchor.Kind == "file" {
				fileComments = append(fileComments, th)
				continue
			}
			return "", fmt.Sprintf("thread %s lacks an exact source byte span; use structured REVIEW.md", th.ID)
		}
		if th.SourceSpan.BaseSHA256 != src.sha256Hex {
			return "", fmt.Sprintf("source file changed since thread %s was anchored; use structured REVIEW.md", th.ID)
		}
		if th.SourceSpan.StartByte < 0 || th.SourceSpan.EndByte < th.SourceSpan.StartByte || th.SourceSpan.EndByte > len(src.rawBytes) {
			return "", fmt.Sprintf("thread %s has an invalid byte range", th.ID)
		}
		if th.Kind == "suggestion" && th.Suggestion != nil {
			if strings.Contains(*th.Suggestion, "~>") || strings.Contains(*th.Suggestion, "~~}") || strings.Contains(th.SourceSpan.OriginalText, "~>") || strings.Contains(th.SourceSpan.OriginalText, "~~}") {
				return "", fmt.Sprintf("thread %s contains CriticMarkup delimiter characters; use structured REVIEW.md", th.ID)
			}
		}
		items = append(items, spanItem{start: th.SourceSpan.StartByte, end: th.SourceSpan.EndByte, th: th})
	}
	if len(items) == 0 && len(fileComments) == 0 {
		return "", "no open review threads on this file"
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].start != items[j].start {
			return items[i].start < items[j].start
		}
		return items[i].end < items[j].end
	})
	for i := 1; i < len(items); i++ {
		if items[i].start < items[i-1].end {
			return "", fmt.Sprintf("open threads %s and %s overlap; use structured REVIEW.md", items[i-1].th.ID, items[i].th.ID)
		}
	}

	var out strings.Builder
	fmt.Fprintf(&out, "<!-- READ-ONLY CriticMarkup export for %s (rev %d) — DO NOT EDIT THIS COPY -->\n", doc.CanonicalPath, doc.Revision)
	for _, fc := range fileComments {
		fmt.Fprintf(&out, "{>>[%s overall] %s<<}\n", fc.ID, sanitizeCriticComment(fc.Comment))
	}
	cursor := 0
	for _, it := range items {
		out.Write(src.rawBytes[cursor:it.start])
		orig := string(src.rawBytes[it.start:it.end])
		if it.th.Kind == "suggestion" && it.th.Suggestion != nil {
			if *it.th.Suggestion == "" {
				fmt.Fprintf(&out, "{--%s--}", orig)
			} else {
				fmt.Fprintf(&out, "{~~%s~>%s~~}", orig, *it.th.Suggestion)
			}
			if strings.TrimSpace(it.th.Comment) != "" {
				fmt.Fprintf(&out, "{>>[%s] %s<<}", it.th.ID, sanitizeCriticComment(it.th.Comment))
			} else {
				fmt.Fprintf(&out, "{>>[%s]<<}", it.th.ID)
			}
		} else {
			fmt.Fprintf(&out, "{==%s==}{>>[%s] %s<<}", orig, it.th.ID, sanitizeCriticComment(it.th.Comment))
		}
		cursor = it.end
	}
	out.Write(src.rawBytes[cursor:])
	return out.String(), ""
}

func sanitizeCriticComment(s string) string {
	s = strings.ReplaceAll(s, "<<}", "< <}")
	s = strings.ReplaceAll(s, "{>>", "{> >")
	return strings.TrimSpace(s)
}

func (rs *reviewStore) getDoc(rawPath string, includeCritic bool) (*proto.ReviewGetResponse, string) {
	src, code := rs.authorizeSource(rawPath, true)
	if code != "" {
		return nil, code
	}
	// Fast path for unreviewed files: avoid creating permanent `<docKey>.lock`
	// files on ordinary file views when no persisted JSON exists.
	if _, statErr := os.Lstat(rs.docJSONPath(src.docKey)); errors.Is(statErr, os.ErrNotExist) {
		emptyDoc := &proto.ReviewDocument{
			SchemaVersion: proto.ReviewSchemaVersion,
			DocKey:        src.docKey,
			CanonicalPath: src.canonicalPath,
			DisplayPath:   src.displayPath,
			Realm:         rs.realm,
			Revision:      0,
			UpdatedAt:     "",
			Threads:       []proto.ReviewThread{},
		}
		resp := &proto.ReviewGetResponse{
			Enabled:    true,
			Realm:      rs.realm,
			Document:   emptyDoc,
			CurrentSHA: src.sha256Hex,
		}
		if includeCritic {
			critic, reason := buildCriticMarkupProjection(emptyDoc, src)
			resp.CriticMD = critic
			resp.CriticReason = reason
		}
		return resp, ""
	}
	var resp *proto.ReviewGetResponse
	err := rs.withDocLock(src.docKey, func() error {
		// Re-read source bytes under lock so disk_state and critic projection match current file.
		lockedSrc, lcode := rs.authorizeSource(rawPath, true)
		if lcode != "" {
			return fmt.Errorf("source unavailable: %s", lcode)
		}
		if lockedSrc.docKey != src.docKey {
			return fmt.Errorf("source identity changed concurrently")
		}
		doc, exists, err := rs.readDocUnlocked(src.docKey)
		if err != nil {
			return err
		}
		if !exists {
			doc = &proto.ReviewDocument{
				SchemaVersion: proto.ReviewSchemaVersion,
				DocKey:        src.docKey,
				CanonicalPath: lockedSrc.canonicalPath,
				DisplayPath:   lockedSrc.displayPath,
				Realm:         rs.realm,
				Revision:      0,
				UpdatedAt:     "",
				Threads:       []proto.ReviewThread{},
			}
			resp = &proto.ReviewGetResponse{
				Enabled:    true,
				Realm:      rs.realm,
				Document:   doc,
				CurrentSHA: lockedSrc.sha256Hex,
			}
			return nil
		}
		doc.Realm = rs.realm
		// Best-effort repair of a missing or rev-lagging `.review.md` cache only
		// (never rewrites on source SHA changes, so normal reads are zero-write!).
		mdPath := rs.refreshProjectionBestEffort(src.docKey, doc)
		enrichDocDiskStates(doc, lockedSrc)
		md := renderReviewMarkdown(doc, rs.realm, lockedSrc.sha256Hex)
		resp = &proto.ReviewGetResponse{
			Enabled:      true,
			Realm:        rs.realm,
			Document:     doc,
			ReviewMDPath: mdPath,
			ReviewMD:     md,
			CurrentSHA:   lockedSrc.sha256Hex,
		}
		if includeCritic {
			critic, reason := buildCriticMarkupProjection(doc, lockedSrc)
			resp.CriticMD = critic
			resp.CriticReason = reason
		}
		return nil
	})
	if err != nil {
		return nil, proto.FileErrorIO
	}
	return resp, ""
}

func (rs *reviewStore) authorizeCanonicalUnderRoots(canonicalPath, docKey string) bool {
	if rs.fb == nil || canonicalPath == "" {
		return false
	}
	for _, r := range rs.fb.roots {
		resolvedRoot, err := filepath.EvalSymlinks(r.path)
		if err != nil {
			continue
		}
		resolvedRoot = filepath.Clean(resolvedRoot)
		if !pathOverlapsStrict(canonicalPath, resolvedRoot) || canonicalPath == resolvedRoot {
			continue
		}
		rel, err := filepath.Rel(resolvedRoot, canonicalPath)
		if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
			continue
		}
		candidate := filepath.Join(r.path, rel)
		if authSrc, code := rs.authorizeSource(candidate, false); code == "" && authSrc.docKey == docKey {
			return true
		}
	}
	return false
}

func (rs *reviewStore) listDocs(filterPath string, openOnly bool) (*proto.ReviewListResponse, string) {
	rs.maybePruneStaleDocs()
	var filterCanonical string
	if filterPath != "" {
		src, code := rs.authorizeSource(filterPath, false)
		if code != "" {
			return nil, code
		}
		filterCanonical = src.canonicalPath
	}

	entries, err := os.ReadDir(rs.docsDir)
	if err != nil {
		return nil, proto.FileErrorIO
	}
	items := make([]proto.ReviewDocSummary, 0)
	var docErrors []string
	truncated := false
	for _, de := range entries {
		name := de.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		docKey := strings.TrimSuffix(name, ".json")
		if !reviewDocKeyRE.MatchString(docKey) {
			continue
		}
		var summary *proto.ReviewDocSummary
		lockErr := rs.withDocLock(docKey, func() error {
			doc, exists, err := rs.readDocUnlocked(docKey)
			if err != nil {
				docErrors = append(docErrors, fmt.Sprintf("%s: %v", docKey[:12], err))
				return nil
			}
			if !exists || len(doc.Threads) == 0 {
				return nil
			}
			if filterCanonical != "" && doc.CanonicalPath != filterCanonical {
				return nil
			}
			// Re-authorize every listed file against current file_browser roots,
			// checking DisplayPath, CanonicalPath, and canonical mapping under symlinked roots.
			authOK := false
			if doc.DisplayPath != "" {
				if authSrc, code := rs.authorizeSource(doc.DisplayPath, false); code == "" && authSrc.docKey == docKey {
					authOK = true
				}
			}
			if !authOK {
				if authSrc, code := rs.authorizeSource(doc.CanonicalPath, false); code == "" && authSrc.docKey == docKey {
					authOK = true
				}
			}
			if !authOK {
				authOK = rs.authorizeCanonicalUnderRoots(doc.CanonicalPath, docKey)
			}
			if !authOK {
				return nil
			}
			openCount, resolvedCount := 0, 0
			for _, th := range doc.Threads {
				if th.Status == "resolved" {
					resolvedCount++
				} else {
					openCount++
				}
			}
			if openOnly && openCount == 0 {
				return nil
			}
			summary = &proto.ReviewDocSummary{
				DocKey:        docKey,
				Realm:         rs.realm,
				CanonicalPath: doc.CanonicalPath,
				DisplayPath:   doc.DisplayPath,
				Revision:      doc.Revision,
				OpenCount:     openCount,
				ResolvedCount: resolvedCount,
				UpdatedAt:     doc.UpdatedAt,
				ReviewMDPath:  rs.docMDPath(docKey),
			}
			return nil
		})
		if lockErr != nil {
			docErrors = append(docErrors, fmt.Sprintf("%s: lock failed: %v", docKey[:12], lockErr))
		}
		if summary != nil {
			if len(items) >= reviewMaxDocsListed {
				truncated = true
				docErrors = append(docErrors, fmt.Sprintf("listing truncated at %d documents; filter with --path", reviewMaxDocsListed))
				break
			}
			items = append(items, *summary)
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].UpdatedAt != items[j].UpdatedAt {
			return items[i].UpdatedAt > items[j].UpdatedAt
		}
		return items[i].CanonicalPath < items[j].CanonicalPath
	})
	return &proto.ReviewListResponse{
		Realm:   rs.realm,
		Items:   items,
		Partial: truncated || len(docErrors) > 0,
		Errors:  docErrors,
	}, ""
}

func sanitizeReviewActor(a proto.ReviewActor) proto.ReviewActor {
	actorType := a.ActorType
	if actorType != "operator" && actorType != "agent" {
		actorType = "operator"
	}
	displayName := strings.TrimSpace(a.DisplayName)
	if len(displayName) > reviewMaxDisplayName {
		displayName = displayName[:reviewMaxDisplayName]
	}
	return proto.ReviewActor{
		ActorType:   actorType,
		ActorID:     strings.TrimSpace(a.ActorID),
		DisplayName: displayName,
	}
}

func validateAndCleanAnchor(a *proto.ReviewAnchor) (proto.ReviewAnchor, error) {
	if a == nil {
		return proto.ReviewAnchor{Kind: "file"}, nil
	}
	kind := a.Kind
	if kind != "quote" && kind != "lines" && kind != "file" {
		return proto.ReviewAnchor{}, fmt.Errorf("invalid anchor kind")
	}
	if !utf8.ValidString(a.Exact) || !utf8.ValidString(a.Prefix) || !utf8.ValidString(a.Suffix) || !utf8.ValidString(a.SectionHeading) {
		return proto.ReviewAnchor{}, fmt.Errorf("invalid UTF-8 in anchor")
	}
	if utf8.RuneCountInString(a.Exact) > reviewMaxExactRunes || len(a.Exact) > reviewMaxExactBytes ||
		utf8.RuneCountInString(a.Prefix) > reviewMaxContextRunes || len(a.Prefix) > reviewMaxContextBytes ||
		utf8.RuneCountInString(a.Suffix) > reviewMaxContextRunes || len(a.Suffix) > reviewMaxContextBytes ||
		utf8.RuneCountInString(a.SectionHeading) > reviewMaxHeadingRunes || len(a.SectionHeading) > reviewMaxHeadingBytes {
		return proto.ReviewAnchor{}, fmt.Errorf("anchor field exceeds limit")
	}
	out := proto.ReviewAnchor{
		Kind:           kind,
		Exact:          a.Exact,
		Prefix:         a.Prefix,
		Suffix:         a.Suffix,
		SectionHeading: strings.TrimSpace(a.SectionHeading),
	}
	if a.StartLine > 0 {
		out.StartLine = a.StartLine
		if a.EndLine >= a.StartLine {
			out.EndLine = a.EndLine
		} else {
			out.EndLine = a.StartLine
		}
	}
	if kind == "quote" && strings.TrimSpace(out.Exact) == "" {
		return proto.ReviewAnchor{}, fmt.Errorf("quote anchor requires exact text")
	}
	if kind == "lines" && out.StartLine <= 0 {
		return proto.ReviewAnchor{}, fmt.Errorf("lines anchor requires start_line")
	}
	return out, nil
}

func verifyAndBuildSourceSpan(span *proto.ReviewSourceSpan, suggestion *string, src *authorizedSource) (*proto.ReviewSourceSpan, string, string) {
	if span == nil {
		return nil, "", ""
	}
	if src == nil || src.truncated || src.isBinary || src.sha256Hex == "" {
		return nil, proto.FileErrorReviewInvalid, "source span requires a complete UTF-8 text file"
	}
	if span.BaseSHA256 != src.sha256Hex {
		return nil, proto.FileErrorSourceChanged, "file contents changed since preview was loaded; refresh before saving suggestion"
	}
	if span.StartByte < 0 || span.EndByte < span.StartByte || span.EndByte > len(src.rawBytes) {
		return nil, proto.FileErrorReviewInvalid, "source span byte range is out of bounds"
	}
	if span.EndByte-span.StartByte > reviewMaxExactBytes {
		return nil, proto.FileErrorReviewInvalid, "source span exceeds maximum length"
	}
	actualSlice := string(src.rawBytes[span.StartByte:span.EndByte])
	if actualSlice != span.OriginalText {
		return nil, proto.FileErrorSourceChanged, "source span bytes do not match current file"
	}
	clean := &proto.ReviewSourceSpan{
		BaseSHA256:   src.sha256Hex,
		StartByte:    span.StartByte,
		EndByte:      span.EndByte,
		OriginalText: actualSlice,
		LineStart:    span.LineStart,
		LineEnd:      max(span.LineStart, span.LineEnd),
	}
	if suggestion != nil {
		after := make([]byte, 0, len(src.rawBytes)-(span.EndByte-span.StartByte)+len(*suggestion))
		after = append(after, src.rawBytes[:span.StartByte]...)
		after = append(after, []byte(*suggestion)...)
		after = append(after, src.rawBytes[span.EndByte:]...)
		clean.ExpectedAfterSHA256 = sha256HexBytes(after)
	}
	return clean, "", ""
}

func hasAppliedOpID(doc *proto.ReviewDocument, opID string) bool {
	for _, existing := range doc.AppliedOpIDs {
		if existing == opID {
			return true
		}
	}
	return false
}

func recordAppliedOpID(doc *proto.ReviewDocument, opID string) {
	doc.AppliedOpIDs = append(doc.AppliedOpIDs, opID)
	if len(doc.AppliedOpIDs) > reviewMaxAppliedOps {
		doc.AppliedOpIDs = doc.AppliedOpIDs[len(doc.AppliedOpIDs)-reviewMaxAppliedOps:]
	}
}

func (rs *reviewStore) mutate(req proto.ReviewMutateRequest) (*proto.ReviewMutateResponse, string) {
	if !reviewOpIDRE.MatchString(req.OpID) {
		return &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid op_id"}, ""
	}
	src, code := rs.authorizeSource(req.Path, true)
	if code != "" {
		return nil, code
	}
	actor := sanitizeReviewActor(req.Actor)
	nowISO := rs.now().Format(time.RFC3339)

	var resp *proto.ReviewMutateResponse
	var authErrCode string
	err := rs.withDocLock(src.docKey, func() error {
		// Re-authorize and re-read source bytes under the document lock so a
		// concurrent file edit or rename cannot bypass source_span verification.
		lockedSrc, lcode := rs.authorizeSource(req.Path, true)
		if lcode != "" {
			authErrCode = lcode
			return nil
		}
		if lockedSrc.docKey != src.docKey {
			resp = &proto.ReviewMutateResponse{
				Conflict:  true,
				ErrorCode: proto.FileErrorSourceChanged,
				Error:     "source file identity changed concurrently; refresh and retry",
			}
			return nil
		}
		src = lockedSrc

		doc, exists, err := rs.readDocUnlocked(src.docKey)
		if err != nil {
			return err
		}
		if !exists {
			doc = &proto.ReviewDocument{
				SchemaVersion: proto.ReviewSchemaVersion,
				DocKey:        src.docKey,
				CanonicalPath: src.canonicalPath,
				DisplayPath:   src.displayPath,
				Realm:         rs.realm,
				Revision:      0,
				UpdatedAt:     nowISO,
				Threads:       []proto.ReviewThread{},
			}
		}
		doc.Realm = rs.realm

		// Idempotent replay check before revision check so retried requests after
		// a lost response always return success instead of 412 conflict!
		// Repair missing or stale .review.md projection before acknowledging replay.
		if hasAppliedOpID(doc, req.OpID) {
			mdPath := rs.refreshProjectionBestEffort(src.docKey, doc)
			enrichDocDiskStates(doc, src)
			md := renderReviewMarkdown(doc, rs.realm, src.sha256Hex)
			resp = &proto.ReviewMutateResponse{
				Replayed:     true,
				Document:     doc,
				ReviewMDPath: mdPath,
				ReviewMD:     md,
			}
			return nil
		}

		// Optimistic concurrency check.
		if req.ExpectedRevision != nil && *req.ExpectedRevision != doc.Revision {
			enrichDocDiskStates(doc, src)
			resp = &proto.ReviewMutateResponse{
				Conflict:  true,
				ErrorCode: proto.FileErrorReviewConflict,
				Error:     fmt.Sprintf("review revision mismatch: expected %d, current %d", *req.ExpectedRevision, doc.Revision),
				Document:  doc,
			}
			return nil
		}

		var createdThreadID string
		var importedSourceIDs []string
		var skippedCount int
		switch req.Action {
		case "create":
			if len(doc.Threads) >= reviewMaxThreadsPerDoc {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "maximum threads per file reached"}
				return nil
			}
			anchor, aerr := validateAndCleanAnchor(req.Anchor)
			if aerr != nil {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: aerr.Error()}
				return nil
			}
			comment := strings.TrimSpace(req.Comment)
			if !utf8.ValidString(comment) || utf8.RuneCountInString(comment) > reviewMaxCommentRunes || len(comment) > reviewMaxCommentBytes {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid comment"}
				return nil
			}
			var suggestion *string
			kind := "comment"
			if req.Suggestion != nil {
				if !utf8.ValidString(*req.Suggestion) || utf8.RuneCountInString(*req.Suggestion) > reviewMaxSuggestionRunes || len(*req.Suggestion) > reviewMaxSuggestionBytes {
					resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid suggestion"}
					return nil
				}
				if anchor.Kind != "quote" && req.SourceSpan == nil {
					resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "suggestion requires a quote or source span anchor"}
					return nil
				}
				sCopy := *req.Suggestion
				suggestion = &sCopy
				kind = "suggestion"
			}
			if comment == "" && kind != "suggestion" {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "comment or suggestion is required"}
				return nil
			}
			span, scode, smsg := verifyAndBuildSourceSpan(req.SourceSpan, suggestion, src)
			if scode != "" {
				resp = &proto.ReviewMutateResponse{Conflict: scode == proto.FileErrorSourceChanged, ErrorCode: scode, Error: smsg, Document: doc}
				return nil
			}
			if kind == "suggestion" && span != nil && *suggestion == span.OriginalText && comment == "" {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "suggestion matches original text"}
				return nil
			}
			prefix := "c"
			if kind == "suggestion" {
				prefix = "s"
			}
			id, idErr := generateReviewID(prefix)
			if idErr != nil {
				return idErr
			}
			createdThreadID = id
			doc.Threads = append(doc.Threads, proto.ReviewThread{
				ID:         id,
				Kind:       kind,
				Status:     "open",
				CreatedBy:  actor,
				CreatedAt:  nowISO,
				UpdatedAt:  nowISO,
				Anchor:     anchor,
				SourceSpan: span,
				Comment:    comment,
				Suggestion: suggestion,
				Replies:    []proto.ReviewReply{},
			})

		case "reply":
			idx := findThreadIndex(doc.Threads, req.ThreadID)
			if idx < 0 {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewNotFound, Error: "thread not found"}
				return nil
			}
			if len(doc.Threads[idx].Replies) >= reviewMaxRepliesPerThrd {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "maximum replies per thread reached"}
				return nil
			}
			body := strings.TrimSpace(req.Body)
			if body == "" || !utf8.ValidString(body) || utf8.RuneCountInString(body) > reviewMaxReplyRunes || len(body) > reviewMaxReplyBytes {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid reply body"}
				return nil
			}
			repID, idErr := generateReviewID("r")
			if idErr != nil {
				return idErr
			}
			doc.Threads[idx].Replies = append(doc.Threads[idx].Replies, proto.ReviewReply{
				ID:        repID,
				Author:    actor,
				Body:      body,
				CreatedAt: nowISO,
			})
			doc.Threads[idx].UpdatedAt = nowISO
			createdThreadID = doc.Threads[idx].ID

		case "revise":
			idx := findThreadIndex(doc.Threads, req.ThreadID)
			if idx < 0 {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewNotFound, Error: "thread not found"}
				return nil
			}
			comment := strings.TrimSpace(req.Comment)
			if !utf8.ValidString(comment) || utf8.RuneCountInString(comment) > reviewMaxCommentRunes || len(comment) > reviewMaxCommentBytes {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid comment"}
				return nil
			}
			th := &doc.Threads[idx]
			var nextSug *string
			if req.ClearSuggestion {
				nextSug = nil
			} else if req.Suggestion != nil {
				if !utf8.ValidString(*req.Suggestion) || utf8.RuneCountInString(*req.Suggestion) > reviewMaxSuggestionRunes || len(*req.Suggestion) > reviewMaxSuggestionBytes {
					resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid suggestion"}
					return nil
				}
				sCopy := *req.Suggestion
				nextSug = &sCopy
			} else {
				nextSug = th.Suggestion
			}
			nextKind := "comment"
			if nextSug != nil {
				nextKind = "suggestion"
			}
			if comment == "" && nextKind != "suggestion" {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "comment or suggestion is required"}
				return nil
			}
			if nextSug == nil && th.SourceSpan != nil {
				th.SourceSpan.ExpectedAfterSHA256 = ""
			} else if nextSug != nil && th.SourceSpan != nil {
				span, scode, smsg := verifyAndBuildSourceSpan(th.SourceSpan, nextSug, src)
				if scode != "" {
					// If file already changed on disk, still allow updating comment/suggestion
					// text while clearing expectedAfterSha256 if base changed.
					if scode == proto.FileErrorSourceChanged {
						th.SourceSpan.ExpectedAfterSHA256 = ""
					} else {
						resp = &proto.ReviewMutateResponse{ErrorCode: scode, Error: smsg}
						return nil
					}
				} else {
					th.SourceSpan = span
				}
			}
			th.Comment = comment
			th.Suggestion = nextSug
			th.Kind = nextKind
			th.UpdatedAt = nowISO
			createdThreadID = th.ID

		case "resolve":
			idx := findThreadIndex(doc.Threads, req.ThreadID)
			if idx < 0 {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewNotFound, Error: "thread not found"}
				return nil
			}
			th := &doc.Threads[idx]
			if note := strings.TrimSpace(req.Body); note != "" {
				if !utf8.ValidString(note) || len(note) > reviewMaxReplyBytes {
					resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid resolve note"}
					return nil
				}
				if len(th.Replies) < reviewMaxRepliesPerThrd {
					repID, idErr := generateReviewID("r")
					if idErr != nil {
						return idErr
					}
					th.Replies = append(th.Replies, proto.ReviewReply{
						ID:        repID,
						Author:    actor,
						Body:      note,
						CreatedAt: nowISO,
					})
				}
			}
			th.Status = "resolved"
			th.ResolvedAt = nowISO
			actorCopy := actor
			th.ResolvedBy = &actorCopy
			th.UpdatedAt = nowISO
			createdThreadID = th.ID

		case "reopen":
			idx := findThreadIndex(doc.Threads, req.ThreadID)
			if idx < 0 {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewNotFound, Error: "thread not found"}
				return nil
			}
			th := &doc.Threads[idx]
			if note := strings.TrimSpace(req.Body); note != "" {
				if !utf8.ValidString(note) || len(note) > reviewMaxReplyBytes {
					resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid reopen note"}
					return nil
				}
				if len(th.Replies) < reviewMaxRepliesPerThrd {
					repID, idErr := generateReviewID("r")
					if idErr != nil {
						return idErr
					}
					th.Replies = append(th.Replies, proto.ReviewReply{
						ID:        repID,
						Author:    actor,
						Body:      note,
						CreatedAt: nowISO,
					})
				}
			}
			th.Status = "open"
			th.ResolvedAt = ""
			th.ResolvedBy = nil
			th.UpdatedAt = nowISO
			createdThreadID = th.ID

		case "delete":
			idx := findThreadIndex(doc.Threads, req.ThreadID)
			if idx < 0 {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewNotFound, Error: "thread not found"}
				return nil
			}
			createdThreadID = doc.Threads[idx].ID
			doc.Threads = append(doc.Threads[:idx], doc.Threads[idx+1:]...)

		case "import_v1":
			if len(req.ImportItems) == 0 || len(req.ImportItems) > 100 {
				resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "invalid import_items count"}
				return nil
			}
			existingImportIDs := make(map[string]bool, len(doc.Threads))
			for _, th := range doc.Threads {
				if th.ImportSourceID != "" {
					existingImportIDs[th.ImportSourceID] = true
				}
			}
			for _, item := range req.ImportItems {
				srcID := strings.TrimSpace(item.SourceID)
				if srcID != "" && existingImportIDs[srcID] {
					importedSourceIDs = append(importedSourceIDs, srcID)
					continue
				}
				if len(doc.Threads) >= reviewMaxThreadsPerDoc {
					skippedCount++
					continue
				}
				anchor, aerr := validateAndCleanAnchor(&item.Anchor)
				if aerr != nil {
					skippedCount++
					continue
				}
				comment := strings.TrimSpace(item.Comment)
				if !utf8.ValidString(comment) || utf8.RuneCountInString(comment) > reviewMaxCommentRunes || len(comment) > reviewMaxCommentBytes {
					skippedCount++
					continue
				}
				var sug *string
				kind := "comment"
				if item.Suggestion != nil {
					if anchor.Kind != "quote" || !utf8.ValidString(*item.Suggestion) || utf8.RuneCountInString(*item.Suggestion) > reviewMaxSuggestionRunes || len(*item.Suggestion) > reviewMaxSuggestionBytes {
						// Never silently discard a suggestion and issue an import receipt!
						skippedCount++
						continue
					}
					sCopy := *item.Suggestion
					sug = &sCopy
					kind = "suggestion"
				}
				if comment == "" && kind != "suggestion" {
					skippedCount++
					continue
				}
				prefix := "c"
				if kind == "suggestion" {
					prefix = "s"
				}
				id, idErr := generateReviewID(prefix)
				if idErr != nil {
					return idErr
				}
				ts := item.CreatedAt
				if ts == "" {
					ts = nowISO
				}
				doc.Threads = append(doc.Threads, proto.ReviewThread{
					ID:             id,
					Kind:           kind,
					Status:         "open",
					CreatedBy:      actor,
					CreatedAt:      ts,
					UpdatedAt:      nowISO,
					Anchor:         anchor,
					Comment:        comment,
					Suggestion:     sug,
					Replies:        []proto.ReviewReply{},
					ImportSourceID: srcID,
				})
				if srcID != "" {
					existingImportIDs[srcID] = true
					importedSourceIDs = append(importedSourceIDs, srcID)
				}
			}

		default:
			resp = &proto.ReviewMutateResponse{ErrorCode: proto.FileErrorReviewInvalid, Error: "unsupported review action"}
			return nil
		}

		doc.Revision++
		doc.UpdatedAt = nowISO
		recordAppliedOpID(doc, req.OpID)
		mdPath, werr := rs.writeDocAndProjectionUnlocked(src.docKey, doc)
		if werr != nil {
			return werr
		}
		enrichDocDiskStates(doc, src)
		md := renderReviewMarkdown(doc, rs.realm, src.sha256Hex)
		resp = &proto.ReviewMutateResponse{
			ThreadID:          createdThreadID,
			Document:          doc,
			ReviewMDPath:      mdPath,
			ReviewMD:          md,
			ImportedSourceIDs: importedSourceIDs,
			SkippedCount:      skippedCount,
		}
		return nil
	})
	if authErrCode != "" {
		return nil, authErrCode
	}
	if err != nil {
		return nil, proto.FileErrorIO
	}
	return resp, ""
}

func findThreadIndex(threads []proto.ReviewThread, id string) int {
	if !reviewThreadIDRE.MatchString(id) {
		return -1
	}
	for i := range threads {
		if threads[i].ID == id {
			return i
		}
	}
	return -1
}

// --- Broker Wire Handlers (streamed via FrameData, zero 64 KiB ceiling) ---

func writeReviewJSONStream(writer *lockedWriter, payload any) {
	raw, err := json.Marshal(payload)
	if err == nil && len(raw) > reviewMaxPayloadBytes {
		// Trim inline duplicated Markdown projection if the wire frame would exceed
		// the 4 MiB broker transport cap; the full Markdown remains on disk at review_md_path.
		switch p := payload.(type) {
		case *proto.ReviewGetResponse:
			trimmed := *p
			trimmed.ReviewMD = ""
			if trimmed.CriticMD != "" {
				trimmed.CriticMD = ""
				trimmed.CriticReason = "export exceeds transport limit; inspect review_md_path on disk"
			}
			raw, err = json.Marshal(&trimmed)
		case *proto.ReviewMutateResponse:
			trimmed := *p
			trimmed.ReviewMD = ""
			raw, err = json.Marshal(&trimmed)
		}
	}
	if err != nil || len(raw) > reviewMaxPayloadBytes {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorTooLarge, Msg: "review payload too large"})
		return
	}
	for off := 0; off < len(raw); off += fileReadChunkBytes {
		end := min(off+fileReadChunkBytes, len(raw))
		if err := writer.frame(proto.FrameData, raw[off:end]); err != nil {
			return
		}
	}
	_ = writer.control(proto.Control{Type: proto.ControlReviewDone})
}

func (s *Server) reviewList(writer *lockedWriter, ctrl proto.Control) {
	if s.reviews == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewsDisabled, Msg: "reviews disabled"})
		return
	}
	res, code := s.reviews.listDocs(ctrl.FilePath, ctrl.Mode == "open")
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "review list failed"})
		return
	}
	writeReviewJSONStream(writer, res)
}

func (s *Server) reviewGet(writer *lockedWriter, ctrl proto.Control) {
	if s.reviews == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewsDisabled, Msg: "reviews disabled"})
		return
	}
	res, code := s.reviews.getDoc(ctrl.FilePath, ctrl.Mode == "critic")
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "review get failed"})
		return
	}
	writeReviewJSONStream(writer, res)
}

func (s *Server) reviewMutate(conn net.Conn, writer *lockedWriter, ctrl proto.Control) {
	if s.reviews == nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewsDisabled, Msg: "reviews disabled"})
		return
	}
	if ctrl.Bytes <= 0 || ctrl.Bytes > reviewMaxMutateBytes {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewInvalid, Msg: "invalid mutation size"})
		return
	}
	var buf bytes.Buffer
	buf.Grow(ctrl.Bytes)
	for {
		frame, err := proto.ReadFrame(conn)
		if err != nil {
			return
		}
		if frame.Type == proto.FrameData {
			if buf.Len()+len(frame.Payload) > ctrl.Bytes {
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewInvalid, Msg: "mutation payload overflow"})
				return
			}
			_, _ = buf.Write(frame.Payload)
			continue
		}
		if frame.Type == proto.FrameControl {
			endCtrl, derr := proto.DecodeClientControl(frame.Payload)
			if derr != nil || endCtrl.Type != proto.ControlReviewMutateEnd {
				_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewInvalid, Msg: "expected review_mutate_end"})
				return
			}
			break
		}
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewInvalid, Msg: "unexpected frame type"})
		return
	}
	if buf.Len() != ctrl.Bytes {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewInvalid, Msg: "mutation payload size mismatch"})
		return
	}
	var req proto.ReviewMutateRequest
	if err := json.Unmarshal(buf.Bytes(), &req); err != nil {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorReviewInvalid, Msg: "invalid mutation JSON"})
		return
	}
	res, code := s.reviews.mutate(req)
	if code != "" {
		_ = writer.control(proto.Control{Type: proto.ControlFileError, Code: code, Msg: "review mutation failed"})
		return
	}
	writeReviewJSONStream(writer, res)
}
