/**
 * Lightweight, zero-dependency, CSP-clean DOM syntax highlighter.
 * Emits plain DOM Text nodes and `<span class="persea-tok-*">` elements only
 * (zero inline styles, zero HTML parsing). Supports single-pass stateful
 * multi-line comments and triple-quoted strings while staying tiny and fast.
 */

export type SyntaxLanguage =
  | "go"
  | "ts"
  | "python"
  | "bash"
  | "json"
  | "yaml"
  | "toml"
  | "html"
  | "css"
  | "sql"
  | "diff"
  | "rust"
  | "c"
  | "ini"
  | "dockerfile"
  | "makefile"
  | "markdown";

export type TokenKind =
  | "plain"
  | "cmt"
  | "str"
  | "kw"
  | "type"
  | "num"
  | "prop"
  | "tag"
  | "add"
  | "del"
  | "hdr";

export type SyntaxToken = Readonly<{
  kind: TokenKind;
  text: string;
}>;

export type HighlightState = Readonly<{
  inBlockComment: boolean;
  pyTripleQuote?: "\"\"\"" | "'''";
  inBacktickString?: boolean;
}>;

export const INITIAL_HIGHLIGHT_STATE: HighlightState = Object.freeze({
  inBlockComment: false,
});

const LANG_LABELS: Readonly<Record<SyntaxLanguage, string>> = Object.freeze({
  go: "Go",
  ts: "TypeScript",
  python: "Python",
  bash: "Shell",
  json: "JSON",
  yaml: "YAML",
  toml: "TOML",
  html: "HTML/XML",
  css: "CSS",
  sql: "SQL",
  diff: "Diff",
  rust: "Rust",
  c: "C/C++",
  ini: "Config",
  dockerfile: "Dockerfile",
  makefile: "Makefile",
  markdown: "Markdown",
});

const EXT_TO_LANG: Readonly<Record<string, SyntaxLanguage>> = Object.freeze({
  go: "go",
  ts: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  js: "ts",
  jsx: "ts",
  mjs: "ts",
  cjs: "ts",
  py: "python",
  pyi: "python",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  json: "json",
  json5: "json",
  jsonc: "json",
  jsonl: "json",
  webmanifest: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  sql: "sql",
  diff: "diff",
  patch: "diff",
  rs: "rust",
  c: "c",
  h: "c",
  cc: "c",
  cpp: "c",
  cxx: "c",
  hpp: "c",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  env: "ini",
  service: "ini",
  timer: "ini",
  socket: "ini",
  target: "ini",
  md: "markdown",
  markdown: "markdown",
  mkd: "markdown",
});

const FENCE_ALIAS: Readonly<Record<string, SyntaxLanguage>> = Object.freeze({
  ...EXT_TO_LANG,
  golang: "go",
  typescript: "ts",
  javascript: "ts",
  python: "python",
  shell: "bash",
  shellsession: "bash",
  console: "bash",
  rust: "rust",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  make: "makefile",
  makefile: "makefile",
  systemd: "ini",
});

export function detectSyntaxLanguage(filenameOrHint: string): SyntaxLanguage | undefined {
  const cleaned = filenameOrHint.trim().toLowerCase();
  if (!cleaned) return undefined;
  const base = cleaned.split("/").at(-1) ?? cleaned;
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile" || base.endsWith(".mk")) return "makefile";
  if (base === ".env" || base.startsWith(".env.")) return "ini";
  if (base === ".bashrc" || base === ".zshrc" || base === ".profile") return "bash";
  if (FENCE_ALIAS[base]) return FENCE_ALIAS[base];
  const dot = base.lastIndexOf(".");
  if (dot >= 0 && dot + 1 < base.length) {
    return EXT_TO_LANG[base.slice(dot + 1)];
  }
  return undefined;
}

export function syntaxLanguageLabel(lang: SyntaxLanguage): string {
  return LANG_LABELS[lang];
}

