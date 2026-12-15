package frontdoor

import (
	"encoding/json"
	"io"
	"math"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

// GET /api/usage serves read-only, provider-agnostic coding-agent subscription
// usage snapshots from Front.UsageGaugeDir (regular `<id>_current.json` files).
// Requires ingress operator identity, sets Cache-Control: no-store, refuses
// symlinks/oversized files, and maps provider failures to a closed reason set
// without echoing raw internal errors or filesystem paths.

const (
	usageMaxFiles     = 16
	usageMaxFileBytes = 32 * 1024
	usageStaleAfter   = 45 * time.Minute
)

var (
	usageProviderIDRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
	usage5hTokenRE    = regexp.MustCompile(`(^|[^a-z0-9])5h([^a-z0-9]|$)`)
	usage7dTokenRE    = regexp.MustCompile(`(^|[^a-z0-9])(weekly|7d|7[- ]?days?)([^a-z0-9]|$)`)
	usage24hTokenRE   = regexp.MustCompile(`(^|[^a-z0-9])(daily|24h|24\s*hr|1d|1[- ]?day)([^a-z0-9]|$)`)
	usage30dTokenRE   = regexp.MustCompile(`(^|[^a-z0-9])(monthly|30d|30[- ]?days?)([^a-z0-9]|$)`)
)

type usageWindowResponse struct {
	ID            string  `json:"id"`
	Label         string  `json:"label"`
	Group         string  `json:"group,omitempty"`
	Role          string  `json:"role,omitempty"`
	UsedPct       float64 `json:"used_pct"`
	RemainingPct  float64 `json:"remaining_pct"`
	WindowSeconds int     `json:"window_seconds,omitempty"`
	ResetsAt      string  `json:"resets_at,omitempty"`
	ResetsIn      string  `json:"resets_in,omitempty"`
}

type usageProviderResponse struct {
	ID           string                `json:"id"`
	Label        string                `json:"label"`
	Status       string                `json:"status"`
	Plan         string                `json:"plan,omitempty"`
	UpdatedAt    string                `json:"updated_at,omitempty"`
	Stale        bool                  `json:"stale"`
	LimitReached bool                  `json:"limit_reached,omitempty"`
	Reason       string                `json:"reason,omitempty"`
	Windows      []usageWindowResponse `json:"windows"`
}

type usageAPIResponse struct {
	Enabled     bool                    `json:"enabled"`
	GeneratedAt string                  `json:"generated_at"`
	Providers   []usageProviderResponse `json:"providers"`
}

type rawUsageWindow struct {
	ID            string          `json:"id"`
	Label         string          `json:"label"`
	Group         string          `json:"group"`
	Available     *bool           `json:"available"`
	UsedPct       *float64        `json:"used_pct"`
	WindowSeconds json.RawMessage `json:"window_seconds"`
	ResetsAt      string          `json:"resets_at"`
	ResetsIn      string          `json:"resets_in"`
}

type rawUsageFile struct {
	TS           string           `json:"ts"`
	UsageUpdated string           `json:"_usage_updated_at"`
	Provider     string           `json:"provider"`
	Label        string           `json:"label"`
	Status       string           `json:"status"`
	Plan         string           `json:"plan"`
	Stale        bool             `json:"stale"`
	Reason       string           `json:"reason"`
	Error        string           `json:"error"`
	LimitReached bool             `json:"limit_reached"`
	Session      *rawUsageWindow  `json:"session"`
	Weekly       *rawUsageWindow  `json:"weekly"`
	Windows      []rawUsageWindow `json:"windows"`
}

func defaultProviderLabel(id string) string {
	switch id {
	case "claude":
		return "Claude"
	case "codex":
		return "Codex"
	case "antigravity":
		return "Antigravity"
	case "cursor":
		return "Cursor"
	default:
		if id == "" {
			return "Agent"
		}
		return strings.ToUpper(id[:1]) + id[1:]
	}
}

func sanitizeUsageText(value string, maxLen int) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(trimmed))
	for _, r := range trimmed {
		if r < 32 || r == 127 {
			continue
		}
		b.WriteRune(r)
		if b.Len() >= maxLen {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

func sanitizeUsageTimestamp(raw string) (string, time.Time, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 64 {
		return "", time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			if parsed.Year() <= 1971 {
				return "", time.Time{}, false
			}
			return parsed.UTC().Format(time.RFC3339), parsed.UTC(), true
		}
	}
	return "", time.Time{}, false
}

func clampPct(value float64) (float64, bool) {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0, false
	}
	if value < 0 {
		value = 0
	} else if value > 100 {
		value = 100
	}
	return math.Round(value*10) / 10, true
}

