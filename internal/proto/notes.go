package proto

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Durable broker-owned Markdown notes wire types and closed validators.
// Each realm broker owns an exact-0700 directory (`<notes_root>/<realm>`)
// outside all file_browser roots and front-door state directories. Because the
// broker runs under the realm's Unix UID, agents running inside tmux sessions
// in that realm can read (and optionally write) the plain `.md` files directly
// by absolute path.

const (
	ControlNoteList      = "note_list"
	ControlNoteGet       = "note_get"
	ControlNotePut       = "note_put"
	ControlNotePutEnd    = "note_put_end"
	ControlNoteMutate    = "note_mutate"
	ControlNoteMutateEnd = "note_mutate_end"
	ControlNoteDone      = "note_done"

	FileErrorNotesDisabled = "notes_disabled"
	FileErrorNoteNotFound  = "note_not_found"
	FileErrorNoteConflict  = "note_conflict"
	FileErrorNoteInvalid   = "note_invalid"
	FileErrorNoteQuota     = "note_quota"

	NoteMaxBytes        = 1 << 20        // 1 MiB per note
	NoteMaxMutateBytes  = 64 * 1024      // 64 KiB JSON mutate request
	NoteMaxDocs         = 500            // max active notes per realm
	NoteMaxTotalBytes   = 64 << 20       // 64 MiB aggregate cap (notes + trash + titles)
	NoteMaxTitleRunes   = 120            // custom title display limit
	NoteMaxTitleEntries = 1000           // max entries in .titles.json
	NoteMaxTitlesBytes  = 128 * 1024     // 128 KiB cap on .titles.json
)

var (
	noteNameRE    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.md$`)
	noteSHA256RE  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	noteTrashIDRE = regexp.MustCompile(`^[0-9]{10,16}-[0-9a-f]{16}$`)
)

// ValidNoteName reports whether name is a safe flat Markdown filename.
func ValidNoteName(name string) bool {
	if !noteNameRE.MatchString(name) {
		return false
	}
	return !strings.Contains(name, "..")
}

// ValidNoteSHA256 reports whether raw is a lowercase 64-hex SHA-256 digest.
func ValidNoteSHA256(raw string) bool {
	return noteSHA256RE.MatchString(raw)
}

// ValidNoteTrashID reports whether raw matches `<unix_ms>-<16hex>`.
func ValidNoteTrashID(raw string) bool {
	return noteTrashIDRE.MatchString(raw)
}

// ValidNoteTitle reports whether title is valid (empty clears custom title;
// non-empty is 1..120 trimmed UTF-8 runes with no control characters).
func ValidNoteTitle(title string) bool {
	if title == "" {
		return true
	}
	if !utf8.ValidString(title) || strings.TrimSpace(title) != title {
		return false
	}
	count := 0
	for _, r := range title {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return false
		}
		count++
		if count > NoteMaxTitleRunes {
			return false
		}
	}
	return count > 0
}

type NoteSummary struct {
	Name         string `json:"name"`
	Path         string `json:"path"`
	Title        string `json:"title,omitempty"`
	DerivedTitle string `json:"derived_title"`
	DisplayTitle string `json:"display_title"`
	Size         int64  `json:"size"`
	ModTimeMs    int64  `json:"mtime_ms"`
}

type NoteListResponse struct {
	Realm    string        `json:"realm,omitempty"`
	NotesDir string        `json:"notes_dir"`
	Items    []NoteSummary `json:"items"`
	Truncated bool         `json:"truncated,omitempty"`
}

type NoteDocument struct {
	Realm        string `json:"realm,omitempty"`
	Name         string `json:"name"`
	Path         string `json:"path"`
	Title        string `json:"title,omitempty"`
	DerivedTitle string `json:"derived_title"`
	DisplayTitle string `json:"display_title"`
	SHA256       string `json:"sha256"`
	Size         int64  `json:"size"`
	ModTimeMs    int64  `json:"mtime_ms"`
	Content      string `json:"content"`
	NotModified  bool   `json:"not_modified,omitempty"`
}

type NotePutResponse struct {
	Document *NoteDocument `json:"document,omitempty"`
	Conflict bool          `json:"conflict,omitempty"`
	Code     string        `json:"code,omitempty"`
	Current  *NoteDocument `json:"current,omitempty"`
}

type NoteMutateRequest struct {
	Action        string  `json:"action"` // "set_title" | "delete" | "restore"
	Name          string  `json:"name,omitempty"`
	Title         string  `json:"title,omitempty"`
	ExpectedTitle *string `json:"expected_title,omitempty"`
	ExpectedSHA   string  `json:"expected_sha,omitempty"`
	TrashID       string  `json:"trash_id,omitempty"`
}

type NoteMutateResponse struct {
	OK            bool          `json:"ok"`
	Conflict      bool          `json:"conflict,omitempty"`
	Code          string        `json:"code,omitempty"`
	Name          string        `json:"name,omitempty"`
	Path          string        `json:"path,omitempty"`
	Title         string        `json:"title,omitempty"`
	DerivedTitle  string        `json:"derived_title,omitempty"`
	DisplayTitle  string        `json:"display_title,omitempty"`
	CurrentTitle  string        `json:"current_title,omitempty"`
	TrashID       string        `json:"trash_id,omitempty"`
	PreviousTitle string        `json:"previous_title,omitempty"`
	Document      *NoteDocument `json:"document,omitempty"`
	Current       *NoteDocument `json:"current,omitempty"`
}
