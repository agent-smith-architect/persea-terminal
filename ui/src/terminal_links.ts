import type { IBuffer, IBufferLine } from "@xterm/xterm";
import type { FrozenTerminalSnapshot } from "./frozen_terminal_snapshot";
import { classifyNotesPath, isNotesDirPath } from "./notes_links";

/** Maximum physical rows walked in either direction when joining soft wraps. */
export const MAX_LINK_WRAP_ROWS = 16;
/** Maximum hard-wrapped logical rows walked in either direction for TUI-broken links. */
export const MAX_HARD_WRAP_ROWS = 4;
/** Maximum allowed URL or path length in UTF-16 code units. */
export const MAX_LINK_CHARS = 2048;

export type LinkSegment = Readonly<{
  row: number;
  /** Inclusive 0-based terminal column. */
  startCol: number;
  /** Exclusive 0-based terminal column (`startCol < endCol`). */
  endCol: number;
}>;

export type FileLinkTarget = Readonly<{
  realm?: string;
  path: string;
  line?: number;
  endLine?: number;
  col?: number;
  /** True when the candidate carried a trailing `/` and must verify as a directory. */
  expectDir?: true;
}>;

/** Where and how the file preview was asked for. */
export type FileOpenAnchor = Readonly<{
  clientX?: number;
  activationToken?: number;
  /** Move focus into the preview: it was opened from the keyboard. */
  focus?: boolean;
}>;

export type ResolvedTerminalLink = Readonly<{
  /** Canonical normalized HTTP(S) URL or same-origin `/file` route to open. */
  url: string;
  /** Matched visible text (e.g. URL or Unix path with line anchor) or OSC 8 display label. */
  raw: string;
  /** Text copied to the device-local clipboard (canonical URL or raw Unix path). */
  copyText: string;
  kind: "url" | "file";
  source: "literal" | "osc8";
  segments: readonly LinkSegment[];
  file?: FileLinkTarget;
  /** True when matched from a relative path against `panePath` and requiring `/api/files/stat` verification. */
  relative?: true;
  /** True when expanded from `~/...`; never rebased on a pane-directory refresh. */
  home?: true;
  /** Raw relative token (including optional `:line[:col]` or `#L` anchor) for re-resolution if `panePath` refreshes. */
  relativeText?: string;
}>;

export type LinkResolveOptions = Readonly<{
  /** Active pane realm, used to route built-in file links when enabled. */
  realm?: string;
  /** Realms advertising built-in `/api/files/*` file-browser support. */
  fileBrowserRealms?: readonly string[];
  /** Realms advertising durable `/api/notes*` Markdown notes support. */
  noteRealms?: readonly string[];
  /** Absolute host root directory containing per-realm Notes directories (`<notesRoot>/<realm>`). */
  notesRoot?: string;
  /** Optional active pane working directory used to resolve relative file path candidates. */
  panePath?: string;
  /** Realm home directory used to expand own-home `~/...` candidates. */
  homeDir?: string;
  /** Optional deprecated HTTP(S) base URL of an external file previewer. */
  filePreviewUrl?: string;
}>;

export type ExtractedLinkRow = Readonly<{
  text: string;
  charStartCol: readonly number[];
  charEndCol: readonly number[];
  /** Optional per-character ANSI underline state (for TUI hard-wrapped links). */
  charUnderline?: readonly boolean[];
  /** Optional per-character explicit non-default foreground color key (`""` for default fg). */
  charFgKey?: readonly string[];
}>;

export type LinkLineSource = Readonly<{
  rowCount: number;
  cols: number;
  isWrapped(row: number): boolean;
  extractRow(row: number): ExtractedLinkRow | undefined;
}>;

