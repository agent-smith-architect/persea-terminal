import { NOTE_ASSET_NAME_RE, NOTE_NAME_RE } from "./notes_api";

const REALM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const UNSAFE_PATH_CHARS_RE = /[\u0000-\u001f\u007f\\]/;

export type NotesLinkContext = Readonly<{
  notesRoot?: string;
  noteRealms?: readonly string[];
}>;

export type RestrictedNotesReason = "internal" | "cross_realm" | "notes_disabled";

export type ClassifiedLocalTarget =
  | Readonly<{ kind: "note"; realm: string; name: string }>
  | Readonly<{ kind: "noteAsset"; realm: string; name: string }>
  | Readonly<{ kind: "restricted"; reason: RestrictedNotesReason }>
  | Readonly<{ kind: "file" }>;

export type NoteTargetActivation =
  | Readonly<{ kind: "note"; realm: string; name: string; path: string; line?: number; endLine?: number }>
  | Readonly<{ kind: "noteAsset"; realm: string; name: string; path: string }>;

/**
 * Matches `internal/proto/notes.go:ValidNoteName`: flat ASCII Markdown filename
 * up to 80 chars before `.md` with no `..` sequence.
 */
export function isValidNoteName(name: string): boolean {
  return NOTE_NAME_RE.test(name) && !name.includes("..");
}

/**
 * Validates and normalizes an advertised absolute Notes root directory
 * (e.g. `/var/lib/persea-terminal-notes`). Rejects `/`, relative paths,
 * dot segments, control characters, backslashes, and whitespace.
 */
export function normalizeNotesRoot(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.length < 2) return undefined;
  if (UNSAFE_PATH_CHARS_RE.test(trimmed) || /\s/.test(trimmed)) return undefined;
  const cleaned = trimmed.replace(/\/+$/, "");
  if (!cleaned.startsWith("/") || cleaned.length < 2 || cleaned.includes("//")) return undefined;
  const parts = cleaned.slice(1).split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return undefined;
  return cleaned;
}

function canonicalizePosixPath(absPath: string): string {
  const out: string[] = [];
  for (const seg of absPath.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(seg);
  }
  return `/${out.join("/")}`;
}

function hasDotSegment(absPath: string): boolean {
  return absPath.split("/").some((seg) => seg === "." || seg === "..");
}

function isUnderRoot(candidate: string, cleanRoot: string): boolean {
  return candidate === cleanRoot || candidate.startsWith(`${cleanRoot}/`);
}

/**
 * Classifies an absolute filesystem path against the configured Notes root.
 *
 * Security invariants:
 * - Strict directory-boundary match (`<notesRoot>/<realm>/...`): sibling
 *   prefix collisions like `<notesRoot>-backup/...` stay ordinary files.
 * - Any path that touches `<notesRoot>` (raw or canonicalized) NEVER falls
 *   through as `{ kind: "file" }`; invalid names, `.titles.json`, `.trash/...`,
 *   subdirectories, traversal segments, disabled realms, and cross-realm paths
 *   return `{ kind: "restricted" }` so neither `/api/files/*` nor an external
 *   preview URL is ever queried for Notes store paths.
 */