func parseOptionalWindowSeconds(raw json.RawMessage) int {
	if len(raw) == 0 {
		return 0
	}
	var f float64
	if err := json.Unmarshal(raw, &f); err != nil {
		return 0
	}
	if math.IsNaN(f) || math.IsInf(f, 0) || math.Trunc(f) != f {
		return 0
	}
	if f < 300 || f > 31622400 {
		return 0
	}
	return int(f)
}

func inferUsageWindowSeconds(explicit int, id, label string) int {
	if explicit >= 300 && explicit <= 31622400 {
		return explicit
	}
	lowID := strings.ToLower(strings.TrimSpace(id))
	lowLabel := strings.ToLower(strings.TrimSpace(label))
	combined := lowID + " " + lowLabel
	switch {
	case usage7dTokenRE.MatchString(combined):
		return 7 * 24 * 3600
	case usage30dTokenRE.MatchString(combined):
		return 30 * 24 * 3600
	case usage24hTokenRE.MatchString(combined):
		return 24 * 3600
	case usage5hTokenRE.MatchString(combined) || lowID == "session":
		return 5 * 3600
	default:
		return 0
	}
}

func normalizeUsageWindow(raw rawUsageWindow, fallbackID, fallbackLabel string) (usageWindowResponse, bool) {
	if raw.Available != nil && !*raw.Available {
		return usageWindowResponse{}, false
	}
	if raw.UsedPct == nil {
		return usageWindowResponse{}, false
	}
	pct, ok := clampPct(*raw.UsedPct)
	if !ok {
		return usageWindowResponse{}, false
	}
	rem, _ := clampPct(100 - pct)
	id := sanitizeUsageText(raw.ID, 32)
	if id == "" {
		id = fallbackID
	}
	label := sanitizeUsageText(raw.Label, 40)
	if label == "" {
		label = fallbackLabel
	}
	resetsAt, _, _ := sanitizeUsageTimestamp(raw.ResetsAt)
	resetsIn := sanitizeUsageText(raw.ResetsIn, 24)
	if strings.EqualFold(resetsIn, "unavailable") {
		resetsIn = ""
	}
	return usageWindowResponse{
		ID:            id,
		Label:         label,
		Group:         sanitizeUsageText(raw.Group, 40),
		UsedPct:       pct,
		RemainingPct:  rem,
		WindowSeconds: inferUsageWindowSeconds(parseOptionalWindowSeconds(raw.WindowSeconds), id, label),
		ResetsAt:      resetsAt,
		ResetsIn:      resetsIn,
	}, true
}

func normalizeUsageStatusAndReason(raw rawUsageFile) (string, string) {
	status := strings.ToLower(strings.TrimSpace(raw.Status))
	reason := strings.ToLower(strings.TrimSpace(raw.Reason))
	switch status {
	case "ok":
		switch reason {
		case "rate_limited", "awaiting_refresh", "refresh_failed", "network":
			return "ok", reason
		default:
			return "ok", ""
		}
	case "unauthenticated":
		if reason == "session_expired" {
			return "unauthenticated", "session_expired"
		}
		return "unauthenticated", "not_signed_in"
	case "unavailable", "skipped":
		if reason == "cli_not_found" {
			return "unavailable", "cli_not_found"
		}
		return "unavailable", "unavailable"
	default:
		switch reason {
		case "rate_limited", "awaiting_refresh", "refresh_failed", "network":
			return "error", reason
		case "session_expired":
			return "unauthenticated", "session_expired"
		case "not_signed_in":
			return "unauthenticated", "not_signed_in"
		default:
			return "error", "error"
		}
	}
}

