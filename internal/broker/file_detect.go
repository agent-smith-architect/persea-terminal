package broker

import (
	"bytes"
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	magikaMaxInputBytes   = 64 * 1024
	magikaMaxOutputBytes  = 16 * 1024
	magikaExecTimeout     = 1 * time.Second
	magikaVersionTimeout  = 1 * time.Second
	magikaCacheMaxEntries = 256
	magikaMinConfidence   = 0.50
)

// knownPlainExtensions are recognized text extensions that should stay plain
// text and never trigger external content classification.
var knownPlainExtensions = map[string]bool{
	"txt":  true,
	"text": true,
	"log":  true,
	"out":  true,
	"csv":  true,
	"tsv":  true,
	"lock": true,
	"sum":  true,
	"list": true,
}

// fastExtToLang maps lowercase file extensions to canonical Highlight.js
// language identifiers (display hint only).
var fastExtToLang = map[string]string{
	"ts":           "typescript",
	"tsx":          "typescript",
	"mts":          "typescript",
	"cts":          "typescript",
	"js":           "javascript",
	"jsx":          "javascript",
	"mjs":          "javascript",
	"cjs":          "javascript",
	"go":           "go",
	"py":           "python",
	"pyi":          "python",
	"pyw":          "python",
	"rs":           "rust",
	"c":            "c",
	"h":            "c",
	"cc":           "cpp",
	"cpp":          "cpp",
	"cxx":          "cpp",
	"hpp":          "cpp",
	"hh":           "cpp",
	"hxx":          "cpp",
	"cs":           "csharp",
	"java":         "java",
	"kt":           "kotlin",
	"kts":          "kotlin",
	"swift":        "swift",
	"m":            "objectivec",
	"mm":           "objectivec",
	"rb":           "ruby",
	"php":          "php",
	"pl":           "perl",
	"pm":           "perl",
	"lua":          "lua",
	"r":            "r",
	"jl":           "julia",
	"scala":        "scala",
	"sc":           "scala",
	"clj":          "clojure",
	"cljs":         "clojure",
	"cljc":         "clojure",
	"ex":           "elixir",
	"exs":          "elixir",
	"erl":          "erlang",
	"hrl":          "erlang",
	"hs":           "haskell",
	"lhs":          "haskell",
	"ml":           "ocaml",
	"mli":          "ocaml",
	"fs":           "fsharp",
	"fsx":          "fsharp",
	"dart":         "dart",
	"nim":          "nim",
	"cr":           "crystal",
	"v":            "verilog",
	"sv":           "verilog",
	"vhd":          "vhdl",
	"vhdl":         "vhdl",
	"sh":           "bash",
	"bash":         "bash",
	"zsh":          "bash",
	"fish":         "bash",
	"ksh":          "bash",
	"ps1":          "powershell",
	"psm1":         "powershell",
	"psd1":         "powershell",
	"bat":          "dos",
	"cmd":          "dos",
	"awk":          "awk",
	"sql":          "sql",
	"graphql":      "graphql",
	"gql":          "graphql",
	"proto":        "protobuf",
	"thrift":       "thrift",
	"json":         "json",
	"json5":        "json",
	"jsonc":        "json",
	"jsonl":        "json",
	"webmanifest":  "json",
	"yml":          "yaml",
	"yaml":         "yaml",
	"toml":         "ini",
	"ini":          "ini",
	"cfg":          "ini",
	"conf":         "ini",
	"properties":   "properties",
	"env":          "ini",
	"service":      "ini",
	"timer":        "ini",
	"socket":       "ini",
	"mount":        "ini",
	"target":       "ini",
	"xml":          "xml",
	"xhtml":        "xml",
	"xsl":          "xml",
	"xslt":         "xml",
	"plist":        "xml",
	"svg":          "xml",
	"html":         "xml",
	"htm":          "xml",
	"css":          "css",
	"scss":         "scss",
	"sass":         "scss",
	"less":         "less",
	"md":           "markdown",
	"markdown":     "markdown",
	"mkd":          "markdown",
	"tex":          "latex",
	"latex":        "latex",
	"bib":          "latex",
	"cls":          "latex",
	"sty":          "latex",
	"adoc":         "asciidoc",
	"asciidoc":     "asciidoc",
	"diff":         "diff",
	"patch":        "diff",
	"dockerfile":   "dockerfile",
	"mk":           "makefile",
	"cmake":        "cmake",
	"nix":          "nix",
	"vim":          "vim",
	"vimrc":        "vim",
	"el":           "lisp",
	"lisp":         "lisp",
	"lsp":          "lisp",
	"scm":          "scheme",
	"ss":           "scheme",
	"asm":          "x86asm",
	"s":            "x86asm",
	"ll":           "llvm",
	"wat":          "wasm",
	"glsl":         "glsl",
	"vert":         "glsl",
	"frag":         "glsl",
	"http":         "http",
	"nginx":        "nginx",
	"groovy":       "groovy",
	"gradle":       "gradle",
	"tcl":          "tcl",
	"f":            "fortran",
	"f90":          "fortran",
	"f95":          "fortran",
	"for":          "fortran",
	"pas":          "delphi",
	"d":            "d",
	"ada":          "ada",
	"adb":          "ada",
	"ads":          "ada",
	"pro":          "prolog",
	"hbs":          "handlebars",
	"handlebars":   "handlebars",
	"ejs":          "erb",
	"erb":          "erb",
	"twig":         "twig",
	"jinja":        "django",
	"jinja2":       "django",
	"j2":           "django",
	"star":         "python",
	"bzl":          "python",
	"bazel":        "python",
	"tf":           "ini",
	"tfvars":       "ini",
	"hcl":          "ini",
	"vue":          "xml",
	"svelte":       "xml",
	"astro":        "xml",
	"dns":          "dns",
	"zone":         "dns",
	"ldif":         "ldif",
}