export function classifyNotesPath(
  absPath: string,
  expectedRealm: string | undefined,
  ctx?: NotesLinkContext,
): ClassifiedLocalTarget {
  const cleanRoot = normalizeNotesRoot(ctx?.notesRoot);
  if (!cleanRoot) return Object.freeze({ kind: "file" as const });
  if (!absPath || !absPath.startsWith("/")) {
    return Object.freeze({ kind: "file" as const });
  }

  const slashNormalized = absPath.replace(/\\/g, "/");
  const rawUnder = isUnderRoot(absPath, cleanRoot) || isUnderRoot(slashNormalized, cleanRoot);
  const canonical = canonicalizePosixPath(slashNormalized);
  const canonUnder = isUnderRoot(canonical, cleanRoot);
  if (!rawUnder && !canonUnder) {
    return Object.freeze({ kind: "file" as const });
  }

  // Fail closed on unsafe characters (control chars, backslashes), traversal
  // segments, redundant slashes, trailing slashes, or the notes root itself.
  if (
    UNSAFE_PATH_CHARS_RE.test(absPath)
    || !isUnderRoot(absPath, cleanRoot)
    || absPath === cleanRoot
    || absPath.endsWith("/")
    || absPath.includes("//")
    || hasDotSegment(absPath)
  ) {
    return Object.freeze({ kind: "restricted" as const, reason: "internal" as const });
  }

  const rel = absPath.slice(cleanRoot.length + 1);
  const parts = rel.split("/");
  const realm = parts[0] ?? "";
  if (!REALM_NAME_RE.test(realm)) {
    return Object.freeze({ kind: "restricted" as const, reason: "internal" as const });
  }

  let matched:
    | Readonly<{ kind: "note"; name: string }>
    | Readonly<{ kind: "noteAsset"; name: string }>
    | undefined;
  if (parts.length === 2 && isValidNoteName(parts[1]!)) {
    matched = Object.freeze({ kind: "note" as const, name: parts[1]! });
  } else if (parts.length === 3 && parts[1] === "assets" && NOTE_ASSET_NAME_RE.test(parts[2]!)) {
    matched = Object.freeze({ kind: "noteAsset" as const, name: parts[2]! });
  }
  if (!matched) {
    return Object.freeze({ kind: "restricted" as const, reason: "internal" as const });
  }

  if (expectedRealm !== undefined && realm !== expectedRealm) {
    return Object.freeze({ kind: "restricted" as const, reason: "cross_realm" as const });
  }

  if (!ctx?.noteRealms?.includes(realm)) {
    return Object.freeze({ kind: "restricted" as const, reason: "notes_disabled" as const });
  }

  return matched.kind === "note"
    ? Object.freeze({ kind: "note" as const, realm, name: matched.name })
    : Object.freeze({ kind: "noteAsset" as const, realm, name: matched.name });
}

/**
 * Reports whether `dirPath` is the active realm's Notes directory
 * (`<notesRoot>/<realm>`) or its `assets` subdirectory, used to allow
 * relative-path recognition inside Notes directories on Notes-only realms.
 */
export function isNotesDirPath(
  dirPath: string | undefined,
  realm: string | undefined,
  ctx?: NotesLinkContext,
): boolean {
  if (!dirPath || !realm || !REALM_NAME_RE.test(realm)) return false;
  if (!ctx?.noteRealms?.includes(realm)) return false;
  const cleanRoot = normalizeNotesRoot(ctx.notesRoot);
  if (!cleanRoot) return false;
  const cleaned = dirPath.replace(/\/+$/, "");
  const realmDir = `${cleanRoot}/${realm}`;
  return cleaned === realmDir || cleaned === `${realmDir}/assets`;
}

export function restrictedNotesMessage(reason: RestrictedNotesReason): string {
  switch (reason) {
    case "cross_realm":
      return "Notes from another realm cannot be opened automatically — switch realm in Notes instead.";
    case "notes_disabled":
      return "Notes is not enabled for this realm.";
    case "internal":
    default:
      return "Internal Notes files cannot be opened.";
  }
}

export type LineSelectionOffsets = Readonly<{
  start: number;
  end: number;
  clampedLine: number;
  clampedEndLine: number;
  totalLines: number;
  exceeded: boolean;
}>;

/**
 * Computes UTF-16 character offsets in normalized (`\n`) editor text for a
 * 1-based inclusive line or line range `[line, endLine]`.
 */
export function computeLineSelectionOffsets(
  text: string,
  line: number,
  endLine?: number,
): LineSelectionOffsets {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const totalLines = lines.length;
  const reqStart = Number.isSafeInteger(line) && line >= 1 ? line : 1;
  const reqEnd = endLine !== undefined && Number.isSafeInteger(endLine) && endLine >= reqStart ? endLine : reqStart;
  const exceeded = reqStart > totalLines;
  const clampedLine = Math.max(1, Math.min(reqStart, totalLines));
  const clampedEndLine = Math.max(clampedLine, Math.min(reqEnd, totalLines));

  let start = 0;
  for (let i = 0; i < clampedLine - 1; i += 1) {
    start += lines[i]!.length + 1;
  }
  let end = start;
  for (let i = clampedLine - 1; i < clampedEndLine; i += 1) {
    end += lines[i]!.length;
    if (i < clampedEndLine - 1) end += 1;
  }
  return Object.freeze({
    start,
    end,
    clampedLine,
    clampedEndLine,
    totalLines,
    exceeded,
  });
}