const HLJS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ada: "Ada",
  asciidoc: "AsciiDoc",
  awk: "AWK",
  bash: "Shell",
  c: "C",
  clojure: "Clojure",
  cmake: "CMake",
  cpp: "C++",
  crystal: "Crystal",
  csharp: "C#",
  css: "CSS",
  d: "D",
  dart: "Dart",
  delphi: "Pascal",
  diff: "Diff",
  django: "Jinja",
  dns: "DNS Zone",
  dockerfile: "Dockerfile",
  dos: "Batch",
  elixir: "Elixir",
  erb: "ERB",
  erlang: "Erlang",
  fortran: "Fortran",
  fsharp: "F#",
  glsl: "GLSL",
  go: "Go",
  gradle: "Gradle",
  graphql: "GraphQL",
  groovy: "Groovy",
  handlebars: "Handlebars",
  haskell: "Haskell",
  http: "HTTP",
  ini: "Config",
  java: "Java",
  javascript: "JavaScript",
  json: "JSON",
  julia: "Julia",
  kotlin: "Kotlin",
  latex: "LaTeX",
  ldif: "LDIF",
  less: "Less",
  lisp: "Lisp",
  llvm: "LLVM IR",
  lua: "Lua",
  makefile: "Makefile",
  markdown: "Markdown",
  matlab: "MATLAB",
  nginx: "Nginx",
  nim: "Nim",
  nix: "Nix",
  objectivec: "Objective-C",
  ocaml: "OCaml",
  perl: "Perl",
  php: "PHP",
  powershell: "PowerShell",
  prolog: "Prolog",
  properties: "Properties",
  protobuf: "Protobuf",
  python: "Python",
  r: "R",
  ruby: "Ruby",
  rust: "Rust",
  scala: "Scala",
  scheme: "Scheme",
  scss: "SCSS",
  sql: "SQL",
  swift: "Swift",
  tcl: "Tcl",
  thrift: "Thrift",
  toml: "TOML",
  twig: "Twig",
  typescript: "TypeScript",
  verilog: "Verilog",
  vhdl: "VHDL",
  vim: "Vimscript",
  wasm: "WebAssembly",
  x86asm: "Assembly",
  xml: "HTML/XML",
  yaml: "YAML",
});

const HLJS_EXT_TO_LANG: Readonly<Record<string, string>> = Object.freeze({
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  go: "go",
  py: "python",
  pyi: "python",
  pyw: "python",
  rs: "rust",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cs: "csharp",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  m: "objectivec",
  mm: "objectivec",
  rb: "ruby",
  php: "php",
  pl: "perl",
  pm: "perl",
  lua: "lua",
  r: "r",
  jl: "julia",
  scala: "scala",
  sc: "scala",
  clj: "clojure",
  cljs: "clojure",
  cljc: "clojure",
  ex: "elixir",
  exs: "elixir",
  erl: "erlang",
  hrl: "erlang",
  hs: "haskell",
  lhs: "haskell",
  ml: "ocaml",
  mli: "ocaml",
  fs: "fsharp",
  fsx: "fsharp",
  dart: "dart",
  nim: "nim",
  cr: "crystal",
  v: "verilog",
  sv: "verilog",
  vhd: "vhdl",
  vhdl: "vhdl",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  ksh: "bash",
  ps1: "powershell",
  psm1: "powershell",
  psd1: "powershell",
  bat: "dos",
  cmd: "dos",
  awk: "awk",
  sql: "sql",
  graphql: "graphql",
  gql: "graphql",
  proto: "protobuf",
  thrift: "thrift",
  json: "json",
  json5: "json",
  jsonc: "json",
  jsonl: "json",
  webmanifest: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  properties: "properties",
  env: "ini",
  service: "ini",
  timer: "ini",
  socket: "ini",
  mount: "ini",
  target: "ini",
  xml: "xml",
  xhtml: "xml",
  xsl: "xml",
  xslt: "xml",
  plist: "xml",
  svg: "xml",
  html: "xml",
  htm: "xml",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "less",
  md: "markdown",
  markdown: "markdown",
  mkd: "markdown",
  tex: "latex",
  latex: "latex",
  bib: "latex",
  cls: "latex",
  sty: "latex",
  adoc: "asciidoc",
  asciidoc: "asciidoc",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  mk: "makefile",
  cmake: "cmake",
  nix: "nix",
  vim: "vim",
  vimrc: "vim",
  el: "lisp",
  lisp: "lisp",
  lsp: "lisp",
  scm: "scheme",
  ss: "scheme",
  asm: "x86asm",
  s: "x86asm",
  ll: "llvm",
  wat: "wasm",
  glsl: "glsl",
  vert: "glsl",
  frag: "glsl",
  http: "http",
  nginx: "nginx",
  groovy: "groovy",
  gradle: "gradle",
  tcl: "tcl",
  f: "fortran",
  f90: "fortran",
  f95: "fortran",
  for: "fortran",
  pas: "delphi",
  d: "d",
  ada: "ada",
  adb: "ada",
  ads: "ada",
  pro: "prolog",
  hbs: "handlebars",
  handlebars: "handlebars",
  ejs: "erb",
  erb: "erb",
  twig: "twig",
  jinja: "django",
  jinja2: "django",
  j2: "django",
  star: "python",
  bzl: "python",
  bazel: "python",
  tf: "ini",
  tfvars: "ini",
  hcl: "ini",
  vue: "xml",
  svelte: "xml",
  astro: "xml",
  dns: "dns",
  zone: "dns",
  ldif: "ldif",
});

