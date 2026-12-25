package frontdoor

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

const (
	agentRefLineMaxRunes  = 512
	agentRefNameMaxRunes  = 40
	agentRefTmuxMaxRunes  = 64
	agentRefCWDMaxRunes   = 120
)

var (
	agentRefBareValRE = regexp.MustCompile(`^[A-Za-z0-9._:@/+~,-]+$`)
	agentRefSafeSIDRE = regexp.MustCompile(`^[A-Za-z0-9._:@/+-]{1,128}$`)
)

type agentRefLineFields struct {
	Handle      string `json:"handle,omitempty"`
	Realm       string `json:"realm,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Role        string `json:"role,omitempty"`
	Name        string `json:"name,omitempty"`
	Tmux        string `json:"tmux,omitempty"`
	TmuxIsLast  bool   `json:"tmux_is_last,omitempty"`
	Server      string `json:"server,omitempty"`
	SID         string `json:"sid,omitempty"`
	CWD         string `json:"cwd,omitempty"`
	JSONPath    string `json:"json_path,omitempty"`
	ExpiresDate string `json:"expires_date,omitempty"`
	CrossRealm  bool   `json:"cross_realm,omitempty"`
	DescribeCmd string `json:"describe_cmd,omitempty"`
}

var agentRefDateRE = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func isRefLineScrubbedRune(r rune) bool {
	if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
		return true
	}
	switch {
	case r == 0x061c,
		r == 0x200b, r == 0x200c, r == 0x200d, r == 0x200e, r == 0x200f,
		r == 0x2028, r == 0x2029,
		r >= 0x202a && r <= 0x202e,
		r >= 0x2066 && r <= 0x2069,
		r == 0xfeff:
		return true
	}
	return unicode.IsControl(r)
}

func sanitizeRefLineValue(raw string) string {
	if raw == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(raw))
	lastSpace := false
	for _, r := range raw {
		if r == utf8.RuneError || isRefLineScrubbedRune(r) || unicode.IsSpace(r) {
			if b.Len() > 0 && !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
			}
			continue
		}
		if r == '`' {
			b.WriteByte('\'')
			lastSpace = false
			continue
		}
		b.WriteRune(r)
		lastSpace = false
	}
	out := strings.TrimSpace(b.String())
	for strings.Contains(out, "$(") {
		out = strings.ReplaceAll(out, "$(", "$ (")
	}
	return out
}

func truncateRefRunes(s string, maxRunes int, ellipsis bool) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if ellipsis && maxRunes > 1 {
		return string(runes[:maxRunes-1]) + "…"
	}
	return string(runes[:maxRunes])
}

func truncateRefCWD(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	// Keep "…/tail" when possible.
	tailCap := maxRunes - 1
	tail := string(runes[len(runes)-tailCap:])
	if idx := strings.IndexByte(tail, '/'); idx >= 0 && idx < len(tail)-1 {
		return "…" + tail[idx:]
	}
	return "…" + tail
}