const MD_LINE_HASH_RE = /^#L([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?$/i;
const MD_COLON_LINE_RE = /^(.*?):([1-9]\d{0,6})(?:-([1-9]\d{0,6}))?$/;
const MD_FILENAME_LINE_HREF_RE = /^(?:[^\s/\\:?#]+\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,10}:[1-9]\d{0,6}(?:-[1-9]\d{0,6})?$/;

export type ResolvedMarkdownHref = Readonly<{
  /** Canonicalized POSIX path for ordinary repository navigation. */
  path: string;
  /** Decoded, unnormalized POSIX path preserving traversal segments for strict Notes classification. */
  rawPath: string;
  line?: number;
  endLine?: number;
}>;

/**
 * Resolves a Markdown link href (relative or absolute POSIX path, with optional
 * `#Lstart[-Lend]` or `:line[-end]` anchor) against `currentFilePath`.
 * Preserves `rawPath` (only stripping a single benign leading `./` on relative
 * hrefs) so `classifyNotesPath(resolved.rawPath, ...)` refuses encoded or raw
 * traversal segments (e.g. `.trash/%2e%2e/b.md` or `<root>/other/%2e%2e/local/a.md`)
 * fail-closed while keeping legitimate relative repo navigation intact.
 */
export function resolveMarkdownLocalHref(
  currentFilePath: string,
  rawHref: string,
): ResolvedMarkdownHref | undefined {
  const href = rawHref.trim();
  if (!href || href.length > 1024) return undefined;
  if (/[\u0000-\u0020\u007f\\]/.test(href)) return undefined;
  if (href.startsWith("//") || href.startsWith("#")) return undefined;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) && !MD_FILENAME_LINE_HREF_RE.test(href)) {
    return undefined;
  }

  let pathPart = href;
  let line: number | undefined;
  let endLine: number | undefined;
  const hashIdx = pathPart.indexOf("#");
  if (hashIdx >= 0) {
    const hashMatch = MD_LINE_HASH_RE.exec(pathPart.slice(hashIdx));
    if (hashMatch) {
      const start = Number(hashMatch[1]);
      const finish = hashMatch[2] ? Number(hashMatch[2]) : start;
      if (Number.isSafeInteger(start) && Number.isSafeInteger(finish) && start >= 1) {
        line = start;
        endLine = Math.max(start, finish);
      }
    }
    pathPart = pathPart.slice(0, hashIdx);
  }
  const queryIdx = pathPart.indexOf("?");
  if (queryIdx >= 0) {
    pathPart = pathPart.slice(0, queryIdx);
  }
  if (!pathPart) return undefined;

  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return undefined;
  }
  if (/[\u0000\r\n\\]/.test(decoded)) return undefined;

  if (line === undefined) {
    const colonMatch = MD_COLON_LINE_RE.exec(decoded);
    if (colonMatch && colonMatch[1]) {
      const start = Number(colonMatch[2]);
      const finish = colonMatch[3] ? Number(colonMatch[3]) : start;
      if (Number.isSafeInteger(start) && Number.isSafeInteger(finish) && start >= 1) {
        decoded = colonMatch[1];
        line = start;
        endLine = Math.max(start, finish);
      }
    }
  }

  const baseDir = currentFilePath.includes("/")
    ? currentFilePath.slice(0, currentFilePath.lastIndexOf("/")) || "/"
    : "/";
  const relClean = !decoded.startsWith("/") && decoded.startsWith("./")
    ? decoded.slice(2)
    : decoded;
  const rawPath = decoded.startsWith("/")
    ? decoded
    : `${baseDir === "/" ? "" : baseDir}/${relClean}`;
  const normalized = canonicalizePosixPath(rawPath);
  return Object.freeze({
    path: normalized,
    rawPath,
    ...(line !== undefined ? { line, ...(endLine !== undefined && endLine > line ? { endLine } : {}) } : {}),
  });
}