const SHEBANG_TO_HLJS: Readonly<Record<string, string>> = Object.freeze({
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  dash: "bash",
  ash: "bash",
  ksh: "bash",
  fish: "bash",
  python: "python",
  python3: "python",
  python2: "python",
  pypy: "python",
  pypy3: "python",
  node: "javascript",
  nodejs: "javascript",
  deno: "typescript",
  bun: "typescript",
  "ts-node": "typescript",
  tsx: "typescript",
  ruby: "ruby",
  perl: "perl",
  php: "php",
  lua: "lua",
  luajit: "lua",
  awk: "awk",
  gawk: "awk",
  mawk: "awk",
  rscript: "r",
  julia: "julia",
  pwsh: "powershell",
  powershell: "powershell",
  tclsh: "tcl",
  wish: "tcl",
  elixir: "elixir",
  escript: "erlang",
  runhaskell: "haskell",
  ocaml: "ocaml",
  guile: "scheme",
  sbcl: "lisp",
  groovy: "groovy",
  swift: "swift",
  make: "makefile",
});

const VALID_LANG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function detectHighlightFromContent(contentSample?: string): string | undefined {
  if (!contentSample) return undefined;
  const trimmed = contentSample.replace(/^\uFEFF/, "").slice(0, 512);
  const firstLine = (trimmed.split(/\r?\n/, 1)[0] ?? "").trim();
  if (firstLine.startsWith("#!")) {
    const tokens = firstLine.slice(2).trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 0) {
      let interp = (tokens[0]!.split("/").at(-1) ?? "").toLowerCase();
      if (interp === "env") {
        for (const tok of tokens.slice(1)) {
          if (tok.startsWith("-") || tok.includes("=")) continue;
          interp = (tok.split("/").at(-1) ?? "").toLowerCase();
          break;
        }
      }
      if (SHEBANG_TO_HLJS[interp]) return SHEBANG_TO_HLJS[interp];
      if (interp.startsWith("python")) return "python";
      if (interp.startsWith("perl")) return "perl";
      if (interp.startsWith("ruby")) return "ruby";
      if (interp.startsWith("lua")) return "lua";
      if (interp.startsWith("php")) return "php";
    }
  }
  const lower = trimmed.trimStart().toLowerCase();
  if (lower.startsWith("<?xml") || lower.startsWith("<!doctype html") || lower.startsWith("<html")) return "xml";
  if (lower.startsWith("<?php")) return "php";
  if (trimmed.startsWith("diff --git ") || (trimmed.startsWith("--- ") && trimmed.includes("\n+++ "))) return "diff";
  return undefined;
}

/**
 * Resolves a canonical Highlight.js language identifier using (in order):
 * 1. Verified server hint (e.g. broker fast sniff or optional Magika)
 * 2. Exact special filename / comprehensive extension table
 * 3. Bounded shebang / header content sniff
 */
