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

func TestLoadFrontComposerRetention(t *testing.T) {
	const base = `{"realms":[{"name":"r","socket":"/tmp/b.sock","broker_uid":0}],"alias_store_path":"/tmp/aliases.json"`
	const prefs = `,"preferences_store_path":"/srv/state/preferences.json"`
	for name, want := range map[string]struct {
		extra string
		days  int
	}{
		"absent":                         {prefs, 0},
		"explicitly off":                 {prefs + `,"composer_retention_days":0`, 0},
		"off without a preferences path": {`,"composer_retention_days":0`, 0},
		"shortest":                       {prefs + `,"composer_retention_days":1`, 1},
		"longest":                        {prefs + `,"composer_retention_days":90`, 90},
	} {
		c, err := LoadFront(write(t, base+want.extra+`}`))
		if err != nil || c.ComposerRetentionDays != want.days {
			t.Fatalf("%s: days=%d %v", name, c.ComposerRetentionDays, err)
		}
	}
	c, err := LoadFront(write(t, base+prefs+`}`))
	if err != nil || c.ComposerStatePath() != "/srv/state/composer-state.json" {
		t.Fatalf("derived path %q %v", c.ComposerStatePath(), err)
	}
	if (Front{}).ComposerStatePath() != "" {
		t.Fatal("a path was derived without a preferences store")
	}
	for name, extra := range map[string]string{
		"negative":             prefs + `,"composer_retention_days":-1`,
		"too long":             prefs + `,"composer_retention_days":91`,
		"fraction":             prefs + `,"composer_retention_days":1.5`,
		"text":                 prefs + `,"composer_retention_days":"30"`,
		"null":                 prefs + `,"composer_retention_days":null`,
		"null, other case":     prefs + `,"Composer_Retention_Days": null`,
		"no preferences store": `,"composer_retention_days":30`,
		// Off removes that file at start, so the collision is refused then too.
		"preferences collide":       `,"preferences_store_path":"/srv/state/composer-state.json"`,
		"snippets collide":          prefs + `,"snippet_store_path":"/srv/state/composer-state.json"`,
		"workspaces collide":        prefs + `,"workspace_store_path":"/srv/state/composer-state.json"`,
		"snippets collide, enabled": prefs + `,"composer_retention_days":30,"snippet_store_path":"/srv/state/composer-state.json"`,
		"keyboard collides":         `,"preferences_store_path":"/tmp/preferences.json","keyboard_preferences_store_path":"/tmp/composer-state.json"`,
	} {
		if _, err := LoadFront(write(t, base+extra+`}`)); err == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
	aliases := `{"realms":[{"name":"r","socket":"/tmp/b.sock","broker_uid":0}],"alias_store_path":"/srv/state/composer-state.json"` + prefs + `}`
	if _, err := LoadFront(write(t, aliases)); err == nil || !strings.Contains(err.Error(), "alias_store_path") {
		t.Fatalf("aliases collide: %v", err)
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
