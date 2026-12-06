package broker

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestDetectSyntaxLanguageFast(t *testing.T) {
	cases := []struct {
		name      string
		sample    string
		wantLang  string
		wantKnown bool
	}{
		{"unified_terminal_page.ts", "export const x = 1;", "typescript", true},
		{"Dockerfile.prod", "FROM alpine:3.20\n", "dockerfile", true},
		{"Makefile", "all:\n\techo hi\n", "makefile", true},
		{"Justfile", "build:\n\tgo build\n", "makefile", true},
		{"CMakeLists.txt", "cmake_minimum_required(VERSION 3.20)\n", "cmake", true},
		{"notes.txt", "hello world\n", "", true},
		{"app.log", "2026-12-06 INFO started\n", "", true},
		{"data.csv", "a,b\n1,2\n", "", true},
		{"deploy_script", "#!/usr/bin/env python3\nimport os\n", "python", false},
		{"run_task", "#!/bin/bash\nset -euo pipefail\n", "bash", false},
		{"unknown_xml", "<?xml version=\"1.0\"?>\n<root/>\n", "xml", false},
		{"unknown_diff", "diff --git a/x b/x\n--- a/x\n+++ b/x\n", "diff", false},
		{"plain_mystery", "def hello():\n    return 42\n", "", false},
	}
	for _, tc := range cases {
		gotLang, gotKnown := detectSyntaxLanguageFast(tc.name, []byte(tc.sample))
		if gotLang != tc.wantLang || gotKnown != tc.wantKnown {
			t.Errorf("detectSyntaxLanguageFast(%q) = (%q, %v), want (%q, %v)", tc.name, gotLang, gotKnown, tc.wantLang, tc.wantKnown)
		}
	}
}

func TestValidateTrustedBinaryPathRejectsGroupWritable(t *testing.T) {
	// t.TempDir() lives under /tmp (which is 1777 world-writable), so any binary
	// inside /tmp MUST be rejected by ancestor trust validation!
	dir := t.TempDir()
	bin := filepath.Join(dir, "fake-magika")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\necho ok\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := validateTrustedBinaryPath(bin); err == nil {
		t.Fatalf("expected binary under /tmp (world-writable ancestor) to be rejected")
	}

	// Standard system binary under root-owned 0755 ancestors should pass.
	if _, err := validateTrustedBinaryPath("/usr/bin/env"); err != nil {
		t.Fatalf("expected /usr/bin/env to pass trust validation, got: %v", err)
	}
}

func TestMagikaDetectorParsingAndCaching(t *testing.T) {
	dir := t.TempDir()
	countFile := filepath.Join(dir, "calls.txt")
	script := filepath.Join(dir, "mock-magika")
	body := `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "magika 1.1.0 test_model"
  exit 0
fi
printf 'x' >> "` + countFile + `"
cat >/dev/null
printf '[{"path":"-","result":{"status":"ok","value":{"output":{"label":"python","is_text":true},"score":0.98}}}]\n'
`
	if err := os.WriteFile(script, []byte(body), 0755); err != nil {
		t.Fatal(err)
	}

	// Verify parseMagikaJSON cases directly.
	if got := parseMagikaJSON([]byte(`[{"result":{"status":"ok","value":{"output":{"label":"python","is_text":true},"score":0.95}}}]`)); got != "python" {
		t.Fatalf("parseMagikaJSON valid python = %q", got)
	}
	if got := parseMagikaJSON([]byte(`[{"result":{"status":"ok","value":{"output":{"label":"python","is_text":true},"score":0.20}}}]`)); got != "" {
		t.Fatalf("expected low confidence rejected, got %q", got)
	}
	if got := parseMagikaJSON([]byte(`[{"result":{"status":"ok","value":{"output":{"label":"elf","is_text":false},"score":0.99}}}]`)); got != "" {
		t.Fatalf("expected binary label rejected, got %q", got)
	}
	if got := parseMagikaJSON([]byte(`not json`)); got != "" {
		t.Fatalf("expected malformed json rejected, got %q", got)
	}

	// Test real execution + cache hit (second call must not re-exec script).
	realDet := newTestMagikaDetector(script)
	sample := []byte("def greet(name):\n    return f'hi {name}'\n")
	if got := realDet.detect(context.Background(), sample); got != "python" {
		t.Fatalf("first detect = %q, want python", got)
	}
	if got := realDet.detect(context.Background(), sample); got != "python" {
		t.Fatalf("cached detect = %q, want python", got)
	}
	calls, err := os.ReadFile(countFile)
	if err != nil {
		t.Fatal(err)
	}
	if len(calls) != 1 {
		t.Fatalf("expected exactly 1 magika exec (cached 2nd call), got %d", len(calls))
	}

	// Oversized input (> 64 KiB) must never invoke magika.
	huge := make([]byte, magikaMaxInputBytes+10)
	for i := range huge {
		huge[i] = 'a'
	}
	if got := realDet.detect(context.Background(), huge); got != "" {
		t.Fatalf("expected >64KiB input skipped, got %q", got)
	}
	calls2, _ := os.ReadFile(countFile)
	if len(calls2) != 1 {
		t.Fatalf("expected oversized input to skip exec, calls=%d", len(calls2))
	}
}