export function detectHighlightLanguage(
  filenameOrHint: string,
  contentSample?: string,
  serverHint?: string,
): string | undefined {
  const cleanedServer = (serverHint ?? "").trim().toLowerCase();
  if (cleanedServer && VALID_LANG_ID_RE.test(cleanedServer)) {
    return cleanedServer;
  }
  const cleaned = filenameOrHint.trim().toLowerCase();
  if (cleaned) {
    const base = cleaned.split("/").at(-1) ?? cleaned;
    if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
    if (base === "makefile" || base === "gnumakefile" || base === "bsdmakefile" || base === "justfile") return "makefile";
    if (base === "cmakelists.txt") return "cmake";
    if (base === "vagrantfile" || base === "gemfile" || base === "rakefile" || base === "podfile" || base === "fastfile") return "ruby";
    if (base === "jenkinsfile") return "groovy";
    if (base === "cargo.toml" || base === "pyproject.toml" || base === "pipfile") return "ini";
    if (base === "go.mod" || base === "go.work") return "go";
    if (base === ".env" || base.startsWith(".env.") || base === ".editorconfig" || base === ".gitconfig" || base === ".npmrc") return "ini";
    if (base === ".bashrc" || base === ".bash_profile" || base === ".bash_logout" || base === ".profile" || base === ".zshrc" || base === ".zshenv" || base === ".zprofile" || base === ".envrc") return "bash";
    if (base === ".vimrc" || base === ".gvimrc") return "vim";
    if (base === "nginx.conf") return "nginx";
    if (base === "build" || base === "workspace" || base === "module.bazel") return "python";
    const dot = base.lastIndexOf(".");
    if (dot > 0 && dot + 1 < base.length) {
      const ext = base.slice(dot + 1);
      if (HLJS_EXT_TO_LANG[ext]) return HLJS_EXT_TO_LANG[ext];
    }
  }
  return detectHighlightFromContent(contentSample);
}

export function highlightLanguageLabel(lang: string, filename?: string): string {
  const lower = lang.trim().toLowerCase();
  const base = (filename ?? "").trim().toLowerCase().split("/").at(-1) ?? "";
  if (lower === "ini" && (base.endsWith(".toml") || base === "cargo.toml" || base === "pyproject.toml")) {
    return "TOML";
  }
  if (lower === "xml" && (base.endsWith(".html") || base.endsWith(".htm") || base.endsWith(".xhtml"))) {
    return "HTML";
  }
  if (lower === "xml" && base.endsWith(".svg")) {
    return "SVG";
  }
  if (HLJS_LABELS[lower]) return HLJS_LABELS[lower]!;
  return lower ? lower.charAt(0).toUpperCase() + lower.slice(1) : "";
}

export function toFastSyntaxLanguage(hljsLang: string | undefined): SyntaxLanguage | undefined {
  switch ((hljsLang ?? "").trim().toLowerCase()) {
    case "go": return "go";
    case "ts":
    case "typescript":
    case "javascript":
    case "js": return "ts";
    case "python": return "python";
    case "bash":
    case "shell": return "bash";
    case "json": return "json";
    case "yaml": return "yaml";
    case "toml": return "toml";
    case "xml":
    case "html": return "html";
    case "css":
    case "scss":
    case "less": return "css";
    case "sql": return "sql";
    case "diff": return "diff";
    case "rust": return "rust";
    case "c":
    case "cpp":
    case "csharp":
    case "java":
    case "objectivec": return "c";
    case "ini":
    case "properties": return "ini";
    case "dockerfile": return "dockerfile";
    case "makefile": return "makefile";
    case "markdown": return "markdown";
    default: return undefined;
  }
}

/**
 * Computes lexical state at the start of every `chunkSize`-line block so
 * progressive viewport highlighting can start accurately at any chunk.
 */
export function computeChunkHighlightStates(
  lines: readonly string[],
  lang: SyntaxLanguage,
  chunkSize: number,
): readonly HighlightState[] {
  const states: HighlightState[] = [];
  const step = Math.max(1, chunkSize);
  let state = INITIAL_HIGHLIGHT_STATE;
  for (let i = 0; i < lines.length; i++) {
    if (i % step === 0) states.push(state);
    if (lines[i]!.length <= 16_384) {
      state = tokenizeLine(lines[i]!, lang, state).nextState;
    }
  }
  return states;
}

