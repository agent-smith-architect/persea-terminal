package proto

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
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
	ControlNoteAssetPut  = "note_asset_put"
	ControlNoteAssetGet  = "note_asset_get"
	ControlNoteAssetMeta = "note_asset_meta"
	ControlNoteAssetDone = "note_asset_done"

	FileErrorNotesDisabled = "notes_disabled"
	FileErrorNoteNotFound  = "note_not_found"
	FileErrorNoteConflict  = "note_conflict"
	FileErrorNoteInvalid   = "note_invalid"
	FileErrorNoteQuota     = "note_quota"

	NoteMaxBytes            = 1 << 20    // 1 MiB per note
	NoteMaxWirePayloadBytes = 7 << 20    // 7 MiB broker/frontdoor JSON frame cap (covers 6x JSON escaping of 1 MiB note + metadata)
	NoteMaxMutateBytes      = 64 * 1024  // 64 KiB JSON mutate request
	NoteMaxDocs             = 500        // max active notes per realm
	NoteMaxTotalBytes       = 64 << 20   // 64 MiB aggregate cap (notes + trash + titles)
	NoteMaxTitleRunes       = 120        // custom title display limit
	NoteMaxTitleEntries     = 1000       // max entries in .titles.json
	NoteMaxTitlesBytes      = 512 * 1024 // 512 KiB cap on .titles.json (holds 1000 max-length multilingual titles + escaping)
	NoteAssetMaxCount       = 500        // max attached images per realm
	NoteAssetMaxTotalBytes  = 128 << 20  // 128 MiB aggregate cap for note image assets (separate from text notes)
	NoteAssetMaxDimension   = 16384      // max image width/height in pixels
	NoteAssetMaxPixels      = 50_000_000 // 50 MP decoded pixel cap to prevent image bombs
)

