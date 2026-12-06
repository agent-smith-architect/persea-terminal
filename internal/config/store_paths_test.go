package config

import (
	"strings"
	"testing"
)

func TestLoadFrontOptionalStorePaths(t *testing.T) {
	base := `{"realms":[{"name":"r","socket":"/tmp/b.sock","broker_uid":0}],"alias_store_path":"/tmp/aliases.json"`
	c, err := LoadFront(write(t, base+`}`))
	if err != nil || c.PreferencesStorePath != "" || c.WorkspaceStorePath != "" || c.KeyboardPreferencesStorePath != "" {
		t.Fatalf("absent store paths: %+v %v", c, err)
	}
	c, err = LoadFront(write(t, base+`,"preferences_store_path":"/var/lib/persea-terminal/preferences.json"}`))
	if err != nil || c.PreferencesStorePath != "/var/lib/persea-terminal/preferences.json" {
		t.Fatalf("valid preferences path: %+v %v", c, err)
	}
	c, err = LoadFront(write(t, base+`,"preferences_store_path":"/var/lib/persea-terminal/preferences.json","snippet_store_path":"/var/lib/persea-terminal/snippets.json"}`))
	if err != nil || c.SnippetStorePath != "/var/lib/persea-terminal/snippets.json" {
		t.Fatalf("valid snippet path: %+v %v", c, err)
	}
	c, err = LoadFront(write(t, base+`,"preferences_store_path":"/var/lib/persea-terminal/preferences.json","snippet_store_path":"/var/lib/persea-terminal/snippets.json","workspace_store_path":"/var/lib/persea-terminal/workspaces.json"}`))
	if err != nil || c.WorkspaceStorePath != "/var/lib/persea-terminal/workspaces.json" {
		t.Fatalf("valid workspace path: %+v %v", c, err)
	}
	for name, extra := range map[string]string{
		"keyboard_relative":         `"keyboard_preferences_store_path":"keyboard-v1.json"`,
		"keyboard_unclean":          `"keyboard_preferences_store_path":"/tmp/./keyboard-v1.json"`,
		"keyboard_not_sibling":      `"keyboard_preferences_store_path":"/var/lib/keyboard-v1.json"`,
		"keyboard_reuses_alias":     `"keyboard_preferences_store_path":"/tmp/aliases.json"`,
		"keyboard_reuses_prefs":     `"preferences_store_path":"/tmp/p.json","keyboard_preferences_store_path":"/tmp/p.json"`,
		"keyboard_reuses_snippet":   `"snippet_store_path":"/tmp/s.json","keyboard_preferences_store_path":"/tmp/s.json"`,
		"keyboard_reuses_workspace": `"workspace_store_path":"/tmp/w.json","keyboard_preferences_store_path":"/tmp/w.json"`,
		"workspace_relative":        `"workspace_store_path":"workspaces.json"`,
		"workspace_unclean":         `"workspace_store_path":"/var/lib/persea-terminal/./workspaces.json"`,
		"workspace_reuses_alias":    `"workspace_store_path":"/tmp/aliases.json"`,
		"workspace_reuses_prefs":    `"preferences_store_path":"/tmp/p.json","workspace_store_path":"/tmp/p.json"`,
		"workspace_reuses_snippet":  `"snippet_store_path":"/tmp/s.json","workspace_store_path":"/tmp/s.json"`,
		"snippet_relative":          `"snippet_store_path":"snippets.json"`,
		"snippet_unclean":           `"snippet_store_path":"/var/lib/persea-terminal/./snippets.json"`,
		"snippet_reuses_alias":      `"snippet_store_path":"/tmp/aliases.json"`,
		"snippet_reuses_prefs":      `"preferences_store_path":"/tmp/p.json","snippet_store_path":"/tmp/p.json"`,
		"relative":                  `"preferences_store_path":"preferences.json"`,
		"unclean":                   `"preferences_store_path":"/var/lib/persea-terminal/../preferences.json"`,
		"trailing":                  `"preferences_store_path":"/var/lib/persea-terminal/"`,
		"reuses_alias":              `"preferences_store_path":"/tmp/aliases.json"`,
		"not_a_string":              `"preferences_store_path":1`,
	} {
		if _, err := LoadFront(write(t, base+`,`+extra+`}`)); err == nil || (name != "not_a_string" && !strings.Contains(err.Error(), "_store_path")) {
			t.Fatalf("%s accepted: %v", name, err)
		}
	}
	c, err = LoadFront(write(t, base+`,"keyboard_preferences_store_path":"/tmp/keyboard-v1.json"}`))
	if err != nil || c.KeyboardPreferencesStorePath != "/tmp/keyboard-v1.json" {
		t.Fatalf("valid keyboard path: %+v %v", c, err)
	}
}