const KEYWORDS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
    "return", "select", "struct", "switch", "type", "var", "true", "false", "nil", "iota",
  ]),
  ts: new Set([
    "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger",
    "default", "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for",
    "from", "function", "if", "implements", "import", "in", "instanceof", "interface", "let",
    "new", "null", "of", "private", "protected", "public", "readonly", "return", "static",
    "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var",
    "void", "while", "yield",
  ]),
  python: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif",
    "else", "except", "False", "finally", "for", "from", "global", "if", "import", "in", "is",
    "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return", "True", "try",
    "while", "with", "yield", "match", "case",
  ]),
  bash: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "until", "case",
    "esac", "function", "select", "return", "exit", "local", "export", "readonly", "set",
    "unset", "shift", "trap", "source", "exec", "eval", "true", "false",
  ]),
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
    "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move",
    "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true",
    "type", "unsafe", "use", "where", "while",
  ]),
  c: new Set([
    "auto", "break", "case", "const", "continue", "default", "do", "else", "enum", "extern",
    "false", "for", "goto", "if", "inline", "namespace", "new", "nullptr", "NULL", "return",
    "sizeof", "static", "struct", "switch", "template", "this", "true", "typedef", "typename",
    "union", "using", "virtual", "volatile", "while", "class", "public", "private", "protected",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE",
    "TABLE", "INDEX", "VIEW", "DROP", "ALTER", "ADD", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER",
    "ON", "AS", "AND", "OR", "NOT", "NULL", "IS", "IN", "EXISTS", "BETWEEN", "LIKE", "ORDER",
    "BY", "GROUP", "HAVING", "LIMIT", "OFFSET", "UNION", "ALL", "DISTINCT", "CASE", "WHEN",
    "THEN", "ELSE", "END", "PRIMARY", "KEY", "FOREIGN", "REFERENCES", "BEGIN", "COMMIT",
    "ROLLBACK", "WITH", "TRUE", "FALSE",
  ]),
  dockerfile: new Set([
    "FROM", "RUN", "CMD", "LABEL", "EXPOSE", "ENV", "ADD", "COPY", "ENTRYPOINT", "VOLUME",
    "USER", "WORKDIR", "ARG", "ONBUILD", "STOPSIGNAL", "HEALTHCHECK", "SHELL", "AS",
  ]),
});

const BUILTIN_TYPES: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  go: new Set([
    "any", "bool", "byte", "comparable", "error", "float32", "float64", "int", "int8", "int16",
    "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr",
  ]),
  ts: new Set([
    "string", "number", "boolean", "bigint", "symbol", "unknown", "never", "any", "object",
    "Record", "Readonly", "Promise", "Array", "Map", "Set", "Partial", "Required", "Pick", "Omit",
  ]),
  python: new Set([
    "int", "float", "str", "bool", "bytes", "list", "dict", "set", "tuple", "object", "type",
    "Path", "Optional", "Union", "Any", "Sequence", "Mapping",
  ]),
  rust: new Set([
    "bool", "char", "str", "u8", "u16", "u32", "u64", "u128", "usize", "i8", "i16", "i32",
    "i64", "i128", "isize", "f32", "f64", "String", "Vec", "Option", "Result", "Box",
  ]),
  c: new Set([
    "void", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "bool",
    "size_t", "ssize_t", "int8_t", "int16_t", "int32_t", "int64_t", "uint8_t", "uint16_t",
    "uint32_t", "uint64_t", "std", "string", "vector",
  ]),
});

function pushTok(out: SyntaxToken[], kind: TokenKind, text: string): void {
  if (!text) return;
  const prev = out.at(-1);
  if (prev && prev.kind === kind) {
    out[out.length - 1] = Object.freeze({ kind, text: prev.text + text });
  } else {
    out.push(Object.freeze({ kind, text }));
  }
}

function tokenizeDiffLine(line: string): readonly SyntaxToken[] {
  if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
    return [Object.freeze({ kind: "hdr", text: line })];
  }
  if (line.startsWith("@@")) {
    return [Object.freeze({ kind: "tag", text: line })];
  }
  if (line.startsWith("+")) {
    return [Object.freeze({ kind: "add", text: line })];
  }
  if (line.startsWith("-")) {
    return [Object.freeze({ kind: "del", text: line })];
  }
  return [Object.freeze({ kind: "plain", text: line })];
}

