package frontdoor

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPreferencesTerminalFontAndPerseaMidnightTheme(t *testing.T) {
	if got := defaultPreferences().TerminalFont; got != "persea-mono" {
		t.Fatalf("default terminal_font=%q, want persea-mono", got)
	}
	for _, tc := range []struct {
		theme string
		font  string
		valid bool
	}{
		{"default", "persea-mono", true},
		{"persea-midnight", "persea-mono", true},
		{"persea-midnight", "system", true},
		{"dracula", "system", true},
		{"default", "", false},
		{"default", "JetBrains Mono", false},
		{"default", "System", false},
		{"default", "persea_mono", false},
	} {
		p := preferencesFixture(tc.theme, 14)
		p.TerminalFont = tc.font
		if err := validatePreferences(p); (err == nil) != tc.valid {
			t.Fatalf("theme=%q font=%q -> err=%v, want valid=%v", tc.theme, tc.font, err, tc.valid)
		}
	}

	dir := shortTestDir(t)
	path := filepath.Join(dir, "preferences.json")
	const preField = `{"version":1,"operators":[{"operator":"operator@example.com","theme":"default","font_size":null,"composer_font_size":12,"terminal_position":"top-center","default_session":null,"revision":2,"created_at":"2026-08-01T10:00:00Z","updated_at":"2026-08-02T11:00:00Z"}]}`
	if err := os.WriteFile(path, []byte(preField), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := newPreferencesStore(path)
	if err != nil {
		t.Fatalf("pre-terminal-font store refused: %v", err)
	}
	got := store.get("operator@example.com")
	if got.TerminalFont != "persea-mono" || got.Revision != 2 {
		t.Fatalf("pre-terminal-font record=%+v", got)
	}

	// API PUT sets terminal_font="system" and theme="persea-midnight", then a
	// subsequent PUT from an older client omitting terminal_font MUST preserve
	// the stored "system" choice instead of resetting it to default.
	cfg := ergoFrontConfig(t)
	cfg.PreferencesStorePath = path
	server := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	if server.preferencesErr != nil {
		t.Fatal(server.preferencesErr)
	}
	put := func(ifMatch, body string) *httptest.ResponseRecorder {
		return ergoRequest(t, server, http.MethodPut, "http://localhost/api/preferences", "application/json", strings.NewReader(body), func(r *http.Request) {
			r.Header.Set("If-Match", ifMatch)
		})
	}

	w1 := put(`"2"`, `{"version":1,"theme":"persea-midnight","font_size":null,"composer_font_size":12,"terminal_position":"top-center","terminal_font":"system","default_session":null}`)
	if w1.Code != http.StatusOK {
		t.Fatalf("explicit terminal_font PUT status=%d body=%s", w1.Code, w1.Body.String())
	}
	var resp1 preferencesResponse
	if err := json.Unmarshal(w1.Body.Bytes(), &resp1); err != nil {
		t.Fatal(err)
	}
	if resp1.Theme != "persea-midnight" || resp1.TerminalFont != "system" || resp1.Revision != 3 {
		t.Fatalf("unexpected resp1=%+v", resp1)
	}

	// Omitting terminal_font preserves stored "system".
	w2 := put(`"3"`, `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"center","default_session":null}`)
	if w2.Code != http.StatusOK {
		t.Fatalf("omitted terminal_font PUT status=%d body=%s", w2.Code, w2.Body.String())
	}
	var resp2 preferencesResponse
	if err := json.Unmarshal(w2.Body.Bytes(), &resp2); err != nil {
		t.Fatal(err)
	}
	if resp2.Theme != "dracula" || resp2.TerminalFont != "system" || resp2.Revision != 4 {
		t.Fatalf("omitted terminal_font clobbered stored value: %+v", resp2)
	}

	// Explicit null or invalid terminal_font is rejected with 400.
	for name, body := range map[string]string{
		"null":    `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"center","terminal_font":null,"default_session":null}`,
		"empty":   `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"center","terminal_font":"","default_session":null}`,
		"unknown": `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"center","terminal_font":"comic-sans","default_session":null}`,
		"number":  `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"center","terminal_font":1,"default_session":null}`,
	} {
		w := put(`"4"`, body)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s: status=%d, want 400", name, w.Code)
		}
	}
}
