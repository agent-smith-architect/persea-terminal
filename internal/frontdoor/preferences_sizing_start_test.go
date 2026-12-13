package frontdoor

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestPreferencesNewSessionSizeAndStartWorkspaceID(t *testing.T) {
	defaults := defaultPreferences()
	if defaults.NewSessionSize.Mode != "server" || defaults.NewSessionSize.Columns != 0 || defaults.NewSessionSize.Rows != 0 {
		t.Fatalf("unexpected default new_session_size: %+v", defaults.NewSessionSize)
	}
	if defaults.StartWorkspaceID != nil {
		t.Fatalf("expected nil default start_workspace_id, got %q", *defaults.StartWorkspaceID)
	}

	wsID := "0123456789abcdef0123456789abcdef"
	invalidCases := []struct {
		name string
		size NewSessionSize
		ws   *string
	}{
		{"empty_mode", NewSessionSize{Mode: ""}, nil},
		{"unknown_mode", NewSessionSize{Mode: "auto"}, nil},
		{"server_with_dims", NewSessionSize{Mode: "server", Columns: 120, Rows: 36}, nil},
		{"fit_window_with_dims", NewSessionSize{Mode: "fit-window", Columns: 120, Rows: 36}, nil},
		{"fixed_missing_dims", NewSessionSize{Mode: "fixed"}, nil},
		{"fixed_too_small", NewSessionSize{Mode: "fixed", Columns: 19, Rows: 24}, nil},
		{"fixed_too_large", NewSessionSize{Mode: "fixed", Columns: 301, Rows: 24}, nil},
		{"bad_ws_short", defaultNewSessionSize(), strPtr("abcd")},
		{"bad_ws_upper", defaultNewSessionSize(), strPtr("0123456789ABCDEF0123456789ABCDEF")},
		{"bad_ws_nonhex", defaultNewSessionSize(), strPtr("0123456789abcdef0123456789abcdeg")},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			p := defaultPreferences().Preferences
			p.NewSessionSize = tc.size
			p.StartWorkspaceID = tc.ws
			if err := validatePreferences(p); err == nil {
				t.Fatalf("expected validation error for %s", tc.name)
			}
		})
	}

	path := filepath.Join(shortTestDir(t), "preferences.json")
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

	// 1. PUT with fixed new_session_size and start_workspace_id persists cleanly.
	put1 := put(`"0"`, `{"version":1,"theme":"default","font_size":null,"composer_font_size":11,"terminal_position":"top-center","terminal_font":"persea-mono","default_session":null,"new_session_size":{"mode":"fixed","columns":160,"rows":48},"start_workspace_id":"`+wsID+`"}`)
	if put1.Code != http.StatusOK {
		t.Fatalf("put1 status = %d body=%s", put1.Code, put1.Body.String())
	}
	var resp1 preferencesResponse
	if err := json.Unmarshal(put1.Body.Bytes(), &resp1); err != nil {
		t.Fatal(err)
	}
	if resp1.NewSessionSize != (NewSessionSize{Mode: "fixed", Columns: 160, Rows: 48}) || resp1.StartWorkspaceID == nil || *resp1.StartWorkspaceID != wsID {
		t.Fatalf("unexpected put1 response: %+v", resp1)
	}

	// 2. Older-client PUT omitting new_session_size and start_workspace_id preserves stored values.
	put2 := put(`"1"`, `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"top-left","default_session":null}`)
	if put2.Code != http.StatusOK {
		t.Fatalf("put2 status = %d body=%s", put2.Code, put2.Body.String())
	}
	var resp2 preferencesResponse
	if err := json.Unmarshal(put2.Body.Bytes(), &resp2); err != nil {
		t.Fatal(err)
	}
	if resp2.Theme != "dracula" || resp2.NewSessionSize != (NewSessionSize{Mode: "fixed", Columns: 160, Rows: 48}) || resp2.StartWorkspaceID == nil || *resp2.StartWorkspaceID != wsID {
		t.Fatalf("omitted fields must preserve stored values, got %+v", resp2)
	}

	// 3. Explicit null clears start_workspace_id and switches new_session_size to fit-window.
	put3 := put(`"2"`, `{"version":1,"theme":"dracula","font_size":14,"composer_font_size":12,"terminal_position":"top-left","terminal_font":"persea-mono","default_session":null,"new_session_size":{"mode":"fit-window"},"start_workspace_id":null}`)
	if put3.Code != http.StatusOK {
		t.Fatalf("put3 status = %d body=%s", put3.Code, put3.Body.String())
	}
	var resp3 preferencesResponse
	if err := json.Unmarshal(put3.Body.Bytes(), &resp3); err != nil {
		t.Fatal(err)
	}
	if resp3.NewSessionSize != (NewSessionSize{Mode: "fit-window"}) || resp3.StartWorkspaceID != nil {
		t.Fatalf("expected fit-window + nil start_workspace_id, got %+v", resp3)
	}

	// 4. Reload from disk retains new fields cleanly.
	reloaded, err := newPreferencesStore(path)
	if err != nil {
		t.Fatal(err)
	}
	got := reloaded.get(cfg.Ingress.OperatorLogin)
	if got.NewSessionSize != (NewSessionSize{Mode: "fit-window"}) || got.StartWorkspaceID != nil || got.Revision != 3 {
		t.Fatalf("unexpected reloaded record: %+v", got)
	}

	// 5. Invalid wire payloads rejected 400.
	for name, body := range map[string]string{
		"null_new_session_size":  `{"version":1,"theme":"default","font_size":null,"composer_font_size":11,"terminal_position":"top-center","default_session":null,"new_session_size":null}`,
		"server_extra_dims":      `{"version":1,"theme":"default","font_size":null,"composer_font_size":11,"terminal_position":"top-center","default_session":null,"new_session_size":{"mode":"server","columns":120,"rows":36}}`,
		"fixed_oob":              `{"version":1,"theme":"default","font_size":null,"composer_font_size":11,"terminal_position":"top-center","default_session":null,"new_session_size":{"mode":"fixed","columns":10,"rows":24}}`,
		"bad_start_workspace_id": `{"version":1,"theme":"default","font_size":null,"composer_font_size":11,"terminal_position":"top-center","default_session":null,"start_workspace_id":"not-a-hex-id"}`,
		"empty_start_workspace":  `{"version":1,"theme":"default","font_size":null,"composer_font_size":11,"terminal_position":"top-center","default_session":null,"start_workspace_id":""}`,
	} {
		t.Run(name, func(t *testing.T) {
			w := put(`"3"`, body)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("%s status = %d body=%s", name, w.Code, w.Body.String())
			}
		})
	}
}
