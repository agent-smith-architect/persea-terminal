package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrokerNotesConfigValidation(t *testing.T) {
	base := func() map[string]any {
		return map[string]any{
			"realm":     "desk-a7",
			"front_uid": 1000,
			"servers":   []map[string]any{{"label": "primary", "socket_name": "main"}},
			"notes_dir": "/var/lib/persea-terminal-notes/desk-a7",
		}
	}
	loadBroker := func(doc map[string]any) (Broker, error) {
		raw, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "broker.json")
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		return LoadBroker(path)
	}

	// Valid decoupled notes config (no file_browser at all).
	cfg, err := loadBroker(base())
	if err != nil {
		t.Fatalf("expected valid decoupled notes config, got error: %v", err)
	}
	if cfg.NotesDir != "/var/lib/persea-terminal-notes/desk-a7" {
		t.Fatalf("unexpected NotesDir: %q", cfg.NotesDir)
	}

	// Custom notes_root + exact <notes_root>/<realm>.
	custom := base()
	custom["notes_root"] = "/srv/persea-notes"
	custom["notes_dir"] = "/srv/persea-notes/desk-a7"
	if _, err := loadBroker(custom); err != nil {
		t.Fatalf("expected valid custom notes_root config, got error: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(map[string]any)
		want   string
	}{
		{
			name: "notes_root_without_notes_dir",
			mutate: func(m map[string]any) {
				delete(m, "notes_dir")
				m["notes_root"] = "/srv/persea-notes"
			},
			want: "notes_root requires notes_dir",
		},
		{
			name: "descendant_under_realm_rejected",
			mutate: func(m map[string]any) {
				m["notes_dir"] = "/var/lib/persea-terminal-notes/desk-a7/sub"
			},
			want: "notes_dir must equal",
		},
		{
			name: "wrong_realm_leaf_rejected",
			mutate: func(m map[string]any) {
				m["notes_dir"] = "/var/lib/persea-terminal-notes/other"
			},
			want: "notes_dir must equal",
		},
		{
			name: "overlap_forbidden_state_dir",
			mutate: func(m map[string]any) {
				m["notes_root"] = "/var/lib/persea-terminal/notes"
				m["notes_dir"] = "/var/lib/persea-terminal/notes/desk-a7"
			},
			want: "notes_root must be a clean absolute path outside",
		},
		{
			name: "overlap_staging",
			mutate: func(m map[string]any) {
				m["image_staging_root"] = "/srv/shared"
				m["image_staging_dir"] = "/srv/shared/desk-a7"
				m["notes_root"] = "/srv/shared"
				m["notes_dir"] = "/srv/shared/desk-a7"
			},
			want: "must not overlap",
		},
		{
			name: "overlap_reviews",
			mutate: func(m map[string]any) {
				m["file_browser"] = map[string]any{
					"enabled": true,
					"reviews": true,
					"roots":   []map[string]any{{"label": "w", "path": "/srv/work"}},
				}
				m["review_root"] = "/srv/shared-rev"
				m["review_dir"] = "/srv/shared-rev/desk-a7"
				m["notes_root"] = "/srv/shared-rev"
				m["notes_dir"] = "/srv/shared-rev/desk-a7"
			},
			want: "must not overlap",
		},
		{
			name: "overlap_browse_root_child",
			mutate: func(m map[string]any) {
				m["file_browser"] = map[string]any{
					"enabled": true,
					"roots":   []map[string]any{{"label": "w", "path": "/srv/work"}},
				}
				m["notes_root"] = "/srv/work/notes"
				m["notes_dir"] = "/srv/work/notes/desk-a7"
			},
			want: "must not overlap",
		},
		{
			name: "overlap_browse_root_parent",
			mutate: func(m map[string]any) {
				m["file_browser"] = map[string]any{
					"enabled": true,
					"roots":   []map[string]any{{"label": "w", "path": "/srv/work/repo"}},
				}
				m["notes_root"] = "/srv/work"
				m["notes_dir"] = "/srv/work/desk-a7"
			},
			want: "must not overlap",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := base()
			tc.mutate(doc)
			_, err := loadBroker(doc)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected error containing %q, got %q", tc.want, err.Error())
			}
		})
	}
}

func TestFrontNotesConfigValidation(t *testing.T) {
	base := func() map[string]any {
		return map[string]any{
			"ingress": map[string]any{
				"socket_path":     "/run/persea-terminal/front.sock",
				"peer_uid":        0,
				"canonical_host":  "terminal.example.ts.net",
				"operator_login":  "op@example.invalid",
				"max_connections": 16,
			},
			"alias_store_path": "/var/lib/persea-terminal/aliases.json",
			"realms": []map[string]any{
				{
					"name":       "desk-a7",
					"socket":     "/run/persea-terminal-desk-a7/broker.sock",
					"broker_uid": 1000,
					"notes":      true,
				},
			},
		}
	}
	loadFront := func(doc map[string]any) (Front, error) {
		raw, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "front.json")
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		return LoadFront(path)
	}

	cfg, err := loadFront(base())
	if err != nil {
		t.Fatalf("expected valid decoupled front notes config, got error: %v", err)
	}
	if !cfg.Realms[0].Notes || cfg.Realms[0].FileBrowser {
		t.Fatalf("expected Notes=true and FileBrowser=false, got %+v", cfg.Realms[0])
	}

	cases := []struct {
		name   string
		mutate func(map[string]any)
		want   string
	}{
		{
			name: "notes_root_without_any_notes_realm",
			mutate: func(m map[string]any) {
				m["notes_root"] = "/srv/persea-notes"
				m["realms"].([]map[string]any)[0]["notes"] = false
			},
			want: "notes_root requires",
		},
		{
			name: "notes_root_overlaps_review_root",
			mutate: func(m map[string]any) {
				m["notes_root"] = "/srv/shared/notes"
				m["review_root"] = "/srv/shared"
				m["realms"].([]map[string]any)[0]["file_browser"] = true
				m["realms"].([]map[string]any)[0]["reviews"] = true
			},
			want: "must not overlap",
		},
		{
			name: "notes_root_overlaps_staging_root",
			mutate: func(m map[string]any) {
				m["notes_root"] = "/srv/staging-share"
				m["image_staging_root"] = "/srv/staging-share/sub"
				m["image_upload_max_bytes"] = 2 << 20
			},
			want: "must not overlap",
		},
		{
			name: "notes_root_overlaps_diagnostics",
			mutate: func(m map[string]any) {
				m["notes_root"] = "/var/lib/persea-terminal-diagnostics/sub"
			},
			want: "notes_root must not overlap diagnostic trace",
		},
		{
			name: "notes_root_overlaps_usage_gauge",
			mutate: func(m map[string]any) {
				m["notes_root"] = "/srv/gauge/notes"
				m["usage_gauge_dir"] = "/srv/gauge"
			},
			want: "must not overlap",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := base()
			tc.mutate(doc)
			_, err := loadFront(doc)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected error containing %q, got %q", tc.want, err.Error())
			}
		})
	}
}
