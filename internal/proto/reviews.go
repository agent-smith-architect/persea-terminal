package proto

// Durable host-backed review thread wire and storage types (schemaVersion 2).
// Shared between broker, frontdoor HTTP API, and Agent API. Kept strictly
// dependency-free and open-schema so decoupled tools running under the same
// Unix UID can interoperate on disk via advisory flock locking.

const (
	ReviewSchemaVersion = 2

	ControlReviewList      = "review_list"
	ControlReviewGet       = "review_get"
	ControlReviewMutate    = "review_mutate"
	ControlReviewMutateEnd = "review_mutate_end"
	ControlReviewDone      = "review_done"

	FileErrorReviewsDisabled  = "reviews_disabled"
	FileErrorReviewConflict   = "review_conflict"
	FileErrorSourceChanged    = "source_changed"
	FileErrorReviewInvalid    = "review_invalid"
	FileErrorReviewNotFound   = "review_not_found"
)

type ReviewActor struct {
	ActorType   string `json:"actor_type"`             // "operator" | "agent"
	ActorID     string `json:"actor_id"`               // server-derived (e.g. Tailscale login or "uid:<uid>")
	DisplayName string `json:"display_name,omitempty"` // optional untrusted caller display label
}

type ReviewAnchor struct {
	Kind           string `json:"kind"` // "quote" | "lines" | "file"
	Exact          string `json:"exact,omitempty"`
	Prefix         string `json:"prefix,omitempty"`
	Suffix         string `json:"suffix,omitempty"`
	StartLine      int    `json:"start_line,omitempty"`
	EndLine        int    `json:"end_line,omitempty"`
	SectionHeading string `json:"section_heading,omitempty"`
}

// ReviewSourceSpan binds a suggestion to an exact UTF-8 byte interval of the
// complete original file bytes so edits never silently target the wrong bytes.
type ReviewSourceSpan struct {
	BaseSHA256          string `json:"base_sha256"`
	StartByte           int    `json:"start_byte"`
	EndByte             int    `json:"end_byte"`
	OriginalText        string `json:"original_text"`
	LineStart           int    `json:"line_start"`
	LineEnd             int    `json:"line_end"`
	ExpectedAfterSHA256 string `json:"expected_after_sha256,omitempty"`
}

type ReviewReply struct {
	ID        string      `json:"id"`
	Author    ReviewActor `json:"author"`
	Body      string      `json:"body"`
	CreatedAt string      `json:"created_at"`
}

type ReviewThread struct {
	ID         string            `json:"id"`
	Kind       string            `json:"kind"`   // "comment" | "suggestion"
	Status     string            `json:"status"` // "open" | "resolved"
	CreatedBy  ReviewActor       `json:"created_by"`
	CreatedAt  string            `json:"created_at"`
	UpdatedAt  string            `json:"updated_at"`
	ResolvedAt string            `json:"resolved_at,omitempty"`
	ResolvedBy *ReviewActor      `json:"resolved_by,omitempty"`
	Anchor     ReviewAnchor      `json:"anchor"`
	SourceSpan *ReviewSourceSpan `json:"source_span,omitempty"`
	Comment    string            `json:"comment"`
	// Suggestion is non-nil when Kind == "suggestion". An explicit empty string
	// ("") represents deleting the anchored passage.
	Suggestion *string       `json:"suggestion,omitempty"`
	Replies    []ReviewReply `json:"replies"`
	// DiskState is computed live on read/show and NEVER persisted as resolved:
	// "unchanged" | "applied_exact" | "likely_applied" | "file_changed" | "file_missing".
	DiskState      string `json:"disk_state,omitempty"`
	ImportSourceID string `json:"import_source_id,omitempty"`
}

type ReviewDocument struct {
	SchemaVersion      int            `json:"schema_version"`
	DocKey             string         `json:"doc_key"`
	CanonicalPath      string         `json:"canonical_path"`
	DisplayPath        string         `json:"display_path"`
	Realm              string         `json:"realm,omitempty"`
	Revision           uint64         `json:"revision"`
	ProjectionRevision uint64         `json:"projection_revision,omitempty"`
	UpdatedAt          string         `json:"updated_at"`
	AppliedOpIDs       []string       `json:"applied_op_ids,omitempty"`
	Threads            []ReviewThread `json:"threads"`
}

type ReviewDocSummary struct {
	DocKey        string `json:"doc_key"`
	Realm         string `json:"realm,omitempty"`
	CanonicalPath string `json:"canonical_path"`
	DisplayPath   string `json:"display_path"`
	Revision      uint64 `json:"revision"`
	OpenCount     int    `json:"open_count"`
	ResolvedCount int    `json:"resolved_count"`
	UpdatedAt     string `json:"updated_at"`
	ReviewMDPath  string `json:"review_md_path,omitempty"`
}

type ReviewListResponse struct {
	Realm   string             `json:"realm,omitempty"`
	Items   []ReviewDocSummary `json:"items"`
	Partial bool               `json:"partial,omitempty"`
	Errors  []string           `json:"errors,omitempty"`
}

type ReviewGetResponse struct {
	Enabled      bool            `json:"enabled"`
	Realm        string          `json:"realm,omitempty"`
	Document     *ReviewDocument `json:"document,omitempty"`
	ReviewMDPath string          `json:"review_md_path,omitempty"`
	ReviewMD     string          `json:"review_md,omitempty"`
	CriticMD     string          `json:"critic_md,omitempty"`
	CriticReason string          `json:"critic_reason,omitempty"`
	CurrentSHA   string          `json:"current_sha256,omitempty"`
}

type ReviewImportItem struct {
	SourceID   string       `json:"source_id,omitempty"`
	Anchor     ReviewAnchor `json:"anchor"`
	Comment    string       `json:"comment"`
	Suggestion *string      `json:"suggestion,omitempty"`
	CreatedAt  string       `json:"created_at,omitempty"`
}

type ReviewMutateRequest struct {
	Path             string             `json:"path"`
	Action           string             `json:"action"` // create | reply | revise | resolve | reopen | delete | import_v1
	OpID             string             `json:"op_id"`
	ExpectedRevision *uint64            `json:"expected_revision,omitempty"`
	Actor            ReviewActor        `json:"actor"`
	ThreadID         string             `json:"thread_id,omitempty"`
	Anchor           *ReviewAnchor      `json:"anchor,omitempty"`
	SourceSpan       *ReviewSourceSpan  `json:"source_span,omitempty"`
	Comment          string             `json:"comment,omitempty"`
	Suggestion       *string            `json:"suggestion,omitempty"`
	ClearSuggestion  bool               `json:"clear_suggestion,omitempty"`
	Body             string             `json:"body,omitempty"`
	ImportItems      []ReviewImportItem `json:"import_items,omitempty"`
}

type ReviewMutateResponse struct {
	Replayed          bool            `json:"replayed,omitempty"`
	Conflict          bool            `json:"conflict,omitempty"`
	ErrorCode         string          `json:"error_code,omitempty"`
	Error             string          `json:"error,omitempty"`
	ThreadID          string          `json:"thread_id,omitempty"`
	Document          *ReviewDocument `json:"document,omitempty"`
	ReviewMDPath      string          `json:"review_md_path,omitempty"`
	ReviewMD          string          `json:"review_md,omitempty"`
	ImportedSourceIDs []string        `json:"imported_source_ids,omitempty"`
	SkippedCount      int             `json:"skipped_count,omitempty"`
}