func TestLoadBrokerReviewsAndMagikaValidation(t *testing.T) {
	// Valid broker config with reviews enabled & non-overlapping review_dir.
	valid := `{
		"realm":"local",
		"front_uid":1000,
		"servers":[{"label":"s","socket_name":"s"}],
		"review_dir":"/var/lib/persea-terminal-reviews/local",
		"file_browser":{
			"enabled":true,
			"reviews":true,
			"magika_bin":"/usr/local/bin/magika",
			"roots":[{"label":"work","path":"/srv/work"}]
		}
	}`
	b, err := LoadBroker(write(t, valid))
	if err != nil {
		t.Fatalf("expected valid broker config, got %v", err)
	}
	if !b.FileBrowser.Reviews || b.ReviewDir != "/var/lib/persea-terminal-reviews/local" || b.FileBrowser.MagikaBin != "/usr/local/bin/magika" {
		t.Fatalf("unexpected parsed broker fields: %+v", b)
	}

	// Refusal cases: overlap in both directions, image staging overlap, reviews without file_browser.enabled, relative magika_bin.
	badCases := map[string]string{
		"reviews_inside_root": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"review_dir":"/srv/work/reviews","file_browser":{"enabled":true,"reviews":true,"roots":[{"label":"work","path":"/srv/work"}]}}`,
		"root_inside_reviews": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"review_dir":"/srv","file_browser":{"enabled":true,"reviews":true,"roots":[{"label":"work","path":"/srv/work"}]}}`,
		"reviews_equals_root": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"review_dir":"/srv/work","file_browser":{"enabled":true,"reviews":true,"roots":[{"label":"work","path":"/srv/work"}]}}`,
		"reviews_overlaps_staging": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"image_staging_root":"/var/lib/shared","review_dir":"/var/lib/shared/reviews","file_browser":{"enabled":true,"reviews":true,"roots":[{"label":"work","path":"/srv/work"}]}}`,
		"reviews_without_fb": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"file_browser":{"enabled":false,"reviews":true,"roots":[{"label":"work","path":"/srv/work"}]}}`,
		"relative_magika_bin": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"file_browser":{"enabled":true,"magika_bin":"magika","roots":[{"label":"work","path":"/srv/work"}]}}`,
		"unclean_review_dir": `{"realm":"local","front_uid":1000,"servers":[{"label":"s","socket_name":"s"}],"review_dir":"/var/lib/../tmp/reviews","file_browser":{"enabled":true,"reviews":true,"roots":[{"label":"work","path":"/srv/work"}]}}`,
	}
	for name, raw := range badCases {
		if _, err := LoadBroker(write(t, raw)); err == nil {
			t.Fatalf("%s: expected config refusal, got nil", name)
		}
	}

	// Front refusal: realm reviews:true without file_browser:true.
	badFront := `{"realms":[{"name":"r","socket":"/tmp/b.sock","broker_uid":0,"reviews":true}]}`
	if _, err := LoadFront(write(t, badFront)); err == nil {
		t.Fatalf("expected front refusal when reviews=true without file_browser=true")
	}
}