var (
	noteNameRE      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.md$`)
	noteSHA256RE    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	noteETagRE      = regexp.MustCompile(`^[0-9a-f]{64}(?:-[0-9a-f]{16})?$`)
	noteTrashIDRE   = regexp.MustCompile(`^[0-9]{10,16}-[0-9a-f]{16}$`)
	noteAssetNameRE = regexp.MustCompile(`^[0-9a-f]{32}\.(?:png|jpg|gif|webp)$`)
)

// ValidNoteAssetName reports whether raw matches `<32hex>.<png|jpg|gif|webp>`.
func ValidNoteAssetName(raw string) bool {
	return noteAssetNameRE.MatchString(raw)
}

// ValidNoteImageDimensions parses image headers (including WebP VP8/VP8L/VP8X
// and GIF frame descriptors) and enforces bounded width, height, and total
// decoded pixels (50 MP) so decompression bombs cannot exhaust browser memory
// when rendered in Notes Preview.
func ValidNoteImageDimensions(media string, body []byte) bool {
	var w, h int
	switch media {
	case "image/png", "image/jpeg":
		cfg, _, err := image.DecodeConfig(bytes.NewReader(body))
		if err != nil {
			return false
		}
		w, h = cfg.Width, cfg.Height
	case "image/gif":
		var ok bool
		w, h, ok = decodeGIFMaxDimensions(body)
		if !ok {
			return false
		}
	case "image/webp":
		var ok bool
		w, h, ok = decodeWebPDimensions(body)
		if !ok {
			return false
		}
	default:
		return false
	}
	if w < 1 || h < 1 || w > NoteAssetMaxDimension || h > NoteAssetMaxDimension {
		return false
	}
	return int64(w)*int64(h) <= NoteAssetMaxPixels
}

// decodeGIFMaxDimensions inspects the logical screen descriptor AND every
// image descriptor's (left+width, top+height) bounds so a 1x1 logical canvas
// carrying a 16384x16384 frame (which browsers expand on decode) cannot bypass
// the 50 MP cap.
func decodeGIFMaxDimensions(b []byte) (int, int, bool) {
	if len(b) < 13 || (string(b[0:6]) != "GIF87a" && string(b[0:6]) != "GIF89a") {
		return 0, 0, false
	}
	maxW := int(binary.LittleEndian.Uint16(b[6:8]))
	maxH := int(binary.LittleEndian.Uint16(b[8:10]))
	packed := b[10]
	pos := 13
	if packed&0x80 != 0 {
		gctEntries := 1 << ((packed & 0x07) + 1)
		pos += 3 * gctEntries
	}
	if pos > len(b) {
		return 0, 0, false
	}
	seenFrame := false
	for pos < len(b) {
		sep := b[pos]
		pos++
		switch sep {
		case 0x3b: // Trailer
			return maxW, maxH, seenFrame || (maxW > 0 && maxH > 0)
		case 0x21: // Extension block
			if pos >= len(b) {
				return 0, 0, false
			}
			pos++ // label
			for pos < len(b) {
				sz := int(b[pos])
				pos++
				if sz == 0 {
					break
				}
				if pos+sz > len(b) {
					return 0, 0, false
				}
				pos += sz
			}
		case 0x2c: // Image Descriptor
			if pos+9 > len(b) {
				return 0, 0, false
			}
			left := int(binary.LittleEndian.Uint16(b[pos : pos+2]))
			top := int(binary.LittleEndian.Uint16(b[pos+2 : pos+4]))
			fw := int(binary.LittleEndian.Uint16(b[pos+4 : pos+6]))
			fh := int(binary.LittleEndian.Uint16(b[pos+6 : pos+8]))
			lpacked := b[pos+8]
			pos += 9
			seenFrame = true
			if fw < 1 || fh < 1 {
				return 0, 0, false
			}
			if right := left + fw; right > maxW {
				maxW = right
			}
			if bottom := top + fh; bottom > maxH {
				maxH = bottom
			}
			if maxW > NoteAssetMaxDimension || maxH > NoteAssetMaxDimension || int64(maxW)*int64(maxH) > NoteAssetMaxPixels {
				return maxW, maxH, true
			}
			if lpacked&0x80 != 0 {
				lctEntries := 1 << ((lpacked & 0x07) + 1)
				pos += 3 * lctEntries
			}
			if pos >= len(b) {
				return 0, 0, false
			}
			pos++ // LZW minimum code size
			for pos < len(b) {
				sz := int(b[pos])
				pos++
				if sz == 0 {
					break
				}
				if pos+sz > len(b) {
					return 0, 0, false
				}
				pos += sz
			}
		default:
			return 0, 0, false
		}
	}
	return maxW, maxH, seenFrame || (maxW > 0 && maxH > 0)
}

func decodeWebPDimensions(b []byte) (int, int, bool) {
	if len(b) < 30 || string(b[0:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunk := string(b[12:16])
	switch chunk {
	case "VP8 ":
		// Lossy WebP bitstream: 3-byte frame tag at [20:23] (bit 0 == 0 for keyframe),
		// start code 0x9d 0x01 0x2a at [23:26], 14-bit little-endian width/height at [26:30].
		if b[20]&0x01 != 0 || b[23] != 0x9d || b[24] != 0x01 || b[25] != 0x2a {
			return 0, 0, false
		}
		w := int(binary.LittleEndian.Uint16(b[26:28]) & 0x3fff)
		h := int(binary.LittleEndian.Uint16(b[28:30]) & 0x3fff)
		return w, h, true
	case "VP8L":
		// Lossless WebP bitstream: signature byte 0x2f at [20], packed 14-bit (w-1), (h-1) at [21:25].
		if b[20] != 0x2f {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(b[21:25])
		w := int(bits&0x3fff) + 1
		h := int((bits>>14)&0x3fff) + 1
		return w, h, true
	case "VP8X":
		// Extended WebP container: 24-bit little-endian (w-1) at [24:27], (h-1) at [27:30].
		w := int(uint32(b[24])|uint32(b[25])<<8|uint32(b[26])<<16) + 1
		h := int(uint32(b[27])|uint32(b[28])<<8|uint32(b[29])<<16) + 1
		return w, h, true
	default:
		return 0, 0, false
	}
}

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

// ValidNoteETag reports whether raw is a valid note representation ETag
// (`<64hex>` or `<64hex>-<16hex>` incorporating a custom title hash).
func ValidNoteETag(raw string) bool {
	return noteETagRE.MatchString(raw)
}

// NoteDocETag returns the HTTP representation ETag for a note document.
// Notes without a custom title use the body SHA-256 directly for backwards
// compatibility; notes with a custom title append a 16-hex hash of the title
// so conditional GETs detect title-only edits while PUT If-Match remains
// strictly body-SHA CAS.
func NoteDocETag(bodySHA256, title string) string {
	if !ValidNoteSHA256(bodySHA256) {
		return ""
	}
	if title == "" {
		return bodySHA256
	}
	sum := sha256.Sum256([]byte(title))
	return bodySHA256 + "-" + hex.EncodeToString(sum[:8])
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
	ETag         string `json:"etag,omitempty"`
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
	ETag          string        `json:"etag,omitempty"`
	CurrentTitle  string        `json:"current_title,omitempty"`
	TrashID       string        `json:"trash_id,omitempty"`
	PreviousTitle string        `json:"previous_title,omitempty"`
	Document      *NoteDocument `json:"document,omitempty"`
	Current       *NoteDocument `json:"current,omitempty"`
}

type NoteAssetPutResponse struct {
	Name         string `json:"name"`
	RelPath      string `json:"rel_path"`
	Path         string `json:"path"`
	MIME         string `json:"mime"`
	Size         int64  `json:"size"`
	Deduplicated bool   `json:"deduplicated,omitempty"`
}