func encodeRefLineToken(val string) string {
	if agentRefBareValRE.MatchString(val) {
		return val
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(val)
	return strings.TrimSuffix(buf.String(), "\n")
}

func sanitizeRefNameBrackets(s string) string {
	if !strings.ContainsAny(s, "[]") {
		return s
	}
	return strings.NewReplacer("[", "(", "]", ")").Replace(s)
}

// formatAgentRefLine formats a strictly single-line, bracket-delimited,
// human-readable and machine-parseable logfmt agent or terminal reference,
// shared identically with TypeScript via
// internal/frontdoor/testdata/agent_ref_line.golden.json.
// An omitted `realm=` field implies `realm=local` (same-realm local default).
func formatAgentRefLine(f agentRefLineFields) string {
	handle := sanitizeRefLineValue(f.Handle)
	if handle != "" && !proto.ValidAgentHandle(handle) {
		handle = ""
	}
	realm := sanitizeRefLineValue(f.Realm)
	kind := proto.CanonicalAgentKind(sanitizeRefLineValue(f.Kind))
	isAgent := handle != "" || kind != ""

	role := ""
	if isAgent {
		if r, ok := proto.NormalizeAgentRole(f.Role); ok {
			role = r
		}
	}
	// Rewrite brackets BEFORE sanitizeRefLineValue so hostile "$[id]" becomes
	// "$(id)" first and is then neutralized to "$ (id)" instead of recreating
	// shell command substitution after neutralization.
	name := truncateRefRunes(sanitizeRefLineValue(sanitizeRefNameBrackets(f.Name)), agentRefNameMaxRunes, true)
	tmuxKey := "tmux"
	if f.TmuxIsLast {
		tmuxKey = "last_tmux"
	}
	tmuxVal := truncateRefRunes(sanitizeRefLineValue(f.Tmux), agentRefTmuxMaxRunes, true)
	serverVal := ""
	if handle == "" {
		serverVal = sanitizeRefLineValue(f.Server)
	}
	showRealm := realm != "" && serverVal == "" && (f.CrossRealm || realm != "local")
	sidVal := ""
	if isAgent && agentRefSafeSIDRE.MatchString(f.SID) {
		sidVal = f.SID
	}
	cwdVal := ""
	if handle == "" {
		cwdVal = truncateRefCWD(sanitizeRefLineValue(f.CWD), agentRefCWDMaxRunes)
	}
	metadataJSONPath := ""
	describeCmd := ""
	expiresDate := ""
	if handle != "" {
		if jp := sanitizeRefLineValue(f.JSONPath); jp != "" {
			metadataJSONPath = jp
		}
		if f.CrossRealm {
			if ed := sanitizeRefLineValue(f.ExpiresDate); agentRefDateRE.MatchString(ed) {
				expiresDate = ed
			}
		} else {
			if dc := sanitizeRefLineValue(f.DescribeCmd); dc != "" {
				describeCmd = dc
			} else {
				describeCmd = "persea-terminal agent describe " + handle + " --json"
			}
		}
	}

	build := func(includeRole, includeName, includeCWD, includeSID, useJSON bool) string {
		parts := make([]string, 0, 10)
		add := func(k, v string) {
			if v == "" {
				return
			}
			parts = append(parts, k+"="+encodeRefLineToken(v))
		}
		if tmuxVal != "" {
			add(tmuxKey, tmuxVal)
		}
		if kind != "" {
			add("agent", kind)
		}
		if showRealm {
			add("realm", realm)
		}
		if includeRole && role != "" {
			add("role", role)
		}
		if includeName && name != "" {
			add("name", name)
		}
		if serverVal != "" {
			add("server", serverVal)
		}
		if includeSID && sidVal != "" {
			add("sid", sidVal)
		}
		if includeCWD && cwdVal != "" {
			add("cwd", cwdVal)
		}
		if handle != "" {
			add("handle", handle)
		}
		if f.CrossRealm && handle != "" {
			if useJSON && metadataJSONPath != "" {
				add("metadata_json", metadataJSONPath)
				if expiresDate != "" {
					add("expires", expiresDate)
				}
			} else {
				add("lookup", "source_realm_only")
			}
		} else if handle != "" {
			if useJSON && metadataJSONPath != "" {
				add("metadata_json", metadataJSONPath)
			} else if describeCmd != "" {
				add("describe", describeCmd)
			}
		}
		if len(parts) == 0 {
			return ""
		}
		return "[" + strings.Join(parts, " ") + "]"
	}

	// Progressive drop order under the 512-rune budget.
	// tmux, agent, realm, and handle are never dropped; metadata_json is never truncated.
	steps := [][5]bool{
		{true, true, true, true, true},
		{true, true, false, true, true},
		{true, false, false, true, true},
		{false, false, false, true, true},
		{false, false, false, false, true},
		{true, true, false, true, false},
		{true, false, false, true, false},
		{false, false, false, true, false},
		{false, false, false, false, false},
	}
	var line string
	for _, st := range steps {
		line = build(st[0], st[1], st[2], st[3], st[4])
		if utf8.RuneCountInString(line) <= agentRefLineMaxRunes {
			return line
		}
	}
	return line
}