func parseUsageSnapshotFile(root *os.Root, fileName string, now time.Time) (usageProviderResponse, bool) {
	fallbackID := strings.TrimSuffix(fileName, "_current.json")
	if !usageProviderIDRE.MatchString(fallbackID) {
		return usageProviderResponse{}, false
	}
	// Open strictly relative to the configured directory with O_NOFOLLOW|O_NONBLOCK
	// and validate the opened file descriptor directly to avoid Lstat/Open TOCTOU
	// or FIFO blocking.
	f, err := root.OpenFile(fileName, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return usageProviderResponse{}, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > usageMaxFileBytes {
		return usageProviderResponse{}, false
	}
	data, err := io.ReadAll(io.LimitReader(f, usageMaxFileBytes+1))
	if err != nil || len(data) == 0 || len(data) > usageMaxFileBytes {
		return usageProviderResponse{}, false
	}
	var raw rawUsageFile
	if err := json.Unmarshal(data, &raw); err != nil {
		return usageProviderResponse{}, false
	}

	// Canonical provider ID comes from the filename stem (<id>_current.json)
	// so multi-account collectors (e.g. claude-work_current.json,
	// claude-personal_current.json) never collide on raw.Provider.
	id := fallbackID
	label := sanitizeUsageText(raw.Label, 32)
	if label == "" {
		label = defaultProviderLabel(id)
	}
	plan := sanitizeUsageText(raw.Plan, 24)
	if strings.EqualFold(plan, "unknown") {
		plan = ""
	}
	// Prefer _usage_updated_at (last successful reading) over ts (last poll
	// attempt) so preserved last-known-good snapshots keep their true age.
	updatedISO, updatedTime, hasTime := sanitizeUsageTimestamp(raw.UsageUpdated)
	if !hasTime {
		updatedISO, updatedTime, hasTime = sanitizeUsageTimestamp(raw.TS)
	}
	if !hasTime {
		updatedTime = info.ModTime().UTC()
		updatedISO = updatedTime.Format(time.RFC3339)
		hasTime = true
	}
	stale := raw.Stale || !hasTime || now.Sub(updatedTime) > usageStaleAfter

	status, reason := normalizeUsageStatusAndReason(raw)
	windows := make([]usageWindowResponse, 0, 4)
	if len(raw.Windows) > 0 {
		primaryWeeklyID := "weekly"
		primarySessionID := "session"
		providerName := strings.ToLower(strings.TrimSpace(raw.Provider))
		if providerName == "antigravity" || id == "antigravity" || strings.HasPrefix(id, "antigravity-") || strings.HasPrefix(id, "antigravity_") {
			// Support Antigravity (including multi-account collectors) snapshots that
			// omit top-level weekly/session descriptors while emitting explicit
			// gemini-weekly / gemini-5h IDs.
			primaryWeeklyID = "gemini-weekly"
			primarySessionID = "gemini-5h"
		}
		if raw.Weekly != nil {
			if wid := sanitizeUsageText(raw.Weekly.ID, 32); wid != "" {
				primaryWeeklyID = wid
			}
		}
		if raw.Session != nil {
			if sid := sanitizeUsageText(raw.Session.ID, 32); sid != "" {
				primarySessionID = sid
			}
		}
		assignedWeekly := false
		assignedSession := false
		for idx, w := range raw.Windows {
			if idx >= 8 {
				break
			}
			if norm, ok := normalizeUsageWindow(w, "window", "Quota"); ok {
				switch {
				case !assignedWeekly && (norm.ID == primaryWeeklyID || (raw.Weekly == nil && norm.ID == "weekly")):
					norm.Role = "primary_weekly"
					assignedWeekly = true
				case !assignedSession && (norm.ID == primarySessionID || (raw.Session == nil && norm.ID == "session")):
					norm.Role = "primary_session"
					assignedSession = true
				default:
					norm.Role = "secondary"
				}
				windows = append(windows, norm)
			}
		}
	} else {
		if raw.Session != nil {
			if norm, ok := normalizeUsageWindow(*raw.Session, "session", "5h"); ok {
				norm.Role = "primary_session"
				windows = append(windows, norm)
			}
		}
		if raw.Weekly != nil {
			if norm, ok := normalizeUsageWindow(*raw.Weekly, "weekly", "Weekly"); ok {
				norm.Role = "primary_weekly"
				windows = append(windows, norm)
			}
		}
	}

	return usageProviderResponse{
		ID:           id,
		Label:        label,
		Status:       status,
		Plan:         plan,
		UpdatedAt:    updatedISO,
		Stale:        stale,
		LimitReached: raw.LimitReached,
		Reason:       reason,
		Windows:      windows,
	}, true
}

func readUsageGaugeDir(dir string, now time.Time) []usageProviderResponse {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return []usageProviderResponse{}
	}
	defer root.Close()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []usageProviderResponse{}
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasSuffix(name, "_current.json") {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if len(names) > usageMaxFiles {
		names = names[:usageMaxFiles]
	}
	providers := make([]usageProviderResponse, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, name := range names {
		item, ok := parseUsageSnapshotFile(root, name, now)
		if !ok || seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		providers = append(providers, item)
	}
	return providers
}

func (s *Server) getUsage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid usage request", http.StatusBadRequest)
		return
	}
	now := time.Now().UTC()
	resp := usageAPIResponse{
		Enabled:     s.cfg.UsageGaugeDir != "",
		GeneratedAt: now.Format(time.RFC3339),
		Providers:   []usageProviderResponse{},
	}
	if s.cfg.UsageGaugeDir != "" {
		resp.Providers = readUsageGaugeDir(s.cfg.UsageGaugeDir, now)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(resp)
}
