package frontdoor

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

type agentRefLineGoldenCase struct {
	Name  string `json:"name"`
	Input struct {
		Handle      string `json:"handle"`
		Realm       string `json:"realm"`
		Kind        string `json:"kind"`
		Role        string `json:"role"`
		Name        string `json:"name"`
		Tmux        string `json:"tmux"`
		TmuxIsLast  bool   `json:"tmux_is_last"`
		Server      string `json:"server"`
		SID         string `json:"sid"`
		JSONPath    string `json:"json_path"`
		ExpiresDate string `json:"expires_date"`
		CrossRealm  bool   `json:"cross_realm"`
		DescribeCmd string `json:"describe_cmd"`
		CWD         string `json:"cwd"`
	} `json:"input"`
	Expected string `json:"expected"`
}

func TestFormatAgentRefLineGolden(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "agent_ref_line.golden.json"))
	if err != nil {
		t.Fatalf("read golden file: %v", err)
	}
	var cases []agentRefLineGoldenCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatalf("parse golden file: %v", err)
	}
	if len(cases) == 0 {
		t.Fatal("golden file has no cases")
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			got := formatAgentRefLine(agentRefLineFields{
				Handle:      tc.Input.Handle,
				Realm:       tc.Input.Realm,
				Kind:        tc.Input.Kind,
				Role:        tc.Input.Role,
				Name:        tc.Input.Name,
				Tmux:        tc.Input.Tmux,
				TmuxIsLast:  tc.Input.TmuxIsLast,
				Server:      tc.Input.Server,
				SID:         tc.Input.SID,
				JSONPath:    tc.Input.JSONPath,
				ExpiresDate: tc.Input.ExpiresDate,
				CrossRealm:  tc.Input.CrossRealm,
				DescribeCmd: tc.Input.DescribeCmd,
				CWD:         tc.Input.CWD,
			})
			if got != tc.Expected {
				t.Fatalf("mismatch:\n got: %q\nwant: %q", got, tc.Expected)
			}
			if strings.ContainsAny(got, "\r\n") {
				t.Fatalf("output must be strictly 1 line, got %q", got)
			}
			if utf8.RuneCountInString(got) > 512 {
				t.Fatalf("output exceeded 512 runes: %d", utf8.RuneCountInString(got))
			}
		})
	}

	// P2-8 regression: even an extreme 470-char staged path + valid native ID must NEVER exceed 512 runes
	// and must fall back cleanly to describe= rather than truncating the path or ID.
	hugePath := "/" + strings.Repeat("segment/", 58) + "file-0123456789abcdef0123456789abcdef.json"
	got := formatAgentRefLine(agentRefLineFields{
		Handle:   "ag_k3m7p2qx",
		Realm:    "local",
		Kind:     "codex",
		Name:     "Long task",
		Tmux:     "work-pane-1",
		SID:      "019a2b7c-5d1e-7f00-9c1a-2b3c4d5e6f70",
		JSONPath: hugePath,
	})
	if utf8.RuneCountInString(got) > 512 {
		t.Fatalf("huge path line exceeded 512 runes (%d): %q", utf8.RuneCountInString(got), got)
	}
	if strings.Contains(got, "metadata_json=") && !strings.Contains(got, hugePath) {
		t.Fatalf("formatter must never truncate metadata_json path into a different path: %q", got)
	}
	if !strings.HasPrefix(got, "[tmux=work-pane-1 agent=codex ") || !strings.HasSuffix(got, "]") {
		t.Fatalf("fallback line lost bracketed tmux/agent lead: %q", got)
	}
	if !strings.Contains(got, "handle=ag_k3m7p2qx") || !strings.Contains(got, `describe="persea-terminal agent describe ag_k3m7p2qx --json"`) {
		t.Fatalf("fallback line lost handle or describe fallback: %q", got)
	}
	if strings.Contains(got, "realm=local") {
		t.Fatalf("same-realm local ref must omit redundant realm=local: %q", got)
	}
}