var shebangToLang = map[string]string{
	"sh":         "bash",
	"bash":       "bash",
	"zsh":        "bash",
	"dash":       "bash",
	"ash":        "bash",
	"ksh":        "bash",
	"fish":       "bash",
	"python":     "python",
	"python3":    "python",
	"python2":    "python",
	"pypy":       "python",
	"pypy3":      "python",
	"node":       "javascript",
	"nodejs":     "javascript",
	"deno":       "typescript",
	"bun":        "typescript",
	"ts-node":    "typescript",
	"tsx":        "typescript",
	"ruby":       "ruby",
	"perl":       "perl",
	"php":        "php",
	"lua":        "lua",
	"luajit":     "lua",
	"awk":        "awk",
	"gawk":       "awk",
	"mawk":       "awk",
	"rscript":    "r",
	"julia":      "julia",
	"pwsh":       "powershell",
	"powershell": "powershell",
	"tclsh":      "tcl",
	"wish":       "tcl",
	"elixir":     "elixir",
	"escript":    "erlang",
	"runhaskell": "haskell",
	"ocaml":      "ocaml",
	"guile":      "scheme",
	"sbcl":       "lisp",
	"groovy":     "groovy",
	"swift":      "swift",
	"make":       "makefile",
}

// magikaLabelToLang strictly allowlists Magika final output labels to
// canonical Highlight.js language IDs (display hint only).
var magikaLabelToLang = map[string]string{
	"awk":        "awk",
	"batch":      "dos",
	"c":          "c",
	"cmake":      "cmake",
	"cpp":        "cpp",
	"cs":         "csharp",
	"css":        "css",
	"dart":       "dart",
	"diff":       "diff",
	"dockerfile": "dockerfile",
	"elixir":     "elixir",
	"erlang":     "erlang",
	"fortran":    "fortran",
	"go":         "go",
	"groovy":     "groovy",
	"haskell":    "haskell",
	"hcl":        "ini",
	"html":       "xml",
	"ini":        "ini",
	"java":       "java",
	"javascript": "javascript",
	"json":       "json",
	"jsonl":      "json",
	"julia":      "julia",
	"kotlin":     "kotlin",
	"latex":      "latex",
	"less":       "less",
	"lisp":       "lisp",
	"lua":        "lua",
	"makefile":   "makefile",
	"markdown":   "markdown",
	"matlab":     "matlab",
	"nix":        "nix",
	"objectivec": "objectivec",
	"ocaml":      "ocaml",
	"pascal":     "delphi",
	"perl":       "perl",
	"php":        "php",
	"powershell": "powershell",
	"prolog":     "prolog",
	"protobuf":   "protobuf",
	"python":     "python",
	"r":          "r",
	"ruby":       "ruby",
	"rust":       "rust",
	"scala":      "scala",
	"scss":       "scss",
	"shell":      "bash",
	"sql":        "sql",
	"svg":        "xml",
	"swift":      "swift",
	"tcl":        "tcl",
	"toml":       "ini",
	"typescript": "typescript",
	"verilog":    "verilog",
	"vhdl":       "vhdl",
	"xml":        "xml",
	"yaml":       "yaml",
}

