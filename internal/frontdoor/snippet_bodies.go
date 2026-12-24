package frontdoor

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

// Text above snippetInlineMaxBytes lives outside snippets.json, one file per
// distinct text, named by the SHA-256 of its bytes. The index stays small, so
// a poll or an edit of one item never moves another item's megabytes, and the
// OSC 52 publication shares its canonical item's file.
//
// Order makes this crash-safe without a journal: a text file is durable before
// the index names it, and is removed only after a durable index stopped naming
// it. A crash in between leaves a file nobody names, which the next sweep
// removes.
const snippetBodiesDirectory = "clipboard-text"

// snippetInlineMaxBytes is the largest text kept in the index and returned by
// the list. Larger text is listed by size and preview and read by ID.
const snippetInlineMaxBytes = 16 << 10

// snippetBodyMaxBytes bounds one item. The deepest supported scrollback at the
// widest supported terminal is about 10 MB of text.
const snippetBodyMaxBytes = 16 << 20

// snippetBodiesMaxTotalBytes bounds all large text together: 64 items of the
// largest size, so a full ring of clips leaves room for more than 40 kept ones.
// The text is only on disk. Loading, listing, eviction and sweeping work from
// the index and file metadata, so this costs no memory.
const snippetBodiesMaxTotalBytes = 1 << 30

const snippetBodyPreviewRunes = 256

var snippetBodySHARE = regexp.MustCompile(`^[0-9a-f]{64}$`)
var snippetBodyTempRE = regexp.MustCompile(`^\.[0-9a-f]{64}\.[0-9a-f]{16}\.tmp$`)

type snippetBodies struct{ file *durableFile }

func openSnippetBodies(snippetPath string) (*snippetBodies, error) {
	file, err := openClipboardDirectory(filepath.Join(filepath.Dir(snippetPath), snippetBodiesDirectory), "clipboard text", snippetBodyMaxBytes, errSnippetStoreUnavailable)
	if err != nil {
		return nil, err
	}
	return &snippetBodies{file: file}, nil
}

// openClipboardDirectory creates (if needed) and pins an owner-only directory
// beside the snippets file. The returned durableFile publishes any name in it.
func openClipboardDirectory(path, label string, maxBytes int, unavailable error) (*durableFile, error) {
	parent := filepath.Dir(path)
	if err := validateStoreParent(parent, label, unavailable); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(parent)
	if err != nil {
		return nil, unavailable
	}
	defer root.Close()
	if err := root.Mkdir(filepath.Base(path), 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, unavailable
	}
	// Persist the new directory entry before any write can be acknowledged.
	dir, err := root.Open(".")
	if err != nil {
		return nil, unavailable
	}
	err = dir.Sync()
	_ = dir.Close()
	if err != nil {
		return nil, unavailable
	}
	return openDurableFile(filepath.Join(path, "record"), label, maxBytes, unavailable)
}

func (b *snippetBodies) close() { _ = b.file.fs.(rootAliasFS).root.Close() }

// write publishes one text durably under its hash.
func (b *snippetBodies) write(sha string, body []byte) error {
	file := *b.file
	file.base = sha
	if err := file.write(body); err != nil {
		return errSnippetStoreUnavailable
	}
	return nil
}

// open returns the text file for a record, or an error if it is not the exact
// owner-only regular file the index describes. The handle stays readable if
// the item is deleted meanwhile.
func (b *snippetBodies) open(sha string, size int) (*os.File, error) {
	info, err := b.file.fs.Lstat(sha)
	if err != nil || !validClipboardFile(info, snippetBodyMaxBytes) || info.Size() != int64(size) {
		return nil, errSnippetStoreUnavailable
	}
	f, err := b.file.fs.OpenFile(sha, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, errSnippetStoreUnavailable
	}
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) || opened.Size() != int64(size) {
		_ = f.Close()
		return nil, errSnippetStoreUnavailable
	}
	return f, nil
}