function tokenizeIniOrYaml(line: string, lang: "yaml" | "toml" | "ini"): readonly SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const trimmed = line.trimStart();
  const indentLen = line.length - trimmed.length;
  if (indentLen > 0) pushTok(out, "plain", line.slice(0, indentLen));
  if (trimmed.startsWith("#") || (lang === "ini" && trimmed.startsWith(";"))) {
    pushTok(out, "cmt", trimmed);
    return out;
  }
  if ((lang === "ini" || lang === "toml") && /^\[[^\]]+\]/.test(trimmed)) {
    const closeIdx = trimmed.indexOf("]");
    pushTok(out, "hdr", trimmed.slice(0, closeIdx + 1));
    if (closeIdx + 1 < trimmed.length) pushTok(out, "cmt", trimmed.slice(closeIdx + 1));
    return out;
  }
  const sepRe = lang === "yaml" ? /^(- )?([^:#\n]+?)(:\s*)(.*)$/ : /^([^=#\n]+?)(\s*=\s*)(.*)$/;
  const m = sepRe.exec(trimmed);
  if (!m) {
    pushTok(out, "plain", trimmed);
    return out;
  }
  let val = "";
  if (lang === "yaml") {
    if (m[1]) pushTok(out, "kw", m[1]);
    pushTok(out, "prop", m[2]!);
    pushTok(out, "plain", m[3]!);
    val = m[4] ?? "";
  } else {
    pushTok(out, "prop", m[1]!);
    pushTok(out, "plain", m[2]!);
    val = m[3] ?? "";
  }
  tokenizeSimpleValue(val, out);
  return out;
}

function tokenizeSimpleValue(val: string, out: SyntaxToken[]): void {
  if (!val) return;
  let i = 0;
  while (i < val.length) {
    const ch = val[i]!;
    if (ch === "#" && (i === 0 || /\s/.test(val[i - 1]!))) {
      pushTok(out, "cmt", val.slice(i));
      return;
    }
    if (ch === "\"" || ch === "'") {
      const end = scanQuoted(val, i, ch);
      pushTok(out, "str", val.slice(i, end));
      i = end;
      continue;
    }
    const rest = val.slice(i);
    const numMatch = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=$|[\s,\]}])/.exec(rest);
    if (numMatch && (i === 0 || /[\s\[{,]/.test(val[i - 1]!))) {
      pushTok(out, "num", numMatch[0]);
      i += numMatch[0].length;
      continue;
    }
    const kwMatch = /^(?:true|false|null|yes|no|on|off)(?=$|[\s,\]}])/i.exec(rest);
    if (kwMatch && (i === 0 || /[\s\[{,]/.test(val[i - 1]!))) {
      pushTok(out, "kw", kwMatch[0]);
      i += kwMatch[0].length;
      continue;
    }
    pushTok(out, "plain", ch);
    i++;
  }
}

function tokenizeHtmlLine(line: string, state: HighlightState): { tokens: readonly SyntaxToken[]; nextState: HighlightState } {
  const out: SyntaxToken[] = [];
  let inComment = state.inBlockComment;
  let i = 0;
  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf("-->", i);
      if (end < 0) {
        pushTok(out, "cmt", line.slice(i));
        return { tokens: out, nextState: { inBlockComment: true } };
      }
      pushTok(out, "cmt", line.slice(i, end + 3));
      i = end + 3;
      inComment = false;
      continue;
    }
    if (line.startsWith("<!--", i)) {
      inComment = true;
      continue;
    }
    if (line[i] === "<") {
      const tagMatch = /^<\/?[A-Za-z][A-Za-z0-9:_-]*/.exec(line.slice(i));
      if (tagMatch) {
        pushTok(out, "tag", tagMatch[0]);
        i += tagMatch[0].length;
        while (i < line.length && line[i] !== ">") {
          const ch = line[i]!;
          if (ch === "\"" || ch === "'") {
            const end = scanQuoted(line, i, ch);
            pushTok(out, "str", line.slice(i, end));
            i = end;
          } else if (/[A-Za-z_:@-]/.test(ch)) {
            const attrMatch = /^[A-Za-z_:@-][A-Za-z0-9_.:@-]*/.exec(line.slice(i));
            pushTok(out, "prop", attrMatch ? attrMatch[0] : ch);
            i += attrMatch ? attrMatch[0].length : 1;
          } else {
            pushTok(out, ch === "/" ? "tag" : "plain", ch);
            i++;
          }
        }
        if (i < line.length && line[i] === ">") {
          pushTok(out, "tag", ">");
          i++;
        }
        continue;
      }
    }
    pushTok(out, "plain", line[i]!);
    i++;
  }
  return { tokens: out, nextState: { inBlockComment: inComment } };
}