const CONTROL_ONLY_RE = /[\u0000-\u001f\u007f]/u;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f]/u;
const REALM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SAME_ORIGIN_FILE_ROUTE_RE = /^\/file(?:[?#][^\s\\]*)?$/;
const HTTP_SCHEME_PREFIX_RE = /^https?:\/\//i;
const FILE_SCHEME_PREFIX_RE = /^file:\/\//i;
// Exclude whitespace, common prose/HTML wrappers, and Unicode box-drawing chars
// (U+2500..U+257F) so URLs adjacent to TUI borders never swallow border glyphs.
const LITERAL_URL_RE = /https?:\/\/[^\s<>"'`\u2500-\u257f]+/giu;
const LITERAL_FILE_URI_RE = /file:\/\/[^\s<>"'`\u2500-\u257f]+/giu;
const LITERAL_UNIX_PATH_RE = /\/(?:(?![:,;]~?\/)[^\s<>"'`\u2500-\u257f])+/gu;
const LITERAL_HOME_PATH_RE = /~\/(?:(?![:,;]~?\/)[^\s<>"'`\u2500-\u257f])+/gu;
const HASH_ANCHOR_RE = /^L([1-9]\d{0,6})(?:C([1-9]\d{0,6}))?(?:-L?([1-9]\d{0,6})(?:C([1-9]\d{0,6}))?)?$/i;
const COLON_ANCHOR_RE = /:([1-9]\d{0,6})(?::([1-9]\d{0,6}))?(?:[-\u2013](L?)([1-9]\d{0,6})(?::([1-9]\d{0,6}))?)?$/i;
const DANGLING_COLON_RANGE_RE = /:([1-9]\d{0,6})(?::([1-9]\d{0,6}))?[-\u2013]L?$/i;
const MALFORMED_COLON_ANCHOR_RE = /:\d[\d:L\u2013-]*$/i;
const PAREN_ANCHOR_RE = /\.([A-Za-z][A-Za-z0-9]{0,9})(\(([1-9]\d{0,6})(?:,([1-9]\d{0,6}))?\))$/;
const ANCHORED_PREFIX_RE = /^([^:]*[^:/]):([1-9]\d{0,6})(?::([1-9]\d{0,6})(?=[:,;)\]}|]))?(?:[-\u2013]L?([1-9]\d{0,6})(?::[1-9]\d{0,6})?)?(?=[:,;)\]}|])/;
const COMPLETE_COLON_ANCHOR_END_RE = /[^/:]:[1-9]\d{0,6}(?::[1-9]\d{0,6})?(?:[-\u2013]L?[1-9]\d{0,6}(?::[1-9]\d{0,6})?)?$/i;
const PARTIAL_COLON_ANCHOR_END_RE = /[^/:]:[1-9]\d{0,6}(?::[1-9]\d{0,6})?(?:[-\u2013]L?|:|[-\u2013]L?[1-9]\d{0,6}:)$/i;
const ANCHOR_TAIL_RE = /^L?\d{1,7}(?::\d{1,7})?(?:[-\u2013]L?\d{1,7}(?::\d{1,7})?)?$/i;
const LITERAL_RELATIVE_TOKEN_RE = /[^\s<>"'`\u2500-\u257f]+/gu;
const ALLOWED_BEFORE_ABS_PATH_RE = /[\s(<[{"'`,;=:\u2500-\u257f\u2022\u25e6\u25aa\u25b8\u25cf]/u;
const BARE_DOMAIN_SEGMENT_RE = /^(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:com|org|net|io|dev|app|ai|edu|gov|co|uk|fr|de|eu|me|tv|gg|xyz|info|biz|cloud|tech|site|online|news|shop|blog|wiki)$/i;
const RELATIVE_NUMERIC_RATIO_RE = /^[+-]?\d+(?:\/[+-]?\d+)+$/;
const RELATIVE_SEMVER_RE = /^v?\d+\.\d+(?:\.\d+)*$/i;
const RELATIVE_PROTOCOL_VERSION_RE = /^(?:https?|tls|ssl|tcp|udp|ssh|dns|grpc|rest|html|xml|json|utf|iso|rfc|posix)\/\d/i;
const RELATIVE_EXT_RE = /\.([A-Za-z][A-Za-z0-9]{0,9})$/;
const KNOWN_SINGLE_FILE_EXTS: ReadonlySet<string> = new Set([
  "md", "mdx", "txt", "rst", "adoc",
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs",
  "json", "jsonc", "json5", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "conf", "env",
  "py", "pyi", "go", "mod", "sum", "rs", "c", "h", "cc", "cpp", "hpp", "java", "kt", "swift", "rb", "php", "lua", "zig",
  "sh", "bash", "zsh", "fish", "ps1", "sql", "graphql", "proto",
  "css", "scss", "sass", "less", "html", "htm", "svg", "xml", "xsl",
  "csv", "tsv", "log", "diff", "patch", "lock", "nix", "tf", "hcl",
  "vue", "svelte", "astro", "tex", "bib", "ipynb", "j2", "jinja", "jinja2", "twig",
  "pdf", "png", "jpg", "jpeg", "gif", "webp", "avif", "mp4", "webm", "wasm",
]);
const KNOWN_EXTENSIONLESS_FILES: ReadonlySet<string> = new Set([
  "Makefile", "GNUmakefile", "Dockerfile", "Containerfile", "Justfile", "Procfile",
  "Vagrantfile", "Gemfile", "Rakefile", "Brewfile", "Podfile", "Cartfile",
  "LICENSE", "COPYING", "NOTICE", "CHANGELOG", "README", "AUTHORS", "CODEOWNERS", "TODO",
  ".gitignore", ".gitattributes", ".dockerignore", ".editorconfig",
  ".env", ".env.example", ".npmrc", ".nvmrc", ".prettierrc", ".eslintrc",
]);
export const HARD_WRAP_TOKEN_STOP_RE = /[\s<>"'`\u2500-\u257f]/u;
export const HARD_WRAP_NEXT_BULLET_RE = /^(?:[\u2022\u25e6\u25aa\u25b8\u25cf\u2023\u2043]|[*+-](?:\s|$)|-{2,}(?:\s|$)|[\u2013\u2014\u2015\u2212\u00b7\u2026|\u2192\u21d2\u00bb](?:\s|$)|>\s|[\u2500-\u257f]|\+\d+\s+[Ll]ines?(?:\s|$))/u;
export const HARD_WRAP_CLOSING_TAIL_CHARS: ReadonlySet<string> = new Set([",", ";", ">", "\"", "'", "`", "!", "\u2014", "\u2015", "\u2026"]);
export const HARD_WRAP_STRICT_JOINER_CHARS: ReadonlySet<string> = new Set(["/", "-", "_", "?", "&", "=", "#", "%", "+", "~", ":"]);
const HARD_WRAP_KNOWN_EXT_RE = /^(?:html?|php|aspx?|jsp|jsonl?|json5|xml|ya?ml|toml|pdf|png|jpe?g|gif|svg|webp|mdx?|txt|csv|tsv|m?js|cjs|mts|cts|tsx?|jsx|css|scss|pyi?|go|rs|sh|bash|zsh|sql|zip|tar|gz|tgz|log|ini|conf|cfg|env|j2|jinja2?|twig)$/i;
const SIMPLE_TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "'", "\"", "\u2013", "\u2014", "\u2015", "\u2026", "\u00b7", "\u2022", "\u00bb", "\u201d", "\u2019", "\u200b"]);
const OPENING_BRACKETS: Readonly<Record<string, string>> = Object.freeze({
  "(": ")",
  "[": "]",
  "{": "}",
});
const CLOSING_BRACKETS: Readonly<Record<string, string>> = Object.freeze({
  ")": "(",
  "]": "[",
  "}": "{",
});
const URL_SEGMENT_PUNCT_RE = /[/?&=#%._~:+-]/;
/** Stands in for text that must not link: a stop character of every URL/path token. */
const MASK_CHAR = "<";
/** Noncharacter held in place of a quoted space while a path is matched; see `restoreQuotedSpaces`. */
const QUOTED_SPACE = "\ufdd0";
const BARE_PATH_RUN_RE = /[\p{L}\p{M}\p{N}_.+@%~/-]+/uy;
const UNSPACED_RUN_RE = /[^\s<>"'`\u2500-\u257f]+/uy;
const QUOTED_TIGHT_RE = /^[^\s<>"'`\\$;|&*?!\u2026\u2500-\u257f]+$/u;
const QUOTED_SPACED_RE = /^[\p{L}\p{M}\p{N}_.+@%~/-]+(?: [\p{L}\p{M}\p{N}_.+@%~/-]+)*$/u;
const QUOTED_ARGUMENT_RE = / (?:\/|-[A-Za-z-])|\/ /;
const QUOTED_CONTINUATION_START_RE = /^[\p{L}\p{N}_.+@%~/([{-]/u;
const SHELL_EXPANSION_START_RE = /^(?:[$*[{\\]|\?\S)/;
const SHELL_OPERATOR_RE = /[|&;),]/;
const SHELL_WORD_BOUNDARY_RE = /[\s(<[{`,;=:|&!+\u2500-\u257f\u2022\u25e6\u25aa\u25b8\u25cf]/u;
const CLOSING_QUOTE_BEFORE_RE = /[\p{L}\p{N}_.\-%/~)}\]*?$\u2026]/u;
const LEADING_QUOTED_TEXT_RE = /^[\p{L}\p{M}\p{N}_.+@%~/ -]*(?:["']|$)/u;
/** `grep -C` context rows print `file.py-244-text`; the match rows beside them print `file.py:243:text`. */
const GREP_CONTEXT_RE = /^ *(?:\u23bf *)?[^\s:<>"'`\u2500-\u257f]*\.([A-Za-z][A-Za-z0-9]{0,9})-([1-9]\d{0,6})-/u;
/** That text read as the rest of a file name: `server.log-2026-` goes on with `12-24.gz`. */
const FILE_NAME_REST_RE = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.+@%~/-]*/u;
const NOTHING_AFTER_NAME_RE = /^(?::[1-9]\d{0,6}){0,2}[,;!?)\]}"'`\u2026\u2500-\u257f]*\s*$/u;
/** Code glued to the name: `foo(a)`, `x=1`, `1,2,3`. */
const CODE_AFTER_NAME_RE = /^(?:[^\s,;:!?)\]}#<\u2500-\u257f]|[,;]\S)/u;
/** Text that starts with digits of its own: a time, an address or a list number. */
const NUMBERED_TEXT_RE = /^(?:(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d|\d{1,3}(?:\.\d{1,3}){3}\s|\d+[.)]\s)/;
/** `grep` rows and path lists start with a path, and `--` stands between groups of `grep -C` rows. */
const ROW_START_RE = /^(?:--$|~?\/|[^\s<>"'`]*\.[A-Za-z][A-Za-z0-9]{0,9}[-:]\d)/;
/** A row that starts with a flag or operator is the next shell word, never the rest of a file name. */
const NEXT_SHELL_WORD_RE = /^(?:--[A-Za-z]|-[A-Za-z]{1,2}$|[&|;$])/;
/** Claude Code indents tool output by 5 columns and cuts over-long words 5 columns before the right edge. */
const TOOL_OUTPUT_INSET_COLS = 5;
/** Claude Code indents wrapped `Bash(...)` rows by 6 columns and uses the full width. */
const TOOL_CALL_INDENT_COLS = 6;
const NUMBERED_LIST_PREFIX_RE = /^\d+[.)]\s/;
const PROSE_AFTER_SLASH_STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "for", "from",
  "had", "has", "have", "if", "in", "into", "is", "it", "nor", "not", "of", "on",
  "onto", "or", "see", "so", "than", "that", "the", "then", "these", "this",
  "those", "to", "via", "was", "were", "when", "while", "with", "yet",
]);

/** Strips leading open delimiters (`(`, `[`, `{`) before classifying a wrapped link prefix. */
export function stripLeadingOpenWrappers(token: string): string {
  let idx = 0;
  while (idx < token.length && (token[idx] === "(" || token[idx] === "[" || token[idx] === "{")) {
    idx += 1;
  }
  return idx > 0 ? token.slice(idx) : token;
}

/**
 * Validates and normalizes an explicit absolute HTTP(S) URL.
 * Rejects control chars, whitespace, backslashes (which WHATWG URL rewrites
 * into `/` and can spoof authorities), non-HTTP(S) schemes, and empty/dot-only hosts.
 */
export function parseSafeHttpUrl(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\")) return undefined;
  if (!HTTP_SCHEME_PREFIX_RE.test(raw)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.hostname.length === 0 || parsed.hostname.replace(/\./g, "").length === 0) return undefined;
  return parsed.href;
}

/**
 * Validates either an absolute HTTP(S) URL or a same-origin built-in `/file`
 * preview route (`/file?...[#Lstart[-Lend]]`). Rejects all other relative paths
 * and schemes so link openers can never navigate to arbitrary endpoints.
 */
export function parseSafeLinkTarget(raw: string): string | undefined {
  const http = parseSafeHttpUrl(raw);
  if (http) return http;
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\")) return undefined;
  if (!SAME_ORIGIN_FILE_ROUTE_RE.test(raw)) return undefined;
  return raw;
}

/**
 * Builds the canonical same-origin `/file` route for a realm-scoped file link.
 */
export function buildBuiltInFileUrl(realm: string | undefined, target: FileLinkTarget): string | undefined {
  if (!realm || !REALM_NAME_RE.test(realm)) return undefined;
  const params = new URLSearchParams();
  params.set("realm", realm);
  params.set("path", target.path);
  let hash = "";
  if (target.line !== undefined) {
    hash = target.endLine !== undefined && target.endLine > target.line
      ? `#L${target.line}-L${target.endLine}`
      : `#L${target.line}`;
  }
  return `/file?${params.toString()}${hash}`;
}

function resolveFileDestination(
  target: FileLinkTarget,
  options?: LinkResolveOptions,
): Readonly<{ url: string; file: FileLinkTarget }> | undefined {
  if (options?.notesRoot) {
    const classified = classifyNotesPath(target.path, options.realm ?? "", {
      notesRoot: options.notesRoot,
      ...(options.noteRealms ? { noteRealms: options.noteRealms } : {}),
    });
    if (classified.kind === "restricted") {
      // Recognized Notes store paths (metadata, trash, traversal, cross-realm,
      // disabled realm) must never fall through to `/api/files/*` or an
      // external preview URL.
      return undefined;
    }
    if (classified.kind === "note" || classified.kind === "noteAsset") {
      if (target.expectDir) return undefined;
      const normalizedTarget: FileLinkTarget = classified.kind === "noteAsset"
        ? Object.freeze({ path: target.path, realm: classified.realm })
        : Object.freeze({
          path: target.path,
          realm: classified.realm,
          ...(target.line !== undefined ? { line: target.line } : {}),
          ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
        });
      const builtIn = buildBuiltInFileUrl(classified.realm, normalizedTarget);
      if (builtIn) {
        return Object.freeze({
          url: builtIn,
          file: normalizedTarget,
        });
      }
      return undefined;
    }
  }
  if (options?.realm && options.fileBrowserRealms?.includes(options.realm)) {
    const builtIn = buildBuiltInFileUrl(options.realm, target);
    if (builtIn) {
      // Built-in `/file` routes and preview drawer navigate by line/range only;
      // omit `col` from the bound file target so tooltips never promise column jumps.
      const { col: _omittedCol, ...lineOnlyTarget } = target;
      return Object.freeze({
        url: builtIn,
        file: Object.freeze({ ...lineOnlyTarget, realm: options.realm }),
      });
    }
  }
  if (options?.filePreviewUrl) {
    const previewUrl = buildFilePreviewUrl(options.filePreviewUrl, target);
    if (previewUrl) {
      return Object.freeze({ url: previewUrl, file: target });
    }
  }
  return undefined;
}

/** Returns true when `options` enables built-in file, Notes, or external file link resolution. */
export function hasFileLinkDestination(options?: LinkResolveOptions): boolean {
  if (!options) return false;
  if (options.realm && REALM_NAME_RE.test(options.realm) && options.fileBrowserRealms?.includes(options.realm)) {
    return true;
  }
  if (options.realm && REALM_NAME_RE.test(options.realm) && options.notesRoot && options.noteRealms?.includes(options.realm)) {
    return true;
  }
  return Boolean(options.filePreviewUrl && parseSafeHttpUrl(options.filePreviewUrl));
}

function parsePositiveLine(value: string): number | undefined {
  if (!/^[1-9]\d{0,6}$/.test(value)) return undefined;
  const num = Number(value);
  return Number.isSafeInteger(num) && num >= 1 && num <= 1_000_000 ? num : undefined;
}

type LineAnchor = Readonly<{ base: string; line?: number; endLine?: number; col?: number; malformed?: true; nonLineHash?: true }>;

function withinLineLimit(value: string | undefined): boolean {
  return value === undefined || parsePositiveLine(value) !== undefined;
}

function hasEllipsisSegment(pathValue: string): boolean {
  return pathValue.includes("\u2026") || pathValue.split("/").some((part) => /^\.{3,}$/.test(part));
}

function hasKnownFileNameLeaf(pathValue: string): boolean {
  const leaf = pathValue.slice(pathValue.lastIndexOf("/") + 1);
  if (KNOWN_EXTENSIONLESS_FILES.has(leaf)) return true;
  const ext = RELATIVE_EXT_RE.exec(leaf);
  return ext !== null && KNOWN_SINGLE_FILE_EXTS.has(ext[1]!.toLowerCase());
}

function splitLineAnchor(raw: string): LineAnchor {
  const hashIdx = raw.indexOf("#");
  if (hashIdx >= 0) {
    const base = raw.slice(0, hashIdx);
    const frag = raw.slice(hashIdx + 1);
    const m = HASH_ANCHOR_RE.exec(frag);
    if (m && [m[1], m[2], m[3], m[4]].every(withinLineLimit)) {
      const line = parsePositiveLine(m[1]!)!;
      const col = m[2] ? parsePositiveLine(m[2]) : undefined;
      const end = m[3] ? parsePositiveLine(m[3]) : undefined;
      return { base, line, ...(end !== undefined && end > line ? { endLine: end } : {}), ...(col !== undefined ? { col } : {}) };
    }
    if (/^L[\dLlCc\u2013-]*$/i.test(frag)) return { base, malformed: true };
    return { base, nonLineHash: true };
  }
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(raw)) return { base: raw };
  const m = COLON_ANCHOR_RE.exec(raw);
  if (m) {
    const base = raw.slice(0, m.index);
    if (![m[1], m[2], m[4], m[5]].every(withinLineLimit)) {
      return { base: raw, malformed: true };
    }
    const prevColon = MALFORMED_COLON_ANCHOR_RE.exec(base);
    if (prevColon) {
      const preBase = base.slice(0, prevColon.index);
      return hasKnownFileNameLeaf(preBase) ? { base: raw, malformed: true } : { base: raw };
    }
    const line = parsePositiveLine(m[1]!)!;
    const col = m[2] ? parsePositiveLine(m[2]) : undefined;
    // `line:col-N` without an explicit end column is a column span on one line.
    const columnSpan = m[2] !== undefined && m[3] === "" && m[5] === undefined;
    const end = m[4] && !columnSpan ? parsePositiveLine(m[4]) : undefined;
    return { base, line, ...(end !== undefined && end > line ? { endLine: end } : {}), ...(col !== undefined ? { col } : {}) };
  }
  const dangling = DANGLING_COLON_RANGE_RE.exec(raw);
  if (dangling && withinLineLimit(dangling[1]) && withinLineLimit(dangling[2])) {
    const base = raw.slice(0, dangling.index);
    const prevColon = MALFORMED_COLON_ANCHOR_RE.exec(base);
    if (prevColon) {
      const preBase = base.slice(0, prevColon.index);
      return hasKnownFileNameLeaf(preBase) ? { base: raw, malformed: true } : { base: raw };
    }
    const line = parsePositiveLine(dangling[1]!)!;
    const col = dangling[2] ? parsePositiveLine(dangling[2]) : undefined;
    return { base, line, ...(col !== undefined ? { col } : {}) };
  }
  const malformedColon = MALFORMED_COLON_ANCHOR_RE.exec(raw);
  if (malformedColon) {
    const preBase = raw.slice(0, malformedColon.index);
    return hasKnownFileNameLeaf(preBase) ? { base: raw, malformed: true } : { base: raw };
  }
  const paren = PAREN_ANCHOR_RE.exec(raw);
  if (paren && KNOWN_SINGLE_FILE_EXTS.has(paren[1]!.toLowerCase()) && withinLineLimit(paren[3]) && withinLineLimit(paren[4])) {
    const col = paren[4] ? parsePositiveLine(paren[4]) : undefined;
    return { base: raw.slice(0, raw.length - paren[2]!.length), line: parsePositiveLine(paren[3]!)!, ...(col !== undefined ? { col } : {}) };
  }
  return { base: raw };
}

function hasKnownFileLeaf(token: string): boolean {
  return hasKnownFileNameLeaf(splitLineAnchor(token).base);
}

/** True for `user@host:/path` and `user@host:~/path`: the path belongs to another machine. */
function isRemoteSpecBefore(text: string, pathStart: number): boolean {
  if (text[pathStart - 1] !== ":") return false;
  let i = pathStart - 2;
  while (i >= 0 && !HARD_WRAP_TOKEN_STOP_RE.test(text[i]!)) i -= 1;
  return /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.[\]:-]+$/.test(stripLeadingOpenWrappers(text.slice(i + 1, pathStart - 1)));
}

/** `file.ts:12:import x` or `file.ts:12,40`: returns the leading `file.ts:12` when the file extension is known. */
function anchoredPrefix(token: string): string | undefined {
  // The whole token wins when it already is `path` + anchor; salvage only what is left.
  const full = splitLineAnchor(trimLiteralUrlCandidate(token));
  if (full.line !== undefined && !full.base.includes(":")) return undefined;
  const m = ANCHORED_PREFIX_RE.exec(token);
  if (!m || m[0].length >= token.length) return undefined;
  const ext = RELATIVE_EXT_RE.exec(m[1]!);
  const leaf = m[1]!.slice(m[1]!.lastIndexOf("/") + 1);
  if (!(ext && KNOWN_SINGLE_FILE_EXTS.has(ext[1]!.toLowerCase())) && !KNOWN_EXTENSIONLESS_FILES.has(leaf)) return undefined;
  return m[0];
}

function validateUnixPath(pathValue: string, allowSpaces = false, minSegments = 2): string | undefined {
  if (pathValue.length < 2 || pathValue.length > MAX_LINK_CHARS) return undefined;
  if (!pathValue.startsWith("/") || pathValue.startsWith("//")) return undefined;
  if ((allowSpaces ? CONTROL_ONLY_RE : CONTROL_OR_SPACE_RE).test(pathValue) || pathValue.includes("\\")) return undefined;
  if (/[\u2500-\u257f]/u.test(pathValue)) return undefined;
  const normalized = pathValue.length > 1 ? pathValue.replace(/\/+$/u, "") : pathValue;
  const parts = normalized.split("/").slice(1);
  if (parts.length < minSegments) return undefined;
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..") return undefined;
  }
  const leaf = parts[parts.length - 1]!;
  if (!/[A-Za-z0-9]/u.test(leaf)) return undefined;
  return normalized;
}

function splitPathAndAnchor(raw: string, allowSpaces = false): FileLinkTarget | undefined {
  const { base, line, endLine, col, malformed } = splitLineAnchor(raw);
  if (malformed || hasEllipsisSegment(base)) return undefined;
  const trailingSlash = base.endsWith("/");
  if (trailingSlash && line !== undefined) return undefined;
  const validPath = validateUnixPath(base, allowSpaces);
  if (!validPath) return undefined;
  return Object.freeze({
    path: validPath,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(col !== undefined ? { col } : {}),
    ...(trailingSlash ? { expectDir: true as const } : {}),
  });
}

/** Expands an own-home `~/...` candidate against the advertised realm home directory. */
export function parseHomePathCandidate(raw: string, homeDir: string | undefined): FileLinkTarget | undefined {
  const home = normalizeAbsoluteDirPath(homeDir);
  if (!home || home === "/" || !raw.startsWith("~/") || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\") || /[\u2500-\u257f]/u.test(raw)) return undefined;
  const { base, line, endLine, col, malformed, nonLineHash } = splitLineAnchor(raw);
  if (malformed || nonLineHash || /[:?*{}$|]/.test(base) || hasEllipsisSegment(base)) return undefined;
  const trailingSlash = base.endsWith("/");
  if (trailingSlash && line !== undefined) return undefined;
  const rest = base.slice(2).replace(/\/$/u, "");
  if (rest.length === 0) return undefined;
  const validPath = validateUnixPath(`${home}/${rest}`, true);
  if (!validPath) return undefined;
  return Object.freeze({
    path: validPath,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(col !== undefined ? { col } : {}),
    ...(trailingSlash ? { expectDir: true as const } : {}),
  });
}

/** Formats a validated file target for human display in tooltips and pills. */
export function formatFileLinkLabel(target: FileLinkTarget): string {
  if (target.line === undefined) return target.path;
  if (target.endLine !== undefined && target.endLine > target.line) {
    return `${target.path}#L${target.line}-L${target.endLine}`;
  }
  if (target.col !== undefined) {
    return `${target.path}:${target.line}:${target.col}`;
  }
  return `${target.path}:${target.line}`;
}

/**
 * Validates and parses a local `file://` URI (`file:///abs/path` or
 * `file://localhost/abs/path`) with optional `#Lstart[-Lend]` or `:line[:col]`.
 * Rejects remote hosts (`file://host/...`), control bytes, invalid percent
 * encodings, and `..` traversal components.
 */
export function parseSafeFileUri(raw: string): FileLinkTarget | undefined {
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\")) return undefined;
  if (!FILE_SCHEME_PREFIX_RE.test(raw)) return undefined;
  // Reject dot-segments BEFORE `new URL()`, which normalizes `/../` away.
  const withoutScheme = raw.replace(FILE_SCHEME_PREFIX_RE, "");
  const slashIdx = withoutScheme.indexOf("/");
  if (slashIdx < 0) return undefined;
  const rawPathPart = withoutScheme.slice(slashIdx).split(/[?#]/, 1)[0] ?? "";
  let rawDecoded: string;
  try {
    rawDecoded = decodeURIComponent(rawPathPart);
  } catch {
    return undefined;
  }
  if (rawDecoded.split("/").some((seg) => seg === "." || seg === "..")) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "file:") return undefined;
  if (parsed.hostname !== "" && parsed.hostname.toLowerCase() !== "localhost") return undefined;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return undefined;
  }
  if (parsed.hash.length > 1) {
    return splitPathAndAnchor(`${decodedPath}${parsed.hash}`, true);
  }
  return splitPathAndAnchor(decodedPath, true);
}

/**
 * Normalizes a pane working directory into a clean absolute Unix directory path
 * (`/` or `/a/b`, no `..`/`.` segments, no control bytes or backslashes).
 */
export function normalizeAbsoluteDirPath(raw: string | undefined): string | undefined {
  if (!raw || raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (!raw.startsWith("/") || raw.startsWith("//")) return undefined;
  if (CONTROL_ONLY_RE.test(raw) || raw.includes("\\") || /[\u2500-\u257f]/u.test(raw)) return undefined;
  const trimmed = raw.length > 1 ? raw.replace(/\/+$/u, "") : raw;
  if (trimmed === "/") return "/";
  const parts = trimmed.split("/").slice(1);
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..") return undefined;
  }
  return trimmed;
}

/**
 * Parses a conservative, agent-agnostic relative file or directory candidate
 * (such as `docs/guide/spec.md`, `AGENTS.md`, `ui/src/app.ts:42`, `./notes.md`,
 * `../README`, or `ui/src/`) against a validated `baseDir`.
 * Rejects URLs, absolute paths, prose slash pairs (`and/or`, `ui/ux`),
 * protocol versions (`HTTP/1.1`), numeric dates/ratios (`2026/12/06`, `17/17`),
 * semvers (`v0.1.57`), domain names (`example.io`), and `..` root escapes.
 */
export function parseRelativePathCandidate(raw: string, baseDir: string): FileLinkTarget | undefined {
  const cleanBase = normalizeAbsoluteDirPath(baseDir);
  if (!cleanBase) return undefined;
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\") || /[\u2500-\u257f]/u.test(raw)) return undefined;
  if (HTTP_SCHEME_PREFIX_RE.test(raw) || FILE_SCHEME_PREFIX_RE.test(raw)) return undefined;
  if (raw.startsWith("/") || raw.startsWith("~") || raw.startsWith("-") || raw.includes("://") || raw.includes("@") || raw.includes("=")) {
    return undefined;
  }

  const { base, line, endLine, col, malformed, nonLineHash } = splitLineAnchor(raw);
  if (malformed || nonLineHash || hasEllipsisSegment(base)) return undefined;

  if (base.length === 0 || base.includes(":") || base.includes("?") || base.includes("#")) return undefined;

  const explicitRelative = base.startsWith("./") || base.startsWith("../");
  const trailingSlash = base.endsWith("/");
  if (trailingSlash && line !== undefined) return undefined;
  const stripped = trailingSlash ? base.replace(/\/+$/u, "") : base;
  if (stripped.length === 0) return undefined;
  if (stripped.includes("//")) return undefined;
  if (RELATIVE_NUMERIC_RATIO_RE.test(stripped) || RELATIVE_SEMVER_RE.test(stripped) || RELATIVE_PROTOCOL_VERSION_RE.test(stripped)) {
    return undefined;
  }

  const rawParts = stripped.split("/");
  if (rawParts.some((part) => part.length === 0)) return undefined;
  const leaf = rawParts[rawParts.length - 1]!;

  if (rawParts.length === 1) {
    if (trailingSlash) {
      if (leaf === "." || leaf === ".." || BARE_DOMAIN_SEGMENT_RE.test(leaf)) return undefined;
      if (!/^[A-Za-z0-9._-]+$/.test(leaf) || !/[A-Za-z0-9]/.test(leaf)) return undefined;
    } else if (!KNOWN_EXTENSIONLESS_FILES.has(leaf)) {
      if (leaf.startsWith(".")) return undefined;
      const extMatch = RELATIVE_EXT_RE.exec(leaf);
      if (!extMatch || !KNOWN_SINGLE_FILE_EXTS.has(extMatch[1]!.toLowerCase())) return undefined;
    }
  } else {
    // Reject bare dot-only chains like `./` or `../..` without a real target segment.
    if (!rawParts.some((part) => part !== "." && part !== ".." && /[A-Za-z0-9]/u.test(part))) return undefined;
    // Reject bare scheme-less web domains like `example.com/docs/app.ts`.
    if (!explicitRelative && BARE_DOMAIN_SEGMENT_RE.test(rawParts[0]!)) return undefined;
    if (!explicitRelative && !trailingSlash && line === undefined) {
      // Avoid matching plain prose slash chains (e.g. `and/or`, `ui/ux`, `yes/no/maybe`)
      // unless the leaf has an explicit file extension, is a known project filename,
      // or a segment starts with a dot (e.g. `.github/workflows`, `dir/sub/..`).
      const hasDotSegment = rawParts.some((part) => part.startsWith("."));
      const hasExt = RELATIVE_EXT_RE.test(leaf);
      if (!hasDotSegment && !hasExt && !KNOWN_EXTENSIONLESS_FILES.has(leaf)) {
        return undefined;
      }
    }
  }

  const stack = cleanBase === "/" ? [] : cleanBase.split("/").slice(1);
  for (const part of rawParts) {
    if (part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return undefined;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  if (stack.length === 0) return undefined;

  const resolved = `/${stack.join("/")}`;
  const validPath = validateUnixPath(resolved, true, 1);
  if (!validPath) return undefined;

  return Object.freeze({
    path: validPath,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(col !== undefined ? { col } : {}),
    ...(trailingSlash ? { expectDir: true as const } : {}),
  });
}

/**
 * Parses a literal absolute Unix file path candidate (e.g. `/dir/file.ts:42:5`
 * or `/dir/file.md#L10-L20`), requiring at least two clean path segments.
 */
export function parseSafeUnixPathCandidate(raw: string): FileLinkTarget | undefined {
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (HTTP_SCHEME_PREFIX_RE.test(raw) || FILE_SCHEME_PREFIX_RE.test(raw)) return undefined;
  return splitPathAndAnchor(raw);
}

/**
 * Constructs a safe external previewer URL from an operator-configured base URL
 * and a validated Unix file target.
 */
export function buildFilePreviewUrl(previewBaseUrl: string | undefined, target: FileLinkTarget): string | undefined {
  if (!previewBaseUrl) return undefined;
  const safeBase = parseSafeHttpUrl(previewBaseUrl);
  if (!safeBase) return undefined;
  const url = new URL(safeBase);
  url.searchParams.set("path", target.path);
  if (target.line !== undefined) url.searchParams.set("line", String(target.line));
  if (target.endLine !== undefined && target.line !== undefined && target.endLine > target.line) {
    url.searchParams.set("end_line", String(target.endLine));
  }
  if (target.col !== undefined) url.searchParams.set("col", String(target.col));
  return url.href;
}

/**
 * Resolves an explicit OSC 8 hyperlink URI: accepts HTTP(S) URLs always, and
 * local `file://` URIs when `filePreviewUrl` is configured. Rejects all other
 * schemes (`javascript:`, `data:`, `blob:`, remote `file://host/...`, etc.).
 */
export function resolveOscLinkUri(
  uri: string,
  options?: LinkResolveOptions,
): Readonly<{ url: string; raw: string; copyText: string; kind: "url" | "file"; file?: FileLinkTarget }> | undefined {
  const safeHttp = parseSafeHttpUrl(uri);
  if (safeHttp) {
    return Object.freeze({ url: safeHttp, raw: safeHttp, copyText: safeHttp, kind: "url" as const });
  }
  if (hasFileLinkDestination(options)) {
    const file = parseSafeFileUri(uri);
    if (file) {
      const dest = resolveFileDestination(file, options);
      if (dest) {
        return Object.freeze({
          url: dest.url,
          raw: formatFileLinkLabel(dest.file),
          copyText: dest.file.path,
          kind: "file" as const,
          file: dest.file,
        });
      }
    }
  }
  return undefined;
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) count += 1;
  }
  return count;
}

/**
 * Trims trailing prose punctuation from a literal URL or file path match while
 * preserving balanced parentheses/brackets (e.g. Wikipedia URLs and IPv6 literals).
 */
export function trimLiteralUrlCandidate(candidate: string): string {
  let value = candidate;
  while (value.length > 0) {
    const last = value[value.length - 1]!;
    if (SIMPLE_TRAILING_PUNCT.has(last)) {
      // Preserve terminal dot-segments (`/.` and `/..`) so paths like `dir/sub/..`
      // do not lose their parent-traversal dots before resolution.
      if (last === "." && /(?:^|\/)\.\.?$/.test(value)) break;
      // Preserve a closing quote that matches a leading quote so outer wrapper
      // unwrapping removes both delimiters together.
      if ((last === "'" || last === "\"") && value.length >= 2 && value[0] === last) break;
      value = value.slice(0, -1);
      continue;
    }
    const opener = CLOSING_BRACKETS[last];
    if (opener !== undefined && countChar(value, last) > countChar(value, opener)) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

const SYMMETRIC_TOKEN_WRAPPERS: ReadonlyArray<readonly [string, string]> = [
  ["<", ">"],
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["\"", "\""],
  ["'", "'"],
  ["`", "`"],
];

function normalizeCandidateToken(rawToken: string, trimInner = false): Readonly<{ text: string; leadOffset: number }> {
  let value = rawToken;
  let leadOffset = 0;
  let changed = true;
  while (changed && value.length > 0) {
    changed = false;
    for (const [open, close] of SYMMETRIC_TOKEN_WRAPPERS) {
      if (value.length >= 2 && value.startsWith(open) && value.endsWith(close)) {
        const inner = value.slice(1, -1);
        if (trimInner) {
          value = inner.trim();
        } else {
          value = inner;
          leadOffset += 1;
        }
        changed = true;
        break;
      }
    }
    if (changed) continue;
    const trimmed = trimLiteralUrlCandidate(value);
    if (trimmed !== value) {
      value = trimmed;
      changed = true;
    }
  }
  const strippedLead = stripLeadingOpenWrappers(value);
  if (strippedLead !== value) {
    leadOffset += value.length - strippedLead.length;
    value = trimLiteralUrlCandidate(strippedLead);
  }
  return Object.freeze({ text: value, leadOffset });
}

const isQuoteChar = (ch: string | undefined): ch is "'" | "\"" => ch === "'" || ch === "\"";

function matchRunAt(re: RegExp, text: string, index: number): string {
  re.lastIndex = index;
  return re.exec(text)?.[0] ?? "";
}

function restoreQuotedSpaces(target: FileLinkTarget): FileLinkTarget {
  return target.path.includes(QUOTED_SPACE)
    ? Object.freeze({ ...target, path: target.path.replaceAll(QUOTED_SPACE, " ") })
    : target;
}

type ShellWord = Readonly<{
  end: number;
  value: string;
  /** Number of quoted/unquoted pieces concatenated into the word. */
  pieces: number;
  /** Offsets of the quote characters the shell removes. */
  quotes: readonly number[];
  /** Offsets of spaces protected by quotes. */
  spaces: readonly number[];
  /** False when the word goes on with an expansion, so its literal path is unknown. */
  literal: boolean;
  /** Offset of a quote after the word that is still open where the row ends. */
  openAt?: number;
}>;

const isBarePathText = (content: string): boolean => matchRunAt(BARE_PATH_RUN_RE, content, 0) === content;

/** Accepts the inside of a quoted path piece: no metacharacters, and no spaces that suggest a command. */
function isQuotedPathText(content: string, rooted: boolean): boolean {
  if (!rooted) return isBarePathText(content);
  return QUOTED_TIGHT_RE.test(content) || (QUOTED_SPACED_RE.test(content) && !QUOTED_ARGUMENT_RE.test(content));
}

/**
 * Reads one POSIX shell word (`'/a/b'/c.py`, `/a/'b c'/d`, `'/a'"/b"`) from
 * `start`, or from inside a quote opened on an earlier row when `carry` is set.
 * Stops before anything that is not plainly path text, and before `closers`:
 * quotes already known to close an earlier one.
 */
function readShellWord(text: string, start: number, rowEnd: number, carry: string, closers: ReadonlySet<number>): ShellWord {
  const quotes: number[] = [];
  const spaces: number[] = [];
  const rooted = carry !== "" || text[start] === "/" || (isQuoteChar(text[start]) && text[start + 1] === "/") || text.startsWith("~/", start);
  let pos = start;
  let value = "";
  let pieces = 0;
  const finish = (literal: boolean, openAt?: number): ShellWord =>
    ({ end: pos, value, pieces, quotes, spaces, literal, ...(openAt !== undefined ? { openAt } : {}) });

  for (;;) {
    const carried = pieces === 0 && carry !== "";
    if (!carried && !isQuoteChar(text[pos])) {
      const run = matchRunAt(BARE_PATH_RUN_RE, text, pos);
      if (run === "") return finish(!(pieces > 0 && SHELL_EXPANSION_START_RE.test(text.slice(pos, pos + 2))));
      // `'/a/b's` is a quoted path plus prose; only `/` extends a lone quoted path.
      if (pieces === 1 && quotes.length > 0 && carry === "" && run[0] !== "/") return finish(true);
      value += run;
      pos += run.length;
      pieces += 1;
      continue;
    }
    if (closers.has(pos)) return finish(true);
    const from = carried ? pos : pos + 1;
    const close = text.indexOf(carried ? carry : text[pos]!, from);
    const content = text.slice(from, close < 0 ? Math.max(from, rowEnd) : close);
    const spaced = content.includes(" ");
    const joins = pieces === 0
      || (QUOTED_CONTINUATION_START_RE.test(content)
        && (value.endsWith("/") || (rooted && !spaced && (content[0] === "/" || isBarePathText(content)))));
    const emptyAtSeam = content === "" && (carried || close < 0);
    if (!emptyAtSeam && !(joins && isQuotedPathText(content, rooted))) {
      return finish(!(value.endsWith("/") && SHELL_EXPANSION_START_RE.test(content)));
    }
    if (close < 0 && !carried) return finish(true, pos);
    if (!carried) quotes.push(pos);
    if (close >= 0) quotes.push(close);
    for (let i = from; spaced && i < from + content.length; i += 1) {
      if (text[i] === " ") spaces.push(i);
    }
    value += content;
    pos = close < 0 ? rowEnd : close + 1;
    pieces += 1;
    if (close < 0) return finish(true);
  }
}

/** Tells `'/srv/my docs/plan.md'` from a quoted command (`'/usr/bin/env python x.py'`) or sentence. */
function isSpacedPathLiteral(value: string): boolean {
  const head = value.slice(0, value.indexOf(" "));
  return value.startsWith("/")
    && hasKnownFileNameLeaf(value)
    && !hasKnownFileNameLeaf(head)
    && !/\/s?bin\//.test(head)
    && !value.split(" ").some((word) => PROSE_AFTER_SLASH_STOPWORDS.has(word.toLowerCase()));
}

type ShellQuoteView = Readonly<{
  /** Replacement for each UTF-16 unit; `""` removes a quote, and a wrapped-away space is appended to its unit. */
  chars: string[];
  /** Offsets of removed quotes that open a word (their column belongs to the next character). */
  openers: Set<number>;
  /** Trailing word with a quote still open at the end of the row; not applied to `chars`. */
  open?: Readonly<{ start: number; word: ShellWord; at: number }>;
}>;

/**
 * Rewrites terminal text the way a shell reads its quoted path words, so the
 * URL/path matchers see `/a/b/c.py` for `'/a/b'/c.py`. Text after a closing
 * quote is never the start of an absolute path: when the word cannot be read as
 * one literal path (`"$DIR"/a/b`, `'/a'/*.py`, `'~'/x`) it is masked instead.
 * Runs in linear time; returns `undefined` when the text needs no rewriting.
 */
function viewShellQuotes(text: string, carry = "", continuesNextRow = false): ShellQuoteView | undefined {
  if (carry === "" && !/["'\ufdd0]/.test(text)) return undefined;

  const chars = text.split("");
  const openers = new Set<number>();
  const closers = new Set<number>();
  let open: ShellQuoteView["open"];
  let rowEnd = text.length;
  while (rowEnd > 0 && text[rowEnd - 1] === " ") rowEnd -= 1;
  const mask = (from: number, to: number): void => {
    for (let i = from; i < to; i += 1) chars[i] = MASK_CHAR;
  };
  for (let i = text.indexOf(QUOTED_SPACE); i >= 0; i = text.indexOf(QUOTED_SPACE, i + 1)) chars[i] = MASK_CHAR;

  let rowStart = 0;
  while (rowStart < rowEnd && text[rowStart] === " ") rowStart += 1;

  /** Applies one word read from `start`; returns the offset to resume from, or -1 when nothing was rewritten. */
  const applyWord = (start: number, word: ShellWord): number => {
    if (word.openAt !== undefined) open ??= { start, word, at: word.openAt };
    const splitAtRowEnd = continuesNextRow && word.end === rowEnd && word.quotes.length > 0 && word.value.startsWith("/");
    if (word.pieces > 1 || splitAtRowEnd || (carry !== "" && start === rowStart)) {
      if (!word.literal || (isQuoteChar(text[start]) && word.value.startsWith("~"))) {
        const end = word.end + matchRunAt(UNSPACED_RUN_RE, text, word.end).length;
        mask(start, end);
        return end;
      }
      const before = text[start - 1];
      for (const i of word.quotes) {
        // Keep an opening quote whose neighbour would otherwise hide the path start.
        if (i === start && before !== undefined && !ALLOWED_BEFORE_ABS_PATH_RE.test(before)) continue;
        chars[i] = "";
        if (i === start) openers.add(i);
      }
      for (const i of word.spaces) chars[i] = QUOTED_SPACE;
      if (SHELL_OPERATOR_RE.test(text[word.end] ?? "") && word.end + 1 < rowEnd) chars[word.end] = MASK_CHAR;
      return word.end;
    }
    if (word.spaces.length > 0 && isSpacedPathLiteral(word.value)) {
      for (const i of word.spaces) chars[i] = QUOTED_SPACE;
      return word.end;
    }
    return -1;
  };

  let index = rowStart;
  if (carry !== "") index = applyWord(index, readShellWord(text, index, rowEnd, carry, closers));
  while (index < rowEnd) {
    const ch = text[index]!;
    const before = text[index - 1];
    const atBoundary = before === undefined || SHELL_WORD_BOUNDARY_RE.test(before);
    if (isQuoteChar(ch)) {
      if (atBoundary || isQuoteChar(before) || /(?:^|\s)-[A-Za-z]$/.test(text.slice(Math.max(0, index - 3), index))) {
        const first = text[index + 1] ?? "";
        const next = first === "-" ? -1 : applyWord(index, readShellWord(text, index, rowEnd, "", closers));
        if (next >= 0) {
          index = next;
          continue;
        }
        const close = text.indexOf(ch, index + 1);
        if (close > index + 1 && text[close - 1] !== " ") closers.add(close);
      }
      if (text[index + 1] === "/") {
        const run = matchRunAt(UNSPACED_RUN_RE, text, index + 1);
        const opensHere = text[index + 1 + run.length] === ch
          || /(?:^|[^\p{L}\p{N}_])[fFrRbBuU]{1,2}$/u.test(text.slice(Math.max(0, index - 3), index));
        if (closers.has(index) || (before !== undefined && CLOSING_QUOTE_BEFORE_RE.test(before) && !opensHere)) {
          mask(index + 1, index + 1 + run.length);
          index += 1 + run.length;
          continue;
        }
      }
      index += 1;
      continue;
    }
    const run = matchRunAt(BARE_PATH_RUN_RE, text, index);
    if (run === "") {
      index += 1;
      continue;
    }
    const startsPath = run[0] !== "-" && !run.startsWith("//") && (run[0] !== "~" || run[1] === "/");
    if (atBoundary && startsPath && isQuoteChar(text[index + run.length])) {
      const next = applyWord(index, readShellWord(text, index, rowEnd, "", closers));
      if (next >= 0) {
        index = next;
        continue;
      }
    }
    index += run.length;
  }
  return { chars, openers, ...(open ? { open } : {}) };
}

/** Reads the quoted path words of a selection; `undefined` when a word has no single literal path. */
function unquoteSelectedPath(selection: string): string | undefined {
  const view = viewShellQuotes(selection);
  if (!view) return selection;
  const text = view.chars.join("").replace(/<[|&;),.]*$/, "");
  return text.includes(MASK_CHAR) && !selection.includes(MASK_CHAR) ? undefined : text;
}

/** Returns the canonical foreground style identity (`r:<rgb>`, `p:<index>`, or `""`) for a terminal cell. */
export function cellFgStyleKey(cell: ReturnType<IBufferLine["getCell"]>): string {
  if (!cell) return "";
  if (typeof cell.isFgRGB === "function" && cell.isFgRGB()) {
    return `r:${typeof cell.getFgColor === "function" ? cell.getFgColor() : 0}`;
  }
  if (typeof cell.isFgPalette === "function" && cell.isFgPalette()) {
    return `p:${typeof cell.getFgColor === "function" ? cell.getFgColor() : 0}`;
  }
  return "";
}

/**
 * Extracts one physical xterm buffer row into visible text plus per-UTF-16-offset
 * terminal column bounds.
 */
export function extractBufferLineForLinks(
  line: IBufferLine | undefined,
  cols: number,
  nextLineWrapped: boolean,
): ExtractedLinkRow {
  if (!line || cols <= 0) {
    return Object.freeze({ text: "", charStartCol: [], charEndCol: [], charUnderline: [], charFgKey: [] });
  }

  let effectiveCols = cols;
  if (nextLineWrapped) {
    while (effectiveCols > 0) {
      const tail = line.getCell(effectiveCols - 1);
      if (tail && tail.getWidth() === 1 && tail.getChars() === "" && tail.isInvisible() === 0) {
        effectiveCols -= 1;
        continue;
      }
      break;
    }
  }

  let text = "";
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];
  const charUnderline: boolean[] = [];
  const charFgKey: string[] = [];
  let lastStartCol = 0;
  let lastEndCol = 0;
  let lastUnderline = false;
  let lastFgKey = "";
  let hasLead = false;

  for (let col = 0; col < effectiveCols; col += 1) {
    const cell = line.getCell(col);
    if (!cell) {
      text += " ";
      charStartCol.push(col);
      charEndCol.push(col + 1);
      charUnderline.push(false);
      charFgKey.push("");
      lastStartCol = col;
      lastEndCol = col + 1;
      lastUnderline = false;
      lastFgKey = "";
      hasLead = true;
      continue;
    }
    const width = cell.getWidth();
    if (width === 0) {
      const combining = cell.getChars();
      if (combining && hasLead) {
        const piece = cell.isInvisible() !== 0 ? " ".repeat(combining.length) : combining;
        text += piece;
        for (let i = 0; i < piece.length; i += 1) {
          charStartCol.push(lastStartCol);
          charEndCol.push(lastEndCol);
          charUnderline.push(lastUnderline);
          charFgKey.push(lastFgKey);
        }
      }
      continue;
    }
    const endCol = Math.min(cols, col + Math.max(1, width));
    const rawChars = cell.getChars();
    const invisible = cell.isInvisible() !== 0;
    const isWhitespaceBoundary = invisible || rawChars === "" || rawChars === " " || rawChars === "\u00a0" || rawChars === "\t";
    const piece = isWhitespaceBoundary ? " " : rawChars;
    const underline = !invisible && typeof cell.isUnderline === "function" && cell.isUnderline() !== 0;
    const fgKey = invisible ? "" : cellFgStyleKey(cell);
    text += piece;
    for (let i = 0; i < piece.length; i += 1) {
      charStartCol.push(col);
      charEndCol.push(endCol);
      charUnderline.push(underline);
      charFgKey.push(fgKey);
    }
    lastStartCol = col;
    lastEndCol = endCol;
    lastUnderline = underline;
    lastFgKey = fgKey;
    hasLead = true;
  }

  return Object.freeze({ text, charStartCol, charEndCol, charUnderline, charFgKey });
}

/** Creates a `LinkLineSource` backed directly by an xterm `IBuffer`. */
export function bufferLineSource(buffer: IBuffer, cols: number): LinkLineSource {
  const rowCount = buffer.length;
  return Object.freeze({
    rowCount,
    cols,
    isWrapped(row: number): boolean {
      if (row <= 0 || row >= rowCount) return false;
      return buffer.getLine(row)?.isWrapped === true;
    },
    extractRow(row: number): ExtractedLinkRow | undefined {
      if (row < 0 || row >= rowCount) return undefined;
      const nextWrapped = row + 1 < rowCount && buffer.getLine(row + 1)?.isWrapped === true;
      return extractBufferLineForLinks(buffer.getLine(row), cols, nextWrapped);
    },
  });
}

/** Creates a `LinkLineSource` backed by a `FrozenTerminalSnapshot`. */
export function frozenLineSource(snapshot: FrozenTerminalSnapshot): LinkLineSource {
  const rowCount = snapshot.lines.length;
  const cols = snapshot.columns;
  return Object.freeze({
    rowCount,
    cols,
    isWrapped(row: number): boolean {
      if (row <= 0 || row >= rowCount) return false;
      return snapshot.lines[row]?.isWrapped === true;
    },
    extractRow(row: number): ExtractedLinkRow | undefined {
      const line = snapshot.lines[row];
      if (!line) return undefined;
      const sourceText = line.copyText ?? line.text;
      const nextWrapped = row + 1 < rowCount && snapshot.lines[row + 1]?.isWrapped === true;
      const marginTrim = nextWrapped ? Math.max(0, Math.min(cols, line.wrappedMarginCols ?? 0)) : 0;
      const effectiveCols = cols - marginTrim;

      const charStartCol = new Array<number>(sourceText.length).fill(0);
      const charEndCol = new Array<number>(sourceText.length).fill(1);
      let effectiveLen = sourceText.length;

      if (line.columnRanges && line.columnRanges.length > 0) {
        const covered = new Uint8Array(sourceText.length);
        for (let col = 0; col < Math.min(effectiveCols, line.columnRanges.length); col += 1) {
          const range = line.columnRanges[col];
          if (!range || range.end <= range.start) continue;
          const start = Math.max(0, Math.min(sourceText.length, range.start));
          const end = Math.max(start, Math.min(sourceText.length, range.end));
          for (let offset = start; offset < end; offset += 1) {
            if (covered[offset] === 0) {
              charStartCol[offset] = col;
              charEndCol[offset] = col + 1;
              covered[offset] = 1;
            } else {
              charEndCol[offset] = Math.max(charEndCol[offset]!, col + 1);
            }
          }
        }
        if (marginTrim > 0 && effectiveCols < line.columnRanges.length) {
          const trimStart = line.columnRanges[effectiveCols]?.start;
          if (trimStart !== undefined && trimStart >= 0 && trimStart <= sourceText.length) {
            effectiveLen = trimStart;
          }
        }
      } else {
        effectiveLen = Math.max(0, sourceText.length - marginTrim);
        for (let offset = 0; offset < effectiveLen; offset += 1) {
          const col = Math.min(Math.max(0, cols - 1), offset);
          charStartCol[offset] = col;
          charEndCol[offset] = Math.min(cols, col + 1);
        }
      }

      const text = sourceText.slice(0, effectiveLen).replace(/\u00a0/g, " ");
      const charUnderline = new Array<boolean>(effectiveLen).fill(false);
      const charFgKey = new Array<string>(effectiveLen).fill("");
      if (line.segments && line.segments.length > 0) {
        let offset = 0;
        for (const seg of line.segments) {
          if (offset >= effectiveLen) break;
          const end = Math.min(effectiveLen, offset + seg.text.length);
          const underlined = seg.style.underline === true && seg.style.invisible !== true;
          const fg = seg.style.invisible === true ? "" : (seg.style.fgKey ?? seg.style.foreground ?? "");
          for (let i = offset; i < end; i += 1) {
            charUnderline[i] = underlined;
            charFgKey[i] = fg;
          }
          offset = end;
        }
      }
      return Object.freeze({
        text,
        charStartCol: charStartCol.slice(0, effectiveLen),
        charEndCol: charEndCol.slice(0, effectiveLen),
        charUnderline,
        charFgKey,
      });
    },
  });
}

function buildSegments(
  startOffset: number,
  endOffset: number,
  charRow: readonly number[],
  charStartCol: readonly number[],
  charEndCol: readonly number[],
): readonly LinkSegment[] {
  const segments: LinkSegment[] = [];
  for (let i = startOffset; i < endOffset; i += 1) {
    const row = charRow[i]!;
    const startCol = charStartCol[i]!;
    const endCol = charEndCol[i]!;
    if (endCol <= startCol) continue;
    const prev = segments.at(-1);
    if (prev && prev.row === row && startCol <= prev.endCol) {
      segments[segments.length - 1] = Object.freeze({
        row,
        startCol: Math.min(prev.startCol, startCol),
        endCol: Math.max(prev.endCol, endCol),
      });
    } else {
      segments.push(Object.freeze({ row, startCol, endCol }));
    }
  }
  return Object.freeze(segments);
}

type LogicalSoftLine = Readonly<{
  firstRow: number;
  lastRow: number;
  truncatedBefore: boolean;
  truncatedAfter: boolean;
  text: string;
  charRow: readonly number[];
  charStartCol: readonly number[];
  charEndCol: readonly number[];
  charUnderline: readonly boolean[];
  charFgKey: readonly string[];
  /** Quote left open at the end of the line by a path word that closes it on a later row. */
  openQuote?: string;
  /** True when the line starts inside the quote its previous row left open. */
  continuesQuote?: true;
  /** True when the first word opened with a quote the view removed, so it starts a new shell word. */
  leadOpensQuote?: true;
}>;

type EdgeTokens = Readonly<{
  leadingSpaces: number;
  trimEndLen: number;
  leadStart: number;
  leadEnd: number;
  leadToken: string;
  trailStart: number;
  trailEnd: number;
  trailToken: string;
}>;

function extractLogicalSoftLine(source: LinkLineSource, anchorRow: number): LogicalSoftLine {
  let firstRow = anchorRow;
  let stepsBack = 0;
  while (firstRow > 0 && source.isWrapped(firstRow) && stepsBack < MAX_LINK_WRAP_ROWS) {
    firstRow -= 1;
    stepsBack += 1;
  }
  let lastRow = anchorRow;
  let stepsForward = 0;
  while (lastRow + 1 < source.rowCount && source.isWrapped(lastRow + 1) && stepsForward < MAX_LINK_WRAP_ROWS) {
    lastRow += 1;
    stepsForward += 1;
  }

  const truncatedBefore = firstRow > 0 && source.isWrapped(firstRow);
  const truncatedAfter = lastRow + 1 < source.rowCount && source.isWrapped(lastRow + 1);

  let text = "";
  const charRow: number[] = [];
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];
  const charUnderline: boolean[] = [];
  const charFgKey: string[] = [];

  for (let r = firstRow; r <= lastRow; r += 1) {
    const extracted = source.extractRow(r);
    if (!extracted) continue;
    text += extracted.text;
    for (let i = 0; i < extracted.text.length; i += 1) {
      charRow.push(r);
      charStartCol.push(extracted.charStartCol[i]!);
      charEndCol.push(extracted.charEndCol[i]!);
      charUnderline.push(extracted.charUnderline?.[i] === true);
      charFgKey.push(extracted.charFgKey?.[i] ?? "");
    }
  }

  return Object.freeze({
    firstRow,
    lastRow,
    truncatedBefore,
    truncatedAfter,
    text,
    charRow,
    charStartCol,
    charEndCol,
    charUnderline,
    charFgKey,
  });
}

/** True when a TUI that hard-wraps at a fixed column filled the row up to it, or ended at most `slack` columns short. */
function fillsWrapColumn(endCol: number, nextIndentCol: number, cols: number, slack = 1): boolean {
  return endCol >= cols - slack || (endCol === cols - TOOL_OUTPUT_INSET_COLS && nextIndentCol === TOOL_OUTPUT_INSET_COLS);
}

function applyShellQuoteView(line: LogicalSoftLine, view: ShellQuoteView, carried: boolean, openQuote: string): LogicalSoftLine {
  let text = "";
  const charRow: number[] = [];
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];
  const charUnderline: boolean[] = [];
  const charFgKey: string[] = [];
  let pending: number | undefined;
  for (let i = 0; i < view.chars.length; i += 1) {
    const row = line.charRow[i]!;
    const last = charRow.length - 1;
    if (view.chars[i] === "") {
      // A removed quote stays part of the visible link: its column goes to a neighbour on the same row.
      if (!view.openers.has(i) && charRow[last] === row) charEndCol[last] = Math.max(charEndCol[last]!, line.charEndCol[i]!);
      else if (line.charRow[i + 1] === row) pending ??= line.charStartCol[i]!;
      continue;
    }
    text += view.chars[i]!;
    for (let unit = 0; unit < view.chars[i]!.length; unit += 1) {
      charRow.push(row);
      charStartCol.push(pending ?? line.charStartCol[i]!);
      charEndCol.push(line.charEndCol[i]!);
      charUnderline.push(line.charUnderline[i]!);
      charFgKey.push(line.charFgKey[i]!);
    }
    pending = undefined;
  }
  const lead = line.text.length - line.text.trimStart().length;
  return Object.freeze({
    ...line,
    text,
    charRow,
    charStartCol,
    charEndCol,
    charUnderline,
    charFgKey,
    ...(openQuote !== "" ? { openQuote } : {}),
    ...(carried ? { continuesQuote: true as const } : {}),
    ...(!carried && isQuoteChar(line.text[lead]) ? { leadOpensQuote: true as const } : {}),
  });
}

/** Marks the still-open quoted piece of `view.open` as part of its word, up to `end`. */
function applyOpenQuote(line: LogicalSoftLine, view: ShellQuoteView, end: number): void {
  const { start, word, at } = view.open!;
  const before = line.text[start - 1];
  const keepsOpener = isQuoteChar(line.text[start]) && before !== undefined && !ALLOWED_BEFORE_ABS_PATH_RE.test(before);
  for (let i = at + 1; i < end; i += 1) view.chars[i] = line.text[i] === " " ? QUOTED_SPACE : line.text[i]!;
  for (const i of word.spaces) view.chars[i] = QUOTED_SPACE;
  for (const i of [...word.quotes, at]) {
    if (i === start && keepsOpener) continue;
    view.chars[i] = "";
    if (i === start) view.openers.add(i);
  }
}

/**
 * Reads logical lines for one resolution. With `unquote`, quoted path words are
 * seen as the shell reads them, including a word whose quotes span hard-wrapped rows.
 */
function createLogicalLineReader(source: LinkLineSource, unquote: boolean): Readonly<{
  read: (row: number) => LogicalSoftLine;
  /** The next row's text when it may be the end of `line` that no longer fit; `""` when it starts a row of its own. */
  wrappedAfter: (line: LogicalSoftLine) => string;
}> {
  const rawLines = new Map<number, LogicalSoftLine>();
  const views = new Map<number, LogicalSoftLine>();
  const readRaw = (row: number): LogicalSoftLine => {
    let line = rawLines.get(row);
    if (!line) {
      line = extractLogicalSoftLine(source, row);
      rawLines.set(row, line);
    }
    return line;
  };
  const readRawAfter = (line: LogicalSoftLine): LogicalSoftLine | undefined =>
    (line.truncatedAfter || line.lastRow + 1 >= source.rowCount ? undefined : readRaw(line.lastRow + 1));

  /** How the row after `line` was broken off: inside a word, or at a space. */
  const breakAfter = (line: LogicalSoftLine): "cut" | "space" | undefined => {
    const next = readRawAfter(line);
    const edges = inspectLineEdgeTokens(line.text);
    const nextEdges = next && inspectLineEdgeTokens(next.text);
    if (!edges || !nextEdges || !hasSameStyleAcross(line, edges, next, nextEdges)) return undefined;
    const indentCol = next.charStartCol[nextEdges.leadStart] ?? 0;
    const endCol = line.charEndCol[edges.trailEnd - 1]!;
    // A TUI, which indents, cuts only a word longer than its rows; the terminal cuts any.
    if (indentCol <= TOOL_CALL_INDENT_COLS && fillsWrapColumn(endCol, indentCol, source.cols, 0)
      && (indentCol === 0 || splitWordCols(line, edges, next, nextEdges) > endCol - indentCol)) {
      return "cut";
    }
    const nextWord = /^\S*/.exec(next.text.slice(nextEdges.leadStart))![0];
    return endCol + nextWord.length >= source.cols - 10 ? "space" : undefined;
  };

  const wrappedAfter = (line: LogicalSoftLine): string => {
    const text = breakAfter(line) ? readRawAfter(line)!.text.trim() : "";
    return ROW_START_RE.test(text) ? "" : text;
  };

  /** Follows a quote left open on `line`: the quoted text on the next rows, and what its closing quote is followed by. */
  const readQuoteTail = (line: LogicalSoftLine, quote: string): Readonly<{ text: string; then: "path" | "end" }> | undefined => {
    let text = "";
    let last = line;
    for (let step = 0; step < MAX_HARD_WRAP_ROWS; step += 1) {
      const split = breakAfter(last);
      if (!split) return undefined;
      last = readRawAfter(last)!;
      const rest = last.text.trim();
      const close = rest.search(/["']/);
      const content = close < 0 ? rest : rest.slice(0, close);
      if (content === "" ? split !== "cut" : !isQuotedPathText(content, true)) return undefined;
      text += split === "space" ? ` ${content}` : content;
      if (close < 0) continue;
      const after = rest[close + 1] ?? " ";
      if (rest[close] !== quote || /[\p{L}\p{N}_]/u.test(after)) return undefined;
      return { text, then: after === "/" ? "path" : "end" };
    }
    return undefined;
  };

  /** Whether the quote that `open` leaves open on `line` closes on the next rows as part of one path. */
  const isPathAcrossRows = (line: LogicalSoftLine, { word, at }: NonNullable<ShellQuoteView["open"]>): boolean => {
    const tail = readQuoteTail(line, line.text[at]!);
    if (!tail) return false;
    if (tail.then === "path" || word.pieces > 0) return true;
    // Quotes around the whole of it can hold any argument, so it has to read as a path like on one row.
    const quoted = line.text.slice(at + 1).trimEnd() + tail.text;
    return quoted.includes(" ") && isQuotedPathText(quoted, true) && isSpacedPathLiteral(quoted);
  };

  const readView = (row: number, depth: number): LogicalSoftLine => {
    const raw = readRaw(row);
    if (!unquote) return raw;
    const cached = views.get(row);
    if (cached) return cached;
    let carry = "";
    if (depth < MAX_HARD_WRAP_ROWS && raw.firstRow > 0 && !raw.truncatedBefore && LEADING_QUOTED_TEXT_RE.test(raw.text)) {
      carry = readView(raw.firstRow - 1, depth + 1).openQuote ?? "";
    }
    const end = raw.text.trimEnd().length;
    // `'/a/b'` filling its row with `/c.py` on the next one is a single cut word.
    const continuesNextRow = isQuoteChar(raw.text[end - 1])
      && breakAfter(raw) === "cut"
      && readRawAfter(raw)!.text.trimStart().startsWith("/");
    const view = viewShellQuotes(raw.text, carry, continuesNextRow);
    let line = raw;
    if (view) {
      let openQuote = "";
      if (carry !== "" && !/["']/.test(raw.text)) {
        openQuote = carry;
      } else if (view.open && isPathAcrossRows(raw, view.open)) {
        openQuote = raw.text[view.open.at]!;
        applyOpenQuote(raw, view, end);
      }
      // The wrapper drops the space it breaks at, but inside quotes that space is part of the path.
      if (openQuote !== "" && breakAfter(raw) === "space") view.chars[end - 1] += QUOTED_SPACE;
      line = applyShellQuoteView(raw, view, carry !== "", openQuote);
    }
    if (depth === 0) views.set(row, line);
    return line;
  };
  return { read: (row) => readView(row, 0), wrappedAfter };
}

function inspectLineEdgeTokens(text: string): EdgeTokens | undefined {
  let trimEndLen = text.length;
  while (trimEndLen > 0 && text[trimEndLen - 1] === " ") trimEndLen -= 1;
  if (trimEndLen === 0) return undefined;

  let leadingSpaces = 0;
  while (leadingSpaces < trimEndLen && text[leadingSpaces] === " ") leadingSpaces += 1;

  let leadEnd = leadingSpaces;
  while (leadEnd < trimEndLen && !HARD_WRAP_TOKEN_STOP_RE.test(text[leadEnd]!)) leadEnd += 1;

  let trailStart = trimEndLen;
  while (trailStart > leadingSpaces && !HARD_WRAP_TOKEN_STOP_RE.test(text[trailStart - 1]!)) trailStart -= 1;

  return Object.freeze({
    leadingSpaces,
    trimEndLen,
    leadStart: leadingSpaces,
    leadEnd,
    leadToken: text.slice(leadingSpaces, leadEnd),
    trailStart,
    trailEnd: trimEndLen,
    trailToken: text.slice(trailStart, trimEndLen),
  });
}

function hasUnbalancedClosingBracket(prefix: string, closingChar: string): boolean {
  const opener = CLOSING_BRACKETS[closingChar];
  if (!opener) return false;
  let opens = 0;
  let closes = 0;
  for (const ch of prefix) {
    if (ch === opener) opens += 1;
    else if (ch === closingChar) closes += 1;
  }
  return closes >= opens;
}

function startsWithOpeningWrapper(token: string): boolean {
  return token.length > 0 && token[0]! in OPENING_BRACKETS;
}

function startsWithUnclosedOpener(token: string): boolean {
  if (token.length === 0) return false;
  const closer = OPENING_BRACKETS[token[0]!];
  if (!closer) return false;
  return countChar(token, token[0]!) > countChar(token, closer);
}

function extractPathPartForExt(prefix: string): Readonly<{ pathPart: string; hasPathSegment: boolean }> {
  if (HTTP_SCHEME_PREFIX_RE.test(prefix)) {
    const withoutScheme = prefix.replace(HTTP_SCHEME_PREFIX_RE, "");
    const slashIdx = withoutScheme.indexOf("/");
    if (slashIdx < 0) return { pathPart: "", hasPathSegment: false };
    return { pathPart: withoutScheme.slice(slashIdx), hasPathSegment: true };
  }
  if (FILE_SCHEME_PREFIX_RE.test(prefix)) {
    const withoutScheme = prefix.replace(FILE_SCHEME_PREFIX_RE, "");
    const slashIdx = withoutScheme.indexOf("/");
    if (slashIdx < 0) return { pathPart: "", hasPathSegment: false };
    return { pathPart: withoutScheme.slice(slashIdx), hasPathSegment: true };
  }
  return { pathPart: prefix, hasPathSegment: prefix.includes("/") };
}

function hasCompleteKnownPathExtension(
  prefix: string,
  nextToken: string,
  cleanNext: string,
  nextHasTrailingProse: boolean,
): boolean {
  const { pathPart, hasPathSegment } = extractPathPartForExt(prefix);
  if (!hasPathSegment || pathPart.length === 0) return false;
  const match = /\/[^/?#]+\.([a-z0-9]{2,6})$/i.exec(pathPart);
  if (!match) return false;
  const ext = match[1]!;
  if (!HARD_WRAP_KNOWN_EXT_RE.test(ext)) return false;
  // Allow explicit URL/path continuations right after a complete extension
  // (e.g. `index.html\n?v=2`, `index.html\n#section`, `archive.tar\n.gz`, `foo.js\n-utils`).
  if (nextToken.length > 0 && (HARD_WRAP_STRICT_JOINER_CHARS.has(nextToken[0]!) || nextToken[0] === ".")) {
    return false;
  }
  // Allow extending a shorter known extension (e.g. `.htm` + `l`, `.htm` + `l#top`,
  // `.js` + `on`) ONLY when the continuation is standalone or carries an explicit
  // URL delimiter — never on prose like `app.js\n on Monday` or `app.ts\n x is defined`.
  const nextExtTail = cleanNext.split(/[/?#]/, 1)[0] ?? "";
  if (
    (!nextHasTrailingProse || /[/?#]/.test(cleanNext))
    && /^[a-z0-9]{1,4}$/i.test(nextExtTail)
    && HARD_WRAP_KNOWN_EXT_RE.test(ext + nextExtTail)
  ) {
    return false;
  }
  return true;
}

function completesSplitKnownExtension(
  prefix: string,
  cleanNext: string,
  allowExtendingComplete: boolean,
  nextHasTrailingProse: boolean,
): boolean {
  const nextExtTail = cleanNext.split(/[/?#]/, 1)[0] ?? "";
  if (!/^[a-z0-9]{1,5}$/i.test(nextExtTail)) return false;
  const { pathPart } = extractPathPartForExt(prefix);
  if (pathPart.length === 0) return false;
  const match = /(?:^|\/)[^/?#]+\.([a-z0-9]{1,5})$/i.exec(pathPart);
  if (!match) return false;
  const partial = match[1]!;
  if (HARD_WRAP_KNOWN_EXT_RE.test(partial)) {
    if (!allowExtendingComplete) return false;
    if (nextHasTrailingProse && !/[/?#]/.test(cleanNext)) return false;
  }
  return HARD_WRAP_KNOWN_EXT_RE.test(partial + nextExtTail);
}

function nextTokenHasUrlStructure(nextToken: string, cleanNext: string, nextHasTrailingProse: boolean): boolean {
  if (startsWithOpeningWrapper(nextToken)) return false;
  if (URL_SEGMENT_PUNCT_RE.test(cleanNext)) return true;
  if (/[0-9]/.test(cleanNext)) {
    // Reject short version/count tokens followed by prose (e.g. `v2 release notes`),
    // while keeping standalone numeric/hex continuations and long IDs.
    return !nextHasTrailingProse || cleanNext.length >= 6;
  }
  return false;
}

/**
 * Explicit ANSI underline or foreground-color transitions across a hard break
 * signal that the TUI closed one styled span and began another (for example, an
 * underlined link ending near the right margin followed by unstyled prose).
 */
function hasSameStyleAcross(prevLine: LogicalSoftLine, prevEdges: EdgeTokens, nextLine: LogicalSoftLine, nextEdges: EdgeTokens): boolean {
  const prev = prevEdges.trailEnd - 1;
  const next = nextEdges.leadStart;
  return (prevLine.charUnderline[prev] === true) === (nextLine.charUnderline[next] === true)
    && (prevLine.charFgKey[prev] ?? "") === (nextLine.charFgKey[next] ?? "");
}

/** Columns that the space-delimited word around a row break occupies on both rows, quotes included. */
function splitWordCols(prevLine: LogicalSoftLine, prevEdges: EdgeTokens, nextLine: LogicalSoftLine, nextEdges: EdgeTokens): number {
  const start = prevLine.text.lastIndexOf(" ", prevEdges.trailEnd - 1) + 1;
  const space = nextLine.text.indexOf(" ", nextEdges.leadStart);
  const end = space < 0 ? nextLine.text.length : space;
  const span = (line: LogicalSoftLine, from: number, to: number): number =>
    (line.charRow[from] === line.charRow[to - 1] ? line.charEndCol[to - 1]! - line.charStartCol[from]! : to - from);
  return span(prevLine, start, prevEdges.trailEnd) + span(nextLine, nextEdges.leadStart, end);
}

function canHardWrapSeamJoin(
  prevLine: LogicalSoftLine,
  prevEdges: EdgeTokens,
  nextLine: LogicalSoftLine,
  nextEdges: EdgeTokens,
  cols: number,
  accumulatedPrefix: string,
  allowFileLinks: boolean,
  allowRelativeLinks = false,
): boolean {
  const prevToken = prevEdges.trailToken;
  const nextToken = nextEdges.leadToken;
  if (!prevToken || !nextToken) return false;
  if (nextLine.leadOpensQuote && !prevToken.endsWith("/")) return false;

  const nextIndentCol = nextLine.charStartCol[nextEdges.leadStart] ?? 0;
  if (nextIndentCol > 16) return false;

  // Reject list bullets, typographic dashes, collapsed-output banners,
  // blockquotes, box borders, and brand-new URL schemes.
  const nextVisibleTail = nextLine.text.slice(nextEdges.leadStart, nextEdges.trimEndLen);
  if (HARD_WRAP_NEXT_BULLET_RE.test(nextVisibleTail)) return false;
  if (HTTP_SCHEME_PREFIX_RE.test(nextToken) || FILE_SCHEME_PREFIX_RE.test(nextToken)) return false;

  // Reject trailing sentence/list closing delimiters on the previous line.
  const prevLastChar = prevToken[prevToken.length - 1]!;
  if (HARD_WRAP_CLOSING_TAIL_CHARS.has(prevLastChar)) return false;
  if (prevLastChar in CLOSING_BRACKETS && hasUnbalancedClosingBracket(accumulatedPrefix, prevLastChar)) return false;

  const cleanPrefix = stripLeadingOpenWrappers(accumulatedPrefix);
  const prefixIsHttp = HTTP_SCHEME_PREFIX_RE.test(cleanPrefix);
  const prefixIsFile = FILE_SCHEME_PREFIX_RE.test(cleanPrefix);
  const prefixIsPath = !prefixIsHttp && !prefixIsFile
    && ((cleanPrefix.startsWith("/") && !cleanPrefix.startsWith("//")) || cleanPrefix.startsWith("~/"));

  const prefixIsRelative = allowRelativeLinks && !prefixIsHttp && !prefixIsFile && !prefixIsPath
    && /^(?:\.{1,2}\/)*[A-Za-z0-9_.][A-Za-z0-9_.+@-]*\/[A-Za-z0-9_.+@/-]*(?::[\d:-]*|#[LlCc\d-]*)?$/.test(cleanPrefix);
  if (!prefixIsHttp && !(allowFileLinks && (prefixIsFile || prefixIsPath || prefixIsRelative))) {
    return false;
  }

  const prevEndCol = prevLine.charEndCol[prevEdges.trailEnd - 1] ?? 0;
  const nextTokenEndCol = nextLine.charEndCol[nextEdges.leadEnd - 1] ?? nextIndentCol;
  const nextTokenCols = Math.max(nextToken.length, nextTokenEndCol - nextIndentCol);
  // A fixed-column wrapper cuts only a word longer than its width, and the cut fills the row.
  const wordCols = splitWordCols(prevLine, prevEdges, nextLine, nextEdges);
  const cutsLongWord = fillsWrapColumn(prevEndCol, nextIndentCol, cols) && wordCols > prevEndCol - nextIndentCol;
  // Claude Code moves a word that fits on one row to the next row whole, so two such halves are two words.
  const fitsOneRow = (nextIndentCol === TOOL_CALL_INDENT_COLS && wordCols <= cols - TOOL_CALL_INDENT_COLS)
    || (nextIndentCol === TOOL_OUTPUT_INSET_COLS && wordCols <= cols - 2 * TOOL_OUTPUT_INSET_COLS);
  const nearWrapColumn = prevEndCol >= cols - 4 || cutsLongWord;
  const atWrapColumn = prevEndCol >= cols - 1 || cutsLongWord;

  // Never fall through from a styled span into unstyled Gate 3 heuristics.
  if (!hasSameStyleAcross(prevLine, prevEdges, nextLine, nextEdges)) return false;
  const prevUnderlined = prevLine.charUnderline[prevEdges.trailEnd - 1] === true;
  const nextUnderlined = nextLine.charUnderline[nextEdges.leadStart] === true;
  const prevFg = prevLine.charFgKey[prevEdges.trailEnd - 1] ?? "";
  const nextFg = nextLine.charFgKey[nextEdges.leadStart] ?? "";
  // An open quote that closes on the next rows proves the continuation; geometry cannot add to it.
  if (nextLine.continuesQuote) return !prefixIsHttp;
  if (!prefixIsHttp && !prevUnderlined && fitsOneRow) return false;

  // Reject numbered lists (e.g. `1. First`) and unclosed openers on non-underlined
  // seams before any anchor or relative-path logic can treat them as line numbers or
  // segments; explicit ANSI underline continuity (e.g. underlined `pull/12` + `3. Next`)
  // is still handled by Gate 1 below.
  if (!prevUnderlined && (NUMBERED_LIST_PREFIX_RE.test(nextVisibleTail) || startsWithUnclosedOpener(nextToken))) {
    return false;
  }

  // Line anchors have their own seam grammar: a `:` or `:12-` tail joins only
  // digits, and a finished `:12` joins only when the row broke mid-number.
  let splitsAnchor = false;
  if (!prefixIsHttp) {
    if (NEXT_SHELL_WORD_RE.test(nextToken)) return false;
    // `grep -n` glues the matched text to the anchor, so `:2` may continue as `43:def f():`.
    const nextAnchorTail = /^\d{1,7}(?::\d{1,7})?(?=:)/.exec(nextToken)?.[0] ?? nextToken.replace(/[),.;:!?\]}]+$/u, "");
    if (prevLastChar === ":" || PARTIAL_COLON_ANCHOR_END_RE.test(cleanPrefix)) {
      if (!ANCHOR_TAIL_RE.test(nextAnchorTail) || !COMPLETE_COLON_ANCHOR_END_RE.test(cleanPrefix + nextAnchorTail)) return false;
    } else if (COMPLETE_COLON_ANCHOR_END_RE.test(cleanPrefix)) {
      const nextIsAnchor = /^[-:\u2013]L?\d/i.test(nextAnchorTail) || (atWrapColumn && ANCHOR_TAIL_RE.test(nextAnchorTail));
      if (!nextIsAnchor || !COMPLETE_COLON_ANCHOR_END_RE.test(cleanPrefix + nextAnchorTail)) return false;
      splitsAnchor = true;
    } else if (nextToken.startsWith("/") && /\/[^/]*\.([a-z0-9]{1,10})$/i.test(cleanPrefix)
      && KNOWN_SINGLE_FILE_EXTS.has(/\.([a-z0-9]{1,10})$/i.exec(cleanPrefix)![1]!.toLowerCase())) {
      return false;
    }
  }

  // Prevent adjacent path lines (e.g. `rg --files` / `ls -1`) from merging
  // unless the prior path literally filled the right margin.
  if (!prefixIsHttp && nextToken.startsWith("~/")) {
    return false;
  }
  if (!prefixIsHttp && nextToken.startsWith("/")) {
    // Two rows under the same root (`/srv/a…` then `/srv/b…`) are a path list.
    const root = /^\/[^/]+\//.exec(nextToken)?.[0];
    if (!nearWrapColumn || (root !== undefined && cleanPrefix.startsWith(root))) return false;
  }

  // A relative prefix has no leading `/` to vouch for it: join only a visibly
  // unfinished token near the right edge onto a tail that completes a file name,
  // never stealing an opening-wrapper token or standalone absolute path.
  if (prefixIsRelative) {
    if (startsWithOpeningWrapper(nextToken) || (nextToken.startsWith("/") && !(cutsLongWord && prevEndCol < cols - 1))) return false;
    const tail = nextToken.replace(/[),.;:!?\]}]+$/u, "");
    if (prevEndCol + nextTokenCols <= cols - 10) return false;
    const anchorTail = splitsAnchor || /^[:#]L?\d/i.test(nextToken) || prevLastChar === ":" || PARTIAL_COLON_ANCHOR_END_RE.test(cleanPrefix);
    const unfinished = /[/_.-]$/.test(cleanPrefix) || (!hasKnownFileLeaf(cleanPrefix) && prevEndCol >= cols - 10);
    if (!anchorTail && !unfinished) return false;
    if (/^\.{1,2}\//.test(tail) && !cleanPrefix.endsWith("/")) return false;
    return hasKnownFileLeaf(anchoredPrefix(cleanPrefix + tail) ?? (cleanPrefix + tail));
  }

  const underlineContinuesPastNext = nextEdges.leadEnd < nextEdges.trimEndLen
    && nextLine.charUnderline[nextEdges.leadEnd] === true;
  const bothUnderlined = prevUnderlined && nextUnderlined && !underlineContinuesPastNext;

  const fgContinuesPastNext = nextFg !== ""
    && nextEdges.leadEnd < nextEdges.trimEndLen
    && nextLine.charFgKey[nextEdges.leadEnd] === nextFg;
  const sameExplicitFg = prevFg !== "" && prevFg === nextFg && !fgContinuesPastNext;

  const prevEndsWithJoiner = HARD_WRAP_STRICT_JOINER_CHARS.has(prevLastChar);
  const prevEndsWithDot = prevLastChar === ".";
  const prevHasIncompleteHost = prefixIsHttp && /^https?:\/\/[^/?#.]*\.?$/i.test(cleanPrefix);
  const overflowsMargin = prevEndCol + nextTokenCols >= cols - 10;

  const cleanNextForExt = nextToken.replace(/[),.;:!?]+$/u, "");
  const dotContinuationValid = prevHasIncompleteHost
    || /[/?#&=.]/.test(nextToken)
    || HARD_WRAP_KNOWN_EXT_RE.test(prefixIsHttp ? cleanNextForExt : cleanNextForExt.split(/[:-]/, 1)[0]!);

  // Gate 1: Explicit ANSI underline continuity across the wrap (e.g. TUI link styling).
  if (prevUnderlined) {
    if (!bothUnderlined) return false;
    return overflowsMargin || prevEndsWithJoiner || prevEndsWithDot || prevHasIncompleteHost;
  }

  // Gate 2: Explicit non-default foreground color continuity across a broken or overflowing wrap.
  if (sameExplicitFg) {
    return prevEndsWithJoiner
      || prevHasIncompleteHost
      || (prevEndsWithDot && dotContinuationValid)
      || (overflowsMargin && prevEndCol >= cols - 6);
  }

  // Gate 3: Unstyled TUI hard-wrap where the continuation token overflowed
  // either the terminal width or a TUI's fixed prose wrap column (~76-80 cols).
  const nextHasTrailingProse = nextEdges.leadEnd < nextEdges.trimEndLen;
  const unstyledWrapThreshold = Math.min(cols - 8, 72);
  if (prevEndCol + nextTokenCols <= unstyledWrapThreshold) return false;
  if (prevHasIncompleteHost) return true;
  const nextHasUrlStructure = nextTokenHasUrlStructure(nextToken, cleanNextForExt, nextHasTrailingProse);
  if (prevEndsWithJoiner) {
    if (prevLastChar !== "/") return true;
    // A trailing `/` can terminate a complete directory URL; require URL/path
    // segment structure, a standalone overflow token, or a truly flush right-edge
    // break onto a non-prose path segment (e.g. `.../\n  docs (HTTP 200)`).
    if (nextHasUrlStructure) return true;
    if (startsWithOpeningWrapper(nextToken) || /^[A-Z][a-z]+$/.test(cleanNextForExt)) return false;
    if (!nextHasTrailingProse && prevEndCol + nextTokenCols >= cols - 8) return true;
    return prevEndCol >= cols - 2
      && !/[.,;:!?]$/.test(nextToken)
      && !PROSE_AFTER_SLASH_STOPWORDS.has(cleanNextForExt.toLowerCase());
  }
  if (prevEndsWithDot) return dotContinuationValid;
  if (
    !prefixIsHttp
    && nextIndentCol <= 8
    && (/^:[1-9]\d{0,6}(?::[1-9]\d{0,6})?(?:[-\u2013]L?[1-9]\d{0,6}(?::[1-9]\d{0,6})?)?$/i.test(cleanNextForExt)
      || /^#L[1-9]\d{0,6}(?:C[1-9]\d{0,6})?(?:-L?[1-9]\d{0,6}(?:C[1-9]\d{0,6})?)?$/i.test(cleanNextForExt))
  ) {
    return true;
  }
  if (
    nextIndentCol <= 8
    && !startsWithOpeningWrapper(nextToken)
    && completesSplitKnownExtension(cleanPrefix, cleanNextForExt, false, nextHasTrailingProse)
  ) {
    return true;
  }
  if (!nearWrapColumn || nextIndentCol > 8 || /^[A-Z][a-z]+$/.test(cleanNextForExt)) {
    return false;
  }
  if (startsWithOpeningWrapper(nextToken)) return false;
  if (hasCompleteKnownPathExtension(cleanPrefix, nextToken, cleanNextForExt, nextHasTrailingProse)) return false;
  if (nextHasUrlStructure || completesSplitKnownExtension(cleanPrefix, cleanNextForExt, true, nextHasTrailingProse)) {
    return true;
  }
  if (nextHasTrailingProse) {
    return cutsLongWord && /^[\w.-]+$/.test(cleanNextForExt) && !PROSE_AFTER_SLASH_STOPWORDS.has(cleanNextForExt.toLowerCase());
  }
  return atWrapColumn && !/[.,;:!?]$/.test(nextToken);
}

function stitchHardWrappedChain(
  chain: readonly Readonly<{ line: LogicalSoftLine; edges: EdgeTokens }>[],
): Readonly<{
  text: string;
  charRow: readonly number[];
  charStartCol: readonly number[];
  charEndCol: readonly number[];
  truncatedBefore: boolean;
  truncatedAfter: boolean;
}> {
  let text = "";
  const charRow: number[] = [];
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];

  for (let idx = 0; idx < chain.length; idx += 1) {
    const { line, edges } = chain[idx]!;
    const sliceStart = idx === 0 ? 0 : edges.leadStart;
    const sliceEnd = idx === chain.length - 1 ? line.text.length : edges.trailEnd;
    text += line.text.slice(sliceStart, sliceEnd);
    for (let i = sliceStart; i < sliceEnd; i += 1) {
      charRow.push(line.charRow[i]!);
      charStartCol.push(line.charStartCol[i]!);
      charEndCol.push(line.charEndCol[i]!);
    }
  }

  return Object.freeze({
    text,
    charRow,
    charStartCol,
    charEndCol,
    truncatedBefore: chain[0]!.line.truncatedBefore,
    truncatedAfter: chain[chain.length - 1]!.line.truncatedAfter,
  });
}

/**
 * Whether the text after `server.log-2026-` can be the rest of the file name.
 * In doubt it is: a link to the wrong file is worse than one that finds nothing.
 */
function continuesFileName(rest: string): boolean {
  const name = FILE_NAME_REST_RE.exec(rest)?.[0];
  if (name === undefined) return false;
  const after = rest.slice(name.length);
  if (NOTHING_AFTER_NAME_RE.test(after)) return true;
  if (CODE_AFTER_NAME_RE.test(after)) return false;
  const ext = RELATIVE_EXT_RE.exec(name.replace(/\.+$/, ""))?.[1]!.toLowerCase();
  if (ext !== undefined && (KNOWN_SINGLE_FILE_EXTS.has(ext) || HARD_WRAP_KNOWN_EXT_RE.test(ext))) return true;
  return /^\d/.test(name) && !NUMBERED_TEXT_RE.test(rest);
}

/**
 * Rewrites the `file.py-244-` separators of a `grep -C` row to `file.py:244:`
 * without moving a column. Names like `server.log-2026-12-24.gz` stay whole.
 * `wrappedText` reads what a TUI moved from this row to the next one.
 */
function normalizeGrepContext(text: string, wrappedText?: () => string): string {
  const m = GREP_CONTEXT_RE.exec(text);
  if (!m || !KNOWN_SINGLE_FILE_EXTS.has(m[1]!.toLowerCase())) return text;
  if (continuesFileName(`${text.slice(m[0].length).trimEnd()} ${wrappedText?.() ?? ""}`)) return text;
  const separator = m[0].length - m[2]!.length - 2;
  return `${text.slice(0, separator)}:${m[2]}:${text.slice(m[0].length)}`;
}

function resolveLinkInLogicalText(
  sourceText: string,
  charRow: readonly number[],
  charStartCol: readonly number[],
  charEndCol: readonly number[],
  truncatedBefore: boolean,
  truncatedAfter: boolean,
  row: number,
  col: number,
  options?: LinkResolveOptions,
  allowRelative = true,
  wrappedText?: () => string,
): ResolvedTerminalLink | undefined {
  if (sourceText.length === 0) return undefined;
  const logicalText = hasFileLinkDestination(options) ? normalizeGrepContext(sourceText, wrappedText) : sourceText;

  const urlSpans: Array<readonly [number, number]> = [];
  LITERAL_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LITERAL_URL_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;
    urlSpans.push([rawStart, rawEnd]);

    if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) {
      continue;
    }

    const trimmed = trimLiteralUrlCandidate(rawMatch);
    if (trimmed.length === 0) continue;
    const matchEnd = rawStart + trimmed.length;
    const url = parseSafeHttpUrl(trimmed);
    if (!url) continue;

    const segments = buildSegments(rawStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url,
        raw: trimmed,
        copyText: url,
        kind: "url" as const,
        source: "literal" as const,
        segments,
      });
    }
  }

  if (!hasFileLinkDestination(options)) return undefined;

  const fileSpans: Array<readonly [number, number]> = [];
  LITERAL_FILE_URI_RE.lastIndex = 0;
  while ((match = LITERAL_FILE_URI_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;
    fileSpans.push([rawStart, rawEnd]);
    if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) {
      continue;
    }
    const trimmed = trimLiteralUrlCandidate(rawMatch);
    const file = parseSafeFileUri(trimmed);
    if (!file) continue;
    const dest = resolveFileDestination(file, options);
    if (!dest) continue;
    const matchEnd = rawStart + trimmed.length;
    const segments = buildSegments(rawStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url: dest.url,
        raw: formatFileLinkLabel(dest.file),
        copyText: dest.file.path,
        kind: "file" as const,
        source: "literal" as const,
        segments,
        file: dest.file,
      });
    }
  }

  const overlapsReserved = (start: number, end: number): boolean =>
    urlSpans.some(([s, e]) => start < e && end > s) || fileSpans.some(([s, e]) => start < e && end > s);

  // `grep -n` glues the matched text to `file.py:243:`; a URL there must not hide the path before it.
  const isReservedPath = (start: number, rawMatch: string): boolean => {
    if (!overlapsReserved(start, start + rawMatch.length)) return false;
    const prefix = anchoredPrefix(rawMatch);
    return prefix === undefined || overlapsReserved(start, start + prefix.length);
  };

  const absPathSpans: Array<readonly [number, number]> = [];
  LITERAL_UNIX_PATH_RE.lastIndex = 0;
  while ((match = LITERAL_UNIX_PATH_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;
    if (isReservedPath(rawStart, rawMatch)) continue;
    if (rawStart > 0) {
      const prevChar = logicalText[rawStart - 1]!;
      if (!ALLOWED_BEFORE_ABS_PATH_RE.test(prevChar)) continue;
      if (isRemoteSpecBefore(logicalText, rawStart)) { absPathSpans.push([rawStart, rawEnd]); continue; }
    }
    absPathSpans.push([rawStart, rawEnd]);
    if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) {
      continue;
    }
    let trimmed = trimLiteralUrlCandidate(rawMatch);
    if (rawMatch[trimmed.length] === "\u2026" && !hasKnownFileLeaf(trimmed)) continue;
    trimmed = anchoredPrefix(trimmed) ?? trimmed;
    const file = parseSafeUnixPathCandidate(trimmed);
    if (!file) continue;
    const dest = resolveFileDestination(restoreQuotedSpaces(file), options);
    if (!dest) continue;
    const matchEnd = rawStart + trimmed.length;
    const segments = buildSegments(rawStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url: dest.url,
        raw: formatFileLinkLabel(dest.file),
        copyText: dest.file.path,
        kind: "file" as const,
        source: "literal" as const,
        segments,
        file: dest.file,
      });
    }
  }

  const builtInRealm = options?.realm && REALM_NAME_RE.test(options.realm) && options.fileBrowserRealms?.includes(options.realm)
    ? options.realm
    : undefined;
  const notesRealm = options?.realm && REALM_NAME_RE.test(options.realm) && options.notesRoot && options.noteRealms?.includes(options.realm)
    ? options.realm
    : undefined;
  const homeDir = builtInRealm ? normalizeAbsoluteDirPath(options?.homeDir) : undefined;
  if (homeDir) {
    LITERAL_HOME_PATH_RE.lastIndex = 0;
    while ((match = LITERAL_HOME_PATH_RE.exec(logicalText)) !== null) {
      const rawStart = match.index;
      const rawMatch = match[0];
      const rawEnd = rawStart + rawMatch.length;
      if (isReservedPath(rawStart, rawMatch)) continue;
      if (rawStart > 0 && !ALLOWED_BEFORE_ABS_PATH_RE.test(logicalText[rawStart - 1]!)) continue;
      if (rawStart > 0 && isRemoteSpecBefore(logicalText, rawStart)) continue;
      if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) continue;
      let trimmed = trimLiteralUrlCandidate(rawMatch);
      if (rawMatch[trimmed.length] === "\u2026" && !hasKnownFileLeaf(trimmed)) continue;
      trimmed = anchoredPrefix(trimmed) ?? trimmed;
      const file = parseHomePathCandidate(trimmed, homeDir);
      if (!file) continue;
      const dest = resolveFileDestination(restoreQuotedSpaces(file), options);
      if (!dest) continue;
      const segments = buildSegments(rawStart, rawStart + trimmed.length, charRow, charStartCol, charEndCol);
      if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
        return Object.freeze({
          url: dest.url,
          raw: formatFileLinkLabel(dest.file),
          copyText: dest.file.path,
          kind: "file" as const,
          source: "literal" as const,
          segments,
          file: dest.file,
          relative: true as const,
          home: true as const,
        });
      }
    }
  }
  const normalizedPanePath = normalizeAbsoluteDirPath(options?.panePath);
  const baseDir = builtInRealm
    ? normalizedPanePath
    : (notesRealm && isNotesDirPath(normalizedPanePath, notesRealm, options) ? normalizedPanePath : undefined);
  if (!baseDir) return undefined;

  const overlapsAnyReserved = (start: number, end: number): boolean =>
    overlapsReserved(start, end) || absPathSpans.some(([s, e]) => start < e && end > s);

  LITERAL_RELATIVE_TOKEN_RE.lastIndex = 0;
  while ((match = LITERAL_RELATIVE_TOKEN_RE.exec(logicalText)) !== null) {
    const tokenStart = match.index;
    const glued = anchoredPrefix(stripLeadingOpenWrappers(match[0]));
    const rawToken = glued !== undefined ? match[0].slice(0, match[0].indexOf(glued) + glued.length) : match[0];
    const tokenEnd = tokenStart + rawToken.length;
    if (overlapsAnyReserved(tokenStart, tokenEnd)) continue;
    if ((truncatedBefore && tokenStart === 0) || (truncatedAfter && tokenEnd === logicalText.length)) {
      continue;
    }
    const normalizedToken = normalizeCandidateToken(rawToken);
    const trimmed = normalizedToken.text;
    if (trimmed.length === 0) continue;
    const matchStart = tokenStart + normalizedToken.leadOffset;
    const matchEnd = matchStart + trimmed.length;
    // Stitched rows accept only a relative token that really spans the seam and
    // ends in a known file name, so a list of names is never glued together.
    if (!allowRelative && (charRow[matchStart] === charRow[matchEnd - 1] || !hasKnownFileLeaf(trimmed))) continue;
    const file = parseRelativePathCandidate(trimmed, baseDir);
    if (!file) continue;
    // On a Notes-only realm, relative candidates inside the Notes directory
    // must resolve exclusively to Notes documents/assets (never escaping via
    // `../../...` to an external `filePreviewUrl`).
    if (!builtInRealm && notesRealm) {
      const classified = classifyNotesPath(file.path, notesRealm, options);
      if (classified.kind !== "note" && classified.kind !== "noteAsset") continue;
    }
    const dest = resolveFileDestination(file, options);
    if (!dest) continue;
    const segments = buildSegments(matchStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url: dest.url,
        raw: formatFileLinkLabel(dest.file),
        copyText: dest.file.path,
        kind: "file" as const,
        source: "literal" as const,
        segments,
        file: dest.file,
        relative: true as const,
        relativeText: trimmed,
      });
    }
  }

  return undefined;
}

/**
 * Resolves a literal HTTP(S) URL (or, when file links are enabled, a local
 * `file://` URI or absolute Unix path) at exact 0-based `(row, col)` within
 * `source`, joining both terminal soft wraps (`isWrapped === true`, up to
 * `MAX_LINK_WRAP_ROWS`) and bounded TUI hard-wrapped URL/path continuations
 * (up to `MAX_HARD_WRAP_ROWS`) with strict style/overflow validation.
 */
export function resolveLinkAt(
  source: LinkLineSource,
  row: number,
  col: number,
  options?: LinkResolveOptions,
): ResolvedTerminalLink | undefined {
  if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col)) return undefined;
  if (row < 0 || row >= source.rowCount || col < 0 || col >= source.cols) return undefined;

  const allowFileLinks = hasFileLinkDestination(options);
  const { read: readLine, wrappedAfter } = createLogicalLineReader(source, allowFileLinks);
  const anchor = readLine(row);
  if (anchor.text.length === 0) return undefined;

  const anchorEdges = inspectLineEdgeTokens(anchor.text);
  const allowRelativeLinks = Boolean(
    options?.realm
    && options.panePath
    && (
      options.fileBrowserRealms?.includes(options.realm)
      || isNotesDirPath(normalizeAbsoluteDirPath(options.panePath), options.realm, options)
    ),
  );

  if (anchorEdges) {
    const colInTokenRange = (startIdx: number, endIdx: number): boolean => {
      for (let i = startIdx; i < endIdx; i += 1) {
        if (anchor.charRow[i] === row && col >= anchor.charStartCol[i]! && col < anchor.charEndCol[i]!) {
          return true;
        }
      }
      return false;
    };
    const inLeadToken = colInTokenRange(anchorEdges.leadStart, anchorEdges.leadEnd);
    const inTrailToken = colInTokenRange(anchorEdges.trailStart, anchorEdges.trailEnd);

    if (inLeadToken || inTrailToken) {
      // Gather up to MAX_HARD_WRAP_ROWS candidate preceding rows when pointing at
      // the row's leading token, then validate every seam forward with the complete
      // accumulated prefix so multi-row chains (e.g. `…/file` → `.ht` → `ml?foo=…`)
      // resolve identically from every row.
      const chain: Array<{ line: LogicalSoftLine; edges: EdgeTokens }> = [{ line: anchor, edges: anchorEdges }];
      if (inLeadToken) {
        let stepsBack = 0;
        while (stepsBack < MAX_HARD_WRAP_ROWS) {
          const head = chain[0]!;
          if (head.line.firstRow <= 0 || head.line.truncatedBefore) break;
          const headLead = stripLeadingOpenWrappers(head.edges.leadToken);
          if (HTTP_SCHEME_PREFIX_RE.test(headLead) || FILE_SCHEME_PREFIX_RE.test(headLead)) break;
          const prevLine = readLine(head.line.firstRow - 1);
          const prevEdges = inspectLineEdgeTokens(prevLine.text);
          if (!prevEdges) break;
          if (!hasSameStyleAcross(prevLine, prevEdges, head.line, head.edges)) break;
          chain.unshift({ line: prevLine, edges: prevEdges });
          stepsBack += 1;
          // Stop walking backward once the trailing token starts mid-line (it has
          // preceding text on that line, so it cannot be a continuation of earlier rows).
          if (prevEdges.trailStart > prevEdges.leadingSpaces) break;
        }
      }

      // Re-validate seams from the start of the gathered prefix with full link
      // prefix awareness, trimming any leading rows that do not start a link.
      let validStart = 0;
      while (validStart < chain.length - 1) {
        let acc = chain[validStart]!.edges.trailToken;
        let ok = true;
        for (let i = validStart; i < chain.length - 1; i += 1) {
          const cur = chain[i]!;
          const next = chain[i + 1]!;
          if (!canHardWrapSeamJoin(cur.line, cur.edges, next.line, next.edges, source.cols, acc, allowFileLinks, allowRelativeLinks)) {
            ok = false;
            break;
          }
          acc += next.edges.leadToken;
        }
        if (ok) break;
        validStart += 1;
      }
      const validated: Array<{ line: LogicalSoftLine; edges: EdgeTokens }> = chain.slice(validStart);

      // Walk forward up to MAX_HARD_WRAP_ROWS only when pointing at the row's
      // trailing token (which may continue onto subsequent hard-wrapped rows).
      if (inTrailToken) {
        let accumulatedPrefix = validated[0]!.edges.trailToken;
        for (let i = 1; i < validated.length; i += 1) {
          accumulatedPrefix += validated[i]!.edges.leadToken;
        }
        let stepsForward = 0;
        while (stepsForward < MAX_HARD_WRAP_ROWS) {
          const tail = validated[validated.length - 1]!;
          // If a continuation line already had trailing prose after its leading
          // token, that link ended on this line and cannot continue further.
          if (validated.length > 1 && tail.edges.leadEnd < tail.edges.trimEndLen) break;
          if (tail.line.lastRow + 1 >= source.rowCount || tail.line.truncatedAfter) break;
          const nextLine = readLine(tail.line.lastRow + 1);
          const nextEdges = inspectLineEdgeTokens(nextLine.text);
          if (!nextEdges) break;
          if (!canHardWrapSeamJoin(tail.line, tail.edges, nextLine, nextEdges, source.cols, accumulatedPrefix, allowFileLinks, allowRelativeLinks)) {
            break;
          }
          validated.push({ line: nextLine, edges: nextEdges });
          accumulatedPrefix += nextEdges.leadToken;
          stepsForward += 1;
          if (nextEdges.leadEnd < nextEdges.trimEndLen) break;
        }
      }

      if (validated.length > 1) {
        const stitched = stitchHardWrappedChain(validated);
        const stitchedResult = resolveLinkInLogicalText(
          stitched.text,
          stitched.charRow,
          stitched.charStartCol,
          stitched.charEndCol,
          stitched.truncatedBefore,
          stitched.truncatedAfter,
          row,
          col,
          options,
          false,
          () => wrappedAfter(validated[validated.length - 1]!.line),
        );
        if (stitchedResult) return stitchedResult;
      }
    }
  }

  return resolveLinkInLogicalText(
    anchor.text,
    anchor.charRow,
    anchor.charStartCol,
    anchor.charEndCol,
    anchor.truncatedBefore,
    anchor.truncatedAfter,
    row,
    col,
    options,
    true,
    () => wrappedAfter(anchor),
  );
}

function unwrapSelectedCandidate(selectedText: string): string {
  const candidate = selectedText.trim();
  if (candidate.length === 0 || candidate.length > MAX_LINK_CHARS + 16) return "";
  return normalizeCandidateToken(candidate, true).text.trim();
}

/** Normalizes a selected file path the way hovering reads it: shell quotes removed, `:243:text` and `-244-text` cut to the line. */
function selectedPathCandidate(selectedText: string): string {
  const unquoted = unquoteSelectedPath(selectedText.trim().replace(/^\u23bf\s*/u, ""));
  const candidate = unquoted === undefined ? "" : unwrapSelectedCandidate(normalizeGrepContext(unquoted));
  // Leftover quotes mean a list (`'/a','/b'`) or half a word, not one path.
  if (/["`]|'.*'/.test(candidate)) return "";
  return anchoredPrefix(candidate) ?? candidate;
}

/**
 * If a multi-line terminal selection consists solely of a single hard-wrapped
 * HTTP(S) URL, `file://` URI, or long wrapped absolute Unix path (with zero
 * blank intermediate lines and zero internal whitespace on any line), returns
 * the cleanly joined unwrapped link string. Otherwise returns `undefined` so
 * code blocks, prose, tables, and multi-item lists are never modified.
 */
export function unwrapHardWrappedLinkSelection(selectedText: string): string | undefined {
  if (!/[\r\n]/.test(selectedText)) return undefined;
  const rawLines = selectedText.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  let end = rawLines.length;
  while (start < end && rawLines[start]!.trim() === "") start += 1;
  while (end > start && rawLines[end - 1]!.trim() === "") end -= 1;
  const lines = rawLines.slice(start, end);
  if (lines.length < 2 || lines.length > 6) return undefined;

  const trimmedLines: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed.length === 0) return undefined; // blank intermediate line
    if (/\s/.test(trimmed) || /[\u2500-\u257f]/u.test(trimmed)) return undefined;
    if (i > 0) {
      if (HTTP_SCHEME_PREFIX_RE.test(trimmed) || FILE_SCHEME_PREFIX_RE.test(trimmed)) return undefined;
      if (HARD_WRAP_NEXT_BULLET_RE.test(trimmed)) return undefined;
    }
    trimmedLines.push(trimmed);
  }

  const joined = trimmedLines.join("");
  const candidate = unwrapSelectedCandidate(joined);
  if (!candidate) return undefined;

  if (HTTP_SCHEME_PREFIX_RE.test(candidate)) {
    let acc = stripLeadingOpenWrappers(trimmedLines[0]!);
    for (let i = 1; i < trimmedLines.length; i += 1) {
      const next = trimmedLines[i]!;
      const cleanNext = next.replace(/[),.;:!?]+$/u, "");
      if (acc.endsWith(".") && !/^https?:\/\/[^/?#.]+\.$/i.test(acc) && /^[A-Z][a-z]+$/.test(next)) {
        return undefined;
      }
      if (hasCompleteKnownPathExtension(acc, next, cleanNext, false)) {
        return undefined;
      }
      acc += next;
    }
    return parseSafeHttpUrl(candidate) ? joined : undefined;
  }

  if (FILE_SCHEME_PREFIX_RE.test(candidate)) {
    return parseSafeFileUri(candidate) ? joined : undefined;
  }

  const pathCandidate = selectedPathCandidate(joined);
  if ((pathCandidate.startsWith("/") && !pathCandidate.startsWith("//")) || pathCandidate.startsWith("~/")) {
    // Reject adjacent separate paths like "/etc/hosts\n/etc/passwd" or short
    // unrelated lines like "/opt/foo\nbar".
    let acc = stripLeadingOpenWrappers(trimmedLines[0]!);
    for (let i = 1; i < trimmedLines.length; i += 1) {
      const next = trimmedLines[i]!;
      if (next.startsWith("/") || next.startsWith("~/")) return undefined;
      const prev = trimmedLines[i - 1]!;
      const prevLast = prev[prev.length - 1]!;
      const cleanNext = next.replace(/[),.;:!?]+$/u, "");
      if (isQuoteChar(prevLast)) return undefined;
      if (prevLast === ":" || PARTIAL_COLON_ANCHOR_END_RE.test(acc)) {
        if (!ANCHOR_TAIL_RE.test(cleanNext) || !COMPLETE_COLON_ANCHOR_END_RE.test(acc + cleanNext)) return undefined;
      }
      if (!HARD_WRAP_STRICT_JOINER_CHARS.has(prevLast) && prevLast !== "." && prev.length < 40) {
        return undefined;
      }
      if (hasCompleteKnownPathExtension(acc, next, cleanNext, false)) {
        return undefined;
      }
      acc += next;
    }
    return pathCandidate.startsWith("~/")
      ? (parseHomePathCandidate(pathCandidate, "/home/user") ? joined : undefined)
      : (parseSafeUnixPathCandidate(pathCandidate) ? joined : undefined);
  }

  return undefined;
}

/**
 * Resolves a terminal selection into a single safe HTTP(S) URL when the
 * selection contains one standalone URL (including TUI hard-wrapped URLs).
 */
export function resolveSingleSelectedUrl(selectedText: string): string | undefined {
  const unwrapped = unwrapHardWrappedLinkSelection(selectedText);
  const candidate = unwrapSelectedCandidate(unwrapped ?? selectedText);
  return candidate ? parseSafeHttpUrl(candidate) : undefined;
}

/**
 * Resolves a terminal selection into either a safe HTTP(S) URL or (when
 * file links are enabled) a previewable Unix path / `file://` URI, including
 * TUI hard-wrapped multi-line selections.
 */
export function resolveSingleSelectedLink(
  selectedText: string,
  options?: LinkResolveOptions,
): Readonly<{ url: string; raw: string; copyText: string; kind: "url" | "file"; file?: FileLinkTarget; relative?: true; home?: true; relativeText?: string }> | undefined {
  const unwrapped = unwrapHardWrappedLinkSelection(selectedText);
  const candidate = unwrapSelectedCandidate(unwrapped ?? selectedText);
  if (!candidate) return undefined;
  const safeHttp = parseSafeHttpUrl(candidate);
  if (safeHttp) {
    return Object.freeze({ url: safeHttp, raw: safeHttp, copyText: safeHttp, kind: "url" as const });
  }
  if (!hasFileLinkDestination(options)) return undefined;
  let relative = false;
  const pathCandidate = selectedPathCandidate(unwrapped ?? selectedText);
  let file = FILE_SCHEME_PREFIX_RE.test(candidate)
    ? parseSafeFileUri(candidate)
    : parseSafeUnixPathCandidate(pathCandidate);
  let home = false;
  if (!file && options?.realm && REALM_NAME_RE.test(options.realm)) {
    const hasFileBrowser = Boolean(options.fileBrowserRealms?.includes(options.realm));
    if (hasFileBrowser) {
      file = parseHomePathCandidate(pathCandidate, options.homeDir);
      if (file) home = true;
    }
    if (
      !file
      && options.panePath
      && (hasFileBrowser || isNotesDirPath(normalizeAbsoluteDirPath(options.panePath), options.realm, options))
    ) {
      const rel = parseRelativePathCandidate(pathCandidate, options.panePath);
      if (rel) {
        if (!hasFileBrowser) {
          const classified = classifyNotesPath(rel.path, options.realm, options);
          if (classified.kind === "note" || classified.kind === "noteAsset") {
            file = rel;
            relative = true;
          }
        } else {
          file = rel;
          relative = true;
        }
      }
    }
  }
  if (!file) return undefined;
  const dest = resolveFileDestination(restoreQuotedSpaces(file), options);
  if (!dest) return undefined;
  return Object.freeze({
    url: dest.url,
    raw: formatFileLinkLabel(dest.file),
    copyText: dest.file.path,
    kind: "file" as const,
    file: dest.file,
    ...(relative ? { relative: true as const, relativeText: pathCandidate } : {}),
    ...(home ? { relative: true as const, home: true as const } : {}),
  });
}

export type LinkHoverCacheKey = Readonly<{
  surface: "terminal" | "reader" | "select";
  row: number;
  col: number;
  bufferVersion: number;
  bufferType: "normal" | "alternate" | "frozen";
  evictionOffset: number;
  scrollTop: number;
  viewportY: number;
  cols: number;
  rows: number;
  generation: number;
  selectEpoch: number;
  foldRevision: number;
  oscRangeKey: string;
  optionsKey: string;
}>;

export function linkHoverCacheKeyEqual(a: LinkHoverCacheKey, b: LinkHoverCacheKey): boolean {
  return a.surface === b.surface
    && a.row === b.row
    && a.col === b.col
    && a.bufferVersion === b.bufferVersion
    && a.bufferType === b.bufferType
    && a.evictionOffset === b.evictionOffset
    && a.scrollTop === b.scrollTop
    && a.viewportY === b.viewportY
    && a.cols === b.cols
    && a.rows === b.rows
    && a.generation === b.generation
    && a.selectEpoch === b.selectEpoch
    && a.foldRevision === b.foldRevision
    && a.oscRangeKey === b.oscRangeKey
    && a.optionsKey === b.optionsKey;
}

/**
 * Single-entry cache for modifier-hover link resolution. Reuses the last
 * resolved cell result (hit or miss) across repeated mousemoves over the same
 * unchanged cell, and invalidates whenever cell coordinates, terminal buffer
 * version, scroll position, geometry, fold projection, OSC range, or link
 * resolution context changes.
 */
export class LinkHoverCellCache<T> {
  private lastKey?: LinkHoverCacheKey;
  private lastValue?: T;
  private hasEntry = false;

  get(key: LinkHoverCacheKey): Readonly<{ hit: true; value: T }> | Readonly<{ hit: false }> {
    if (this.hasEntry && this.lastKey && linkHoverCacheKeyEqual(this.lastKey, key)) {
      return Object.freeze({ hit: true as const, value: this.lastValue as T });
    }
    return Object.freeze({ hit: false as const });
  }

  set(key: LinkHoverCacheKey, value: T): T {
    this.lastKey = key;
    this.lastValue = value;
    this.hasEntry = true;
    return value;
  }

  invalidate(): void {
    this.lastKey = undefined;
    this.lastValue = undefined;
    this.hasEntry = false;
  }
}