func (b *snippetBodies) holds(sha string, size int) bool {
	f, err := b.open(sha, size)
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

// sweep removes text no record names, including interrupted writes. Names this
// store does not mint are left alone.
func (b *snippetBodies) sweep(records map[string]SnippetRecord) error {
	named := map[string]bool{}
	for _, r := range records {
		if r.BodySHA256 != "" {
			named[r.BodySHA256] = true
		}
	}
	dir, err := b.file.fs.Open(".")
	if err != nil {
		return errSnippetStoreUnavailable
	}
	defer dir.Close()
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return errSnippetStoreUnavailable
	}
	removed := false
	for _, name := range names {
		if named[name] || (!snippetBodySHARE.MatchString(name) && !snippetBodyTempRE.MatchString(name)) {
			continue
		}
		if err := b.file.fs.Remove(name); err != nil {
			return errSnippetStoreUnavailable
		}
		removed = true
	}
	if removed && b.file.dirSync(dir) != nil {
		return errSnippetStoreUnavailable
	}
	return nil
}

// snippetTextKey identifies a record's exact text without reading it.
type snippetTextKey struct{ body, sha string }

func (r SnippetRecord) textKey() snippetTextKey { return snippetTextKey{r.Body, r.BodySHA256} }

// setText stores body in the record: whole when it is small, otherwise as the
// hash, size and preview of the returned bytes, which the caller must publish.
func (r *SnippetRecord) setText(body string) []byte {
	r.Body, r.BodyBytes, r.BodySHA256, r.BodyPreview = body, 0, "", ""
	if len(body) <= snippetInlineMaxBytes {
		return nil
	}
	raw := []byte(body)
	sum := sha256.Sum256(raw)
	r.Body, r.BodyBytes, r.BodySHA256, r.BodyPreview = "", len(raw), hex.EncodeToString(sum[:]), snippetBodyPreview(body)
	return raw
}

// snippetBodyPreview is the start of the text from its first visible
// character. It is a copy: a substring would keep the whole text in memory.
func snippetBodyPreview(body string) string {
	return strings.Clone(snippetPrefix(strings.TrimLeft(body, " \t\n"), snippetBodyPreviewRunes))
}

func snippetPrefix(body string, maxRunes int) string {
	count := 0
	for i := range body {
		if count == maxRunes {
			return body[:i]
		}
		count++
	}
	return body
}

// text opens an item's exact text for reading, whatever its size, and reports
// its length in bytes.
func (s *snippetStore) text(id string) (int, io.ReadCloser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.availableLocked(); err != nil {
		return 0, nil, err
	}
	// The private OSC 52 publication is never a read path.
	r, ok := s.liveLocked(id, s.now().UTC())
	if !ok || isOSCSnippetID(id) {
		return 0, nil, errSnippetNotFound
	}
	if r.BodySHA256 == "" {
		return len(r.Body), io.NopCloser(strings.NewReader(r.Body)), nil
	}
	f, err := s.bodies.open(r.BodySHA256, r.BodyBytes)
	if err != nil {
		return 0, nil, err
	}
	return r.BodyBytes, f, nil
}

// textBytesLocked counts each distinct large text once.
func (s *snippetStore) textBytesLocked() int {
	total, seen := 0, map[string]bool{}
	for _, r := range s.records {
		if r.BodySHA256 != "" && !seen[r.BodySHA256] {
			seen[r.BodySHA256] = true
			total += r.BodyBytes
		}
	}
	return total
}

// commitLocked publishes a mutation of s.records: new large text first, then
// the index, then removal of text the new index no longer names. On failure it
// restores before, unless the index was already published.
func (s *snippetStore) commitLocked(before map[string]SnippetRecord, sha string, text []byte) error {
	var err error
	if text != nil && !(recordsName(before, sha) && s.bodies.holds(sha, len(text))) {
		err = s.bodies.write(sha, text)
	}
	if err == nil {
		err = s.persistLocked()
	}
	if err != nil && s.file.fault != nil {
		return err
	}
	if err != nil {
		s.records = before
	}
	s.sweepLocked()
	return err
}

func recordsName(records map[string]SnippetRecord, sha string) bool {
	for _, r := range records {
		if r.BodySHA256 == sha {
			return true
		}
	}
	return false
}

// sweepLocked never fails a request: the index is already correct, and
// maintenance retries within a minute.
func (s *snippetStore) sweepLocked() {
	if err := s.bodies.sweep(s.records); err != nil {
		frontLogf("component=frontdoor event=clipboard_text_sweep_failed")
	}
}
