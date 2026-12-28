package frontdoor

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The browser reads the same file, so the two sides cannot drift apart.
func TestAgentCommandLaw(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "agent_command_law.json"))
	if err != nil {
		t.Fatal(err)
	}
	var law struct {
		Launch, Fork []struct {
			Provider, Value string
			Valid           bool
		}
		Commands []struct {
			Value json.RawMessage
			Valid bool
		}
	}
	if err := json.Unmarshal(raw, &law); err != nil {
		t.Fatal(err)
	}
	if len(law.Launch) == 0 || len(law.Fork) == 0 || len(law.Commands) == 0 {
		t.Fatal("the shared cases are missing")
	}
	for _, tc := range law.Launch {
		if got := validAgentLaunchCommand(tc.Value); got != tc.Valid {
			t.Errorf("launch %q: valid = %v, want %v", tc.Value, got, tc.Valid)
		}
	}
	options := map[string]agentForkOptions{"claude": claudeForkOptions, "codex": codexForkOptions}
	for _, tc := range law.Fork {
		if got := options[tc.Provider].valid(tc.Value); got != tc.Valid {
			t.Errorf("fork %s %q: valid = %v, want %v", tc.Provider, tc.Value, got, tc.Valid)
		}
	}
	for _, tc := range law.Commands {
		commands, ok := parseAgentCommandsRaw(tc.Value)
		if got := ok && validAgentCommands(commands); got != tc.Valid {
			t.Errorf("commands %s: valid = %v, want %v", tc.Value, got, tc.Valid)
		}
	}
}

func TestPreferencesAgentCommands(t *testing.T) {
	path := filepath.Join(shortTestDir(t), "preferences.json")
	cfg := ergoFrontConfig(t)
	cfg.PreferencesStorePath = path
	server := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	if server.preferencesErr != nil {
		t.Fatal(server.preferencesErr)
	}
	// body is a complete record; extra adds fields to it.
	body := func(theme, extra string) string {
		return `{"version":1,"theme":"` + theme + `","font_size":null,"composer_font_size":11,"terminal_position":"top-center","default_session":null` + extra + `}`
	}
	put := func(revision, body string) *httptest.ResponseRecorder {
		t.Helper()
		return ergoRequest(t, server, http.MethodPut, "http://localhost/api/preferences", "application/json", strings.NewReader(body), func(r *http.Request) {
			r.Header.Set("If-Match", `"`+revision+`"`)
		})
	}
	// commands returns the field exactly as a browser receives it.
	commands := func(w *httptest.ResponseRecorder, wantStatus int) string {
		t.Helper()
		if w.Code != wantStatus {
			t.Fatalf("status = %d, want %d: %s", w.Code, wantStatus, w.Body.String())
		}
		var response map[string]json.RawMessage
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return string(response["agent_commands"])
	}
	stored := func() []byte {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}

	get := ergoRequest(t, server, http.MethodGet, "http://localhost/api/preferences", "", nil, nil)
	if got := commands(get, http.StatusOK); got != "null" {
		t.Fatalf("before the first save: agent_commands = %s, want null", got)
	}
	// A record saved without commands must stay readable by earlier releases.
	if got := commands(put("0", body("default", "")), http.StatusOK); got != "null" {
		t.Fatalf("a save without commands: agent_commands = %s, want null", got)
	}
	if bytes.Contains(stored(), []byte("agent_commands")) {
		t.Fatalf("the field reached the file before a command was saved: %s", stored())
	}

	const saved = `{"launch":{"claude":"my-claude","grok_build":"grok-build"},"fork":{"codex":"codex --profile review"}}`
	if got := commands(put("1", body("default", `,"agent_commands":`+saved)), http.StatusOK); got != saved {
		t.Fatalf("saved agent_commands = %s, want %s", got, saved)
	}
	if got := commands(put("2", body("dracula", "")), http.StatusOK); got != saved {
		t.Fatalf("a save that leaves the field out must keep it: %s", got)
	}

	// A write on an old revision changes nothing and returns the current record.
	if got := commands(put("1", body("default", `,"agent_commands":{"launch":{},"fork":{}}`)), http.StatusPreconditionFailed); got != saved {
		t.Fatalf("conflict answer = %s, want %s", got, saved)
	}

	before := stored()
	for name, value := range map[string]string{
		"null":             `null`,
		"text":             `"my-claude"`,
		"list":             `[]`,
		"no_groups":        `{}`,
		"no_fork":          `{"launch":{}}`,
		"null_launch":      `{"launch":null,"fork":{}}`,
		"unknown_group":    `{"launch":{},"fork":{},"env":{}}`,
		"unknown_provider": `{"launch":{"shell":"bash"},"fork":{}}`,
		"fork_provider":    `{"launch":{},"fork":{"antigravity":"agy"}}`,
		"arguments":        `{"launch":{"claude":"claude --verbose"},"fork":{}}`,
		"shell_syntax":     `{"launch":{"claude":"claude;id"},"fork":{}}`,
		"newline":          `{"launch":{"claude":"claude\n"},"fork":{}}`,
		"fork_syntax":      `{"launch":{},"fork":{"claude":"claude $(id)"}}`,
		"fork_option":      `{"launch":{},"fork":{"claude":"claude --profile review"}}`,
		"null_command":     `{"launch":{"claude":null},"fork":{}}`,
		"null_fork":        `{"launch":{},"fork":{"codex":null}}`,
		"number":           `{"launch":{"claude":7},"fork":{}}`,
		"upper_case_key":   `{"launch":{"Claude":"claude"},"fork":{}}`,
		"repeated_key":     `{"launch":{"claude":"a","claude":"b"},"fork":{}}`,
	} {
		t.Run(name, func(t *testing.T) {
			if w := put("3", body("default", `,"agent_commands":`+value)); w.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400: %s", w.Code, w.Body.String())
			}
		})
	}
	if !bytes.Equal(before, stored()) {
		t.Fatal("a refused request changed the file")
	}

	// Clearing every command is a choice of its own: it must not read as
	// "never saved", which would invite a device to upload its older commands.
	const cleared = `{"launch":{},"fork":{}}`
	if got := commands(put("3", body("default", `,"agent_commands":`+cleared)), http.StatusOK); got != cleared {
		t.Fatalf("cleared agent_commands = %s, want %s", got, cleared)
	}
	reopened, err := newPreferencesStore(path)
	if err != nil {
		t.Fatal(err)
	}
	record := reopened.get(cfg.Ingress.OperatorLogin)
	if record.AgentCommands == nil || *record.AgentCommands != (AgentCommands{}) || record.Revision != 4 {
		t.Fatalf("reopened record = %+v", record)
	}
}

func TestPreferencesStoreRefusesDamagedAgentCommands(t *testing.T) {
	path := filepath.Join(shortTestDir(t), "preferences.json")
	store, err := newPreferencesStore(path)
	if err != nil {
		t.Fatal(err)
	}
	p := defaultPreferences().Preferences
	p.AgentCommands = &AgentCommands{Launch: AgentLaunchCommands{Claude: "my-claude"}}
	if _, err := store.put("operator@example.com", p, 0); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	damaged := bytes.Replace(data, []byte("my-claude"), []byte("claude; id"), 1)
	if bytes.Equal(damaged, data) {
		t.Fatal("the command is not in the file")
	}
	if err := os.WriteFile(path, damaged, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := newPreferencesStore(path); err == nil {
		t.Fatal("a stored command with shell syntax was accepted")
	}
}
