package proto

import (
	"encoding/json"
	"testing"
)

func testEphemeralAuthority() Authority {
	return Authority{
		Realm:          "local",
		Server:         "default",
		UID:            1000,
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "boot-test",
		ServerPID:      1234,
		ServerStart:    5678,
		SessionID:      "$7",
		SessionCreated: 1700000000,
	}
}

func TestValidEphemeralWorkspaceScope(t *testing.T) {
	valid := []string{
		"",
		"standalone",
		"ws:0123456789abcdef0123456789abcdef",
		"scratch:abc123_XYZ-9",
	}
	for _, s := range valid {
		if !ValidEphemeralWorkspaceScope(s) {
			t.Fatalf("expected valid scope %q", s)
		}
	}
	invalid := []string{
		"ws:short",
		"ws:0123456789ABCDEF0123456789abcdef",
		"ws:0123456789abcdef0123456789abcde!",
		"scratch:",
		"scratch:bad;cmd",
		"scratch:bad\ttab",
		"scratch:#(id)",
		"other:123",
	}
	for _, s := range invalid {
		if ValidEphemeralWorkspaceScope(s) {
			t.Fatalf("expected invalid scope %q to be rejected", s)
		}
	}
}

func TestDecodeClientControlEphemeralCreateAndSetScope(t *testing.T) {
	auth := testEphemeralAuthority()
	goodCases := []map[string]any{
		{"type": ControlEphemeralCreate, "server_label": "default"},
		{
			"type":            ControlEphemeralCreate,
			"server_label":    "default",
			"cols":            120,
			"rows":            36,
			"workspace_scope": "ws:0123456789abcdef0123456789abcdef",
		},
		{
			"type":            ControlEphemeralCreate,
			"server_label":    "default",
			"cols":            EphemeralMinCols,
			"rows":            EphemeralMinRows,
			"workspace_scope": "standalone",
		},
		{
			"type":            ControlEphemeralSetScope,
			"authority":       auth,
			"workspace_scope": "scratch:temp-1",
		},
	}
	for i, tc := range goodCases {
		raw, err := json.Marshal(tc)
		if err != nil {
			t.Fatalf("marshal good case %d: %v", i, err)
		}
		if _, err := DecodeClientControl(raw); err != nil {
			t.Fatalf("expected good case %d to decode cleanly: %v (raw=%s)", i, err, string(raw))
		}
	}

	badCases := []struct {
		name string
		body map[string]any
	}{
		{"cols_only", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "cols": 120}},
		{"rows_only", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "rows": 36}},
		{"cols_below_min", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "cols": 79, "rows": 36}},
		{"cols_above_max", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "cols": 241, "rows": 36}},
		{"rows_below_min", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "cols": 120, "rows": 19}},
		{"rows_above_max", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "cols": 120, "rows": 81}},
		{"bad_create_scope", map[string]any{"type": ControlEphemeralCreate, "server_label": "default", "workspace_scope": "ws:nothex"}},
		{"set_scope_empty", map[string]any{"type": ControlEphemeralSetScope, "authority": auth, "workspace_scope": ""}},
		{"set_scope_missing", map[string]any{"type": ControlEphemeralSetScope, "authority": auth}},
		{"set_scope_invalid", map[string]any{"type": ControlEphemeralSetScope, "authority": auth, "workspace_scope": "ws:bad;inject"}},
		{"set_scope_no_auth", map[string]any{"type": ControlEphemeralSetScope, "workspace_scope": "standalone"}},
	}
	for _, tc := range badCases {
		raw, err := json.Marshal(tc.body)
		if err != nil {
			t.Fatalf("marshal bad case %s: %v", tc.name, err)
		}
		if _, err := DecodeClientControl(raw); err == nil {
			t.Fatalf("expected bad case %s to fail DecodeClientControl (raw=%s)", tc.name, string(raw))
		}
	}
}