func validSyntaxLanguageID(lang string) bool {
	if lang == "" || len(lang) > 32 {
		return false
	}
	for i := 0; i < len(lang); i++ {
		c := lang[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

// detectSyntaxLanguageFast inspects basename, extension, and bounded leading
// bytes (shebang / header markers) with zero external process overhead.
// Returns (lang, knownExt). When knownExt is true and lang is "", the file has
// a known plain/unsupported extension and should NOT invoke Magika.
func detectSyntaxLanguageFast(name string, sample []byte) (string, bool) {
	base := strings.ToLower(strings.TrimSpace(path.Base(name)))
	if base != "" {
		switch {
		case base == "dockerfile" || strings.HasPrefix(base, "dockerfile."):
			return "dockerfile", true
		case base == "makefile" || base == "gnumakefile" || base == "bsdmakefile" || base == "justfile":
			return "makefile", true
		case base == "cmakelists.txt":
			return "cmake", true
		case base == "vagrantfile" || base == "gemfile" || base == "rakefile" || base == "podfile" || base == "fastfile":
			return "ruby", true
		case base == "jenkinsfile":
			return "groovy", true
		case base == "cargo.toml" || base == "pyproject.toml" || base == "pipfile":
			return "ini", true
		case base == "go.mod" || base == "go.work":
			return "go", true
		case base == ".env" || strings.HasPrefix(base, ".env.") || base == ".editorconfig" || base == ".gitconfig" || base == ".npmrc":
			return "ini", true
		case base == ".bashrc" || base == ".bash_profile" || base == ".bash_logout" || base == ".profile" || base == ".zshrc" || base == ".zshenv" || base == ".zprofile" || base == ".envrc":
			return "bash", true
		case base == ".vimrc" || base == ".gvimrc":
			return "vim", true
		case base == "nginx.conf":
			return "nginx", true
		case base == "build" || base == "workspace" || base == "module.bazel":
			return "python", true
		case base == "license" || base == "copying" || base == "authors" || base == "notice" || base == "procfile":
			return "", true
		}

		if dot := strings.LastIndexByte(base, '.'); dot > 0 && dot+1 < len(base) {
			ext := base[dot+1:]
			if lang, ok := fastExtToLang[ext]; ok {
				return lang, true
			}
			if knownPlainExtensions[ext] {
				return "", true
			}
			// A recognized multi-letter extension not in our table (e.g. .dat, .bak)
			// still counts as a known extension only if we explicitly listed it;
			// unknown extensions fall through to shebang/header sniff.
		}
	}

	if lang := detectSyntaxFromHeader(sample); lang != "" {
		return lang, false
	}
	return "", false
}

func detectSyntaxFromHeader(sample []byte) string {
	if len(sample) == 0 {
		return ""
	}
	// Strip UTF-8 BOM if present.
	if len(sample) >= 3 && sample[0] == 0xef && sample[1] == 0xbb && sample[2] == 0xbf {
		sample = sample[3:]
	}
	head := sample
	if len(head) > 512 {
		head = head[:512]
	}
	firstLine := head
	if idx := bytes.IndexByte(head, '\n'); idx >= 0 {
		firstLine = head[:idx]
	}
	line := strings.TrimSpace(string(firstLine))
	if strings.HasPrefix(line, "#!") {
		if lang := parseShebangLang(line[2:]); lang != "" {
			return lang
		}
	}
	lower := strings.ToLower(strings.TrimSpace(string(head)))
	switch {
	case strings.HasPrefix(lower, "<?xml"):
		return "xml"
	case strings.HasPrefix(lower, "<!doctype html") || strings.HasPrefix(lower, "<html"):
		return "xml"
	case strings.HasPrefix(lower, "<?php"):
		return "php"
	case strings.HasPrefix(string(head), "diff --git "):
		return "diff"
	case strings.HasPrefix(string(head), "--- ") && bytes.Contains(head, []byte("\n+++ ")):
		return "diff"
	}
	return ""
}

func parseShebangLang(raw string) string {
	fields := strings.Fields(strings.TrimSpace(raw))
	if len(fields) == 0 {
		return ""
	}
	interp := strings.ToLower(path.Base(fields[0]))
	if interp == "env" {
		for _, tok := range fields[1:] {
			if strings.HasPrefix(tok, "-") || strings.Contains(tok, "=") {
				continue
			}
			interp = strings.ToLower(path.Base(tok))
			break
		}
	}
	if lang, ok := shebangToLang[interp]; ok {
		return lang
	}
	// Strip version suffix like python3.12 -> python3 -> python.
	if strings.HasPrefix(interp, "python") {
		return "python"
	}
	if strings.HasPrefix(interp, "perl") {
		return "perl"
	}
	if strings.HasPrefix(interp, "ruby") {
		return "ruby"
	}
	if strings.HasPrefix(interp, "lua") {
		return "lua"
	}
	if strings.HasPrefix(interp, "php") {
		return "php"
	}
	return ""
}

// validateTrustedBinaryPath checks that candidate and its resolved symlink
// target are regular executable files with no group- or other-writable
// permissions on the file itself or ANY ancestor directory up to "/".
// This enforces the same non-group-writable trust boundary as deploy/install.sh
// so cross-realm shared groups (such as Homebrew's group-writable bin/Cellar)
// can never be abused for privilege escalation between broker UIDs.
func isTrustedOwner(info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return false
	}
	euid := uint32(os.Geteuid())
	return st.Uid == 0 || st.Uid == euid
}

func validateTrustedBinaryPath(candidate string) (string, error) {
	if candidate == "" || !filepath.IsAbs(candidate) || filepath.Clean(candidate) != candidate {
		return "", errors.New("binary path must be clean and absolute")
	}
	info, err := os.Stat(candidate)
	if err != nil {
		return "", fmt.Errorf("stat binary: %w", err)
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		return "", errors.New("binary is not an executable regular file")
	}
	if info.Mode().Perm()&0022 != 0 {
		return "", errors.New("binary is group- or other-writable")
	}
	if !isTrustedOwner(info) {
		return "", errors.New("binary is not owned by root or current UID")
	}
	canonical, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", fmt.Errorf("resolve binary symlinks: %w", err)
	}
	canonInfo, err := os.Stat(canonical)
	if err != nil {
		return "", fmt.Errorf("stat resolved binary: %w", err)
	}
	if !canonInfo.Mode().IsRegular() || canonInfo.Mode().Perm()&0111 == 0 {
		return "", errors.New("resolved binary is not an executable regular file")
	}
	if canonInfo.Mode().Perm()&0022 != 0 {
		return "", errors.New("resolved binary is group- or other-writable")
	}
	if !isTrustedOwner(canonInfo) {
		return "", errors.New("resolved binary is not owned by root or current UID")
	}
	for _, start := range []string{filepath.Dir(candidate), filepath.Dir(canonical)} {
		cursor := start
		for {
			di, err := os.Lstat(cursor)
			if err != nil {
				return "", fmt.Errorf("stat ancestor %s: %w", cursor, err)
			}
			if !di.IsDir() || di.Mode()&os.ModeSymlink != 0 {
				return "", fmt.Errorf("unsafe binary ancestor %s", cursor)
			}
			if di.Mode().Perm()&0022 != 0 {
				return "", fmt.Errorf("ancestor directory %s is group- or other-writable", cursor)
			}
			if !isTrustedOwner(di) {
				return "", fmt.Errorf("ancestor directory %s is not owned by root or current UID", cursor)
			}
			if cursor == "/" {
				break
			}
			next := filepath.Dir(cursor)
			if next == cursor {
				break
			}
			cursor = next
		}
	}
	return canonical, nil
}

type magikaCacheEntry struct {
	key  string
	lang string
}

type magikaFlight struct {
	done chan struct{}
	lang string
}

type magikaDetector struct {
	binPath string
	version string
	sem     chan struct{}

	mu      sync.Mutex
	lru     *list.List
	entries map[string]*list.Element
	flights map[string]*magikaFlight
}

func newTestMagikaDetector(binPath string) *magikaDetector {
	v := probeMagikaVersion(binPath)
	if v == "" {
		v = "test"
	}
	return &magikaDetector{
		binPath: binPath,
		version: v,
		sem:     make(chan struct{}, 1),
		lru:     list.New(),
		entries: make(map[string]*list.Element, 32),
		flights: make(map[string]*magikaFlight),
	}
}

func newMagikaDetector(rawPath string) *magikaDetector {
	if rawPath == "" {
		return nil
	}
	canonical, err := validateTrustedBinaryPath(rawPath)
	if err != nil {
		log.Printf("component=broker event=magika_disabled path=%q reason=%q", rawPath, err.Error())
		return nil
	}
	version := probeMagikaVersion(canonical)
	if version == "" {
		log.Printf("component=broker event=magika_disabled path=%q reason=%q", rawPath, "startup version probe failed")
		return nil
	}
	return &magikaDetector{
		binPath: canonical,
		version: version,
		sem:     make(chan struct{}, 1),
		lru:     list.New(),
		entries: make(map[string]*list.Element, 32),
		flights: make(map[string]*magikaFlight),
	}
}

func probeMagikaVersion(binPath string) string {
	ctx, cancel := context.WithTimeout(context.Background(), magikaVersionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, "--version")
	cmd.Env = []string{"LANG=C.UTF-8", "LC_ALL=C.UTF-8"}
	var stdout bytes.Buffer
	cmd.Stdout = &limitedWriter{w: &stdout, max: 512}
	if err := cmd.Run(); err != nil {
		return ""
	}
	return strings.TrimSpace(stdout.String())
}

type limitedWriter struct {
	w   *bytes.Buffer
	max int
}

func (lw *limitedWriter) Write(p []byte) (int, error) {
	rem := lw.max - lw.w.Len()
	if rem <= 0 {
		return len(p), nil
	}
	if len(p) > rem {
		_, _ = lw.w.Write(p[:rem])
		return len(p), nil
	}
	_, _ = lw.w.Write(p)
	return len(p), nil
}

type magikaCLIOutput struct {
	Result struct {
		Status string `json:"status"`
		Value  struct {
			Output struct {
				Label  string `json:"label"`
				IsText bool   `json:"is_text"`
			} `json:"output"`
			Score float64 `json:"score"`
		} `json:"value"`
	} `json:"result"`
}

func parseMagikaJSON(raw []byte) string {
	var items []magikaCLIOutput
	if err := json.Unmarshal(raw, &items); err != nil || len(items) != 1 {
		return ""
	}
	res := items[0].Result
	if res.Status != "ok" || !res.Value.Output.IsText {
		return ""
	}
	if res.Value.Score > 0 && res.Value.Score < magikaMinConfidence {
		return ""
	}
	label := strings.ToLower(strings.TrimSpace(res.Value.Output.Label))
	lang := magikaLabelToLang[label]
	if !validSyntaxLanguageID(lang) {
		return ""
	}
	return lang
}

func (m *magikaDetector) detect(ctx context.Context, data []byte) string {
	if m == nil || len(data) == 0 || len(data) > magikaMaxInputBytes {
		return ""
	}
	sum := sha256.Sum256(data)
	key := m.version + ":" + hex.EncodeToString(sum[:])

	m.mu.Lock()
	if elem, ok := m.entries[key]; ok {
		m.lru.MoveToFront(elem)
		lang := elem.Value.(*magikaCacheEntry).lang
		m.mu.Unlock()
		return lang
	}
	if flight, ok := m.flights[key]; ok {
		m.mu.Unlock()
		select {
		case <-flight.done:
			return flight.lang
		case <-ctx.Done():
			return ""
		}
	}
	flight := &magikaFlight{done: make(chan struct{})}
	m.flights[key] = flight
	m.mu.Unlock()

	lang := m.execDetect(ctx, data)

	m.mu.Lock()
	flight.lang = lang
	delete(m.flights, key)
	close(flight.done)
	if elem, ok := m.entries[key]; ok {
		elem.Value.(*magikaCacheEntry).lang = lang
		m.lru.MoveToFront(elem)
	} else {
		elem := m.lru.PushFront(&magikaCacheEntry{key: key, lang: lang})
		m.entries[key] = elem
		for m.lru.Len() > magikaCacheMaxEntries {
			back := m.lru.Back()
			if back == nil {
				break
			}
			m.lru.Remove(back)
			delete(m.entries, back.Value.(*magikaCacheEntry).key)
		}
	}
	m.mu.Unlock()
	return lang
}

func (m *magikaDetector) execDetect(ctx context.Context, data []byte) string {
	select {
	case m.sem <- struct{}{}:
		defer func() { <-m.sem }()
	case <-ctx.Done():
		return ""
	}

	execCtx, cancel := context.WithTimeout(context.Background(), magikaExecTimeout)
	defer cancel()
	cmd := exec.CommandContext(execCtx, m.binPath, "--json", "-")
	cmd.Env = []string{"LANG=C.UTF-8", "LC_ALL=C.UTF-8"}
	cmd.Stdin = bytes.NewReader(data)
	var stdout bytes.Buffer
	cmd.Stdout = &limitedWriter{w: &stdout, max: magikaMaxOutputBytes}
	cmd.Stderr = io.Discard
	if err := cmd.Run(); err != nil {
		return ""
	}
	return parseMagikaJSON(stdout.Bytes())
}