function scanQuoted(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" && quote !== "`") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return text.length;
}

export function tokenizeLine(
  line: string,
  lang: SyntaxLanguage,
  state: HighlightState = INITIAL_HIGHLIGHT_STATE,
): { tokens: readonly SyntaxToken[]; nextState: HighlightState } {
  if (!line) return { tokens: [], nextState: state };
  if (lang === "diff") return { tokens: tokenizeDiffLine(line), nextState: state };
  if (lang === "yaml" || lang === "toml" || lang === "ini") {
    return { tokens: tokenizeIniOrYaml(line, lang), nextState: state };
  }
  if (lang === "html") return tokenizeHtmlLine(line, state);
  if (lang === "markdown") {
    if (/^\s*#{1,6}\s/.test(line)) return { tokens: [Object.freeze({ kind: "hdr", text: line })], nextState: state };
    if (/^\s*(`{3,}|~{3,})/.test(line)) return { tokens: [Object.freeze({ kind: "tag", text: line })], nextState: state };
    if (/^\s*>\s?/.test(line)) return { tokens: [Object.freeze({ kind: "cmt", text: line })], nextState: state };
  }

  const supportsSlashCmt = lang === "go" || lang === "ts" || lang === "rust" || lang === "c" || lang === "json";
  const supportsBlockCmt = lang === "go" || lang === "ts" || lang === "rust" || lang === "c" || lang === "css" || lang === "sql" || lang === "json";
  const supportsHashCmt = lang === "python" || lang === "bash" || lang === "dockerfile" || lang === "makefile";
  const supportsDashCmt = lang === "sql";
  const kwSet = KEYWORDS[lang];
  const typeSet = BUILTIN_TYPES[lang];

  const out: SyntaxToken[] = [];
  let inBlockComment = state.inBlockComment;
  let pyTripleQuote = state.pyTripleQuote;
  let inBacktickString = state.inBacktickString === true;
  let i = 0;

  while (i < line.length) {
    if (inBlockComment) {
      const end = line.indexOf("*/", i);
      if (end < 0) {
        pushTok(out, "cmt", line.slice(i));
        return { tokens: out, nextState: { inBlockComment: true } };
      }
      pushTok(out, "cmt", line.slice(i, end + 2));
      i = end + 2;
      inBlockComment = false;
      continue;
    }

    if (pyTripleQuote) {
      const end = line.indexOf(pyTripleQuote, i);
      if (end < 0) {
        pushTok(out, "str", line.slice(i));
        return { tokens: out, nextState: { inBlockComment: false, pyTripleQuote } };
      }
      pushTok(out, "str", line.slice(i, end + 3));
      i = end + 3;
      pyTripleQuote = undefined;
      continue;
    }

    if (inBacktickString) {
      let j = i;
      let closed = false;
      while (j < line.length) {
        if (lang === "ts" && line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === "`") {
          j++;
          closed = true;
          break;
        }
        j++;
      }
      pushTok(out, "str", line.slice(i, j));
      if (!closed) {
        return { tokens: out, nextState: { inBlockComment: false, inBacktickString: true } };
      }
      i = j;
      inBacktickString = false;
      continue;
    }

    const ch = line[i]!;
    const next = line[i + 1] ?? "";

    // Line comments
    if (supportsSlashCmt && ch === "/" && next === "/") {
      pushTok(out, "cmt", line.slice(i));
      break;
    }
    if (supportsDashCmt && ch === "-" && next === "-") {
      pushTok(out, "cmt", line.slice(i));
      break;
    }
    if (supportsHashCmt && ch === "#") {
      if (lang !== "bash" || i === 0 || /[\s;(]/.test(line[i - 1]!)) {
        pushTok(out, "cmt", line.slice(i));
        break;
      }
    }
    if (supportsBlockCmt && ch === "/" && next === "*") {
      inBlockComment = true;
      pushTok(out, "cmt", "/*");
      i += 2;
      continue;
    }

    // Python triple quotes
    if (lang === "python" && (line.startsWith("\"\"\"", i) || line.startsWith("'''", i))) {
      const delim = line.slice(i, i + 3) as "\"\"\"" | "'''";
      const end = line.indexOf(delim, i + 3);
      if (end < 0) {
        pushTok(out, "str", line.slice(i));
        return { tokens: out, nextState: { inBlockComment: false, pyTripleQuote: delim } };
      }
      pushTok(out, "str", line.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    // Multiline backtick raw/template strings (Go & TypeScript/JS)
    if (ch === "`" && (lang === "go" || lang === "ts")) {
      let j = i + 1;
      let closed = false;
      while (j < line.length) {
        if (lang === "ts" && line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === "`") {
          j++;
          closed = true;
          break;
        }
        j++;
      }
      pushTok(out, "str", line.slice(i, j));
      if (!closed) {
        return { tokens: out, nextState: { inBlockComment: false, inBacktickString: true } };
      }
      i = j;
      continue;
    }

    // Quoted strings (and JSON property keys)
    if (ch === "\"" || ch === "'" || (ch === "`" && lang === "bash")) {
      const end = scanQuoted(line, i, ch);
      const raw = line.slice(i, end);
      if (lang === "json" && ch === "\"" && /^\s*:/.test(line.slice(end))) {
        pushTok(out, "prop", raw);
      } else {
        pushTok(out, "str", raw);
      }
      i = end;
      continue;
    }

    // Decorators / CSS selectors / preprocessor
    if ((lang === "python" || lang === "ts") && ch === "@" && /[A-Za-z_]/.test(next)) {
      const m = /^@[A-Za-z_][A-Za-z0-9_.]*/.exec(line.slice(i));
      if (m) {
        pushTok(out, "tag", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (lang === "c" && ch === "#" && i === line.length - line.trimStart().length) {
      const m = /^#[A-Za-z_]+/.exec(line.slice(i));
      if (m) {
        pushTok(out, "tag", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (lang === "bash" && ch === "$") {
      const m = /^\$(?:\{[^}\n]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9?*@#$-])/.exec(line.slice(i));
      if (m) {
        pushTok(out, "prop", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]!))) {
      const m = /^(?:0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(line.slice(i));
      if (m) {
        pushTok(out, "num", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, CSS properties
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(line.slice(i));
      if (m) {
        const word = m[0];
        const lookup = lang === "sql" || lang === "dockerfile" ? word.toUpperCase() : word;
        if (lang === "css" && /^\s*:/.test(line.slice(i + word.length))) {
          pushTok(out, "prop", word);
        } else if (lang === "json" && (word === "true" || word === "false" || word === "null")) {
          pushTok(out, "kw", word);
        } else if (kwSet?.has(lookup)) {
          pushTok(out, "kw", word);
        } else if (typeSet?.has(word)) {
          pushTok(out, "type", word);
        } else if ((lang === "go" || lang === "ts" || lang === "rust") && /^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1 && /[a-z]/.test(word)) {
          pushTok(out, "type", word);
        } else {
          pushTok(out, "plain", word);
        }
        i += word.length;
        continue;
      }
    }

    pushTok(out, "plain", ch);
    i++;
  }

  return {
    tokens: out,
    nextState: Object.freeze({
      inBlockComment,
      ...(pyTripleQuote ? { pyTripleQuote } : {}),
      ...(inBacktickString ? { inBacktickString: true } : {}),
    }),
  };
}

export function renderHighlightedLine(
  parent: HTMLElement,
  line: string,
  lang: SyntaxLanguage,
  state: HighlightState = INITIAL_HIGHLIGHT_STATE,
  doc: Document = document,
): HighlightState {
  const { tokens, nextState } = tokenizeLine(line, lang, state);
  if (tokens.length === 0) {
    parent.append(doc.createTextNode(" "));
    return nextState;
  }
  for (const tok of tokens) {
    if (tok.kind === "plain") {
      parent.append(doc.createTextNode(tok.text));
    } else {
      const span = doc.createElement("span");
      span.className = `persea-tok-${tok.kind}`;
      span.textContent = tok.text;
      parent.append(span);
    }
  }
  return nextState;
}

export function renderHighlightedBlock(
  parent: HTMLElement,
  source: string,
  lang: SyntaxLanguage,
  doc: Document = document,
): void {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let state = INITIAL_HIGHLIGHT_STATE;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) parent.append(doc.createTextNode("\n"));
    state = renderHighlightedLine(parent, lines[i]!, lang, state, doc);
  }
}
