/**
 * Durable Host Review API client, exact UTF-8 byte-span mapper, and agent
 * handoff formatter for Persea Terminal's Review System v2.
 *
 * Keeps source-bound edit suggestions cryptographically tied to exact UTF-8
 * byte intervals of the complete original file (never guessing byte offsets
 * from rendered DOM text), while gracefully supporting local-only mode when
 * a realm has not opted into broker-owned review storage.
 */

import { boundedFetch } from "./bounded_fetch";
import { csrfTokenOrRefresh } from "./csrf_refresh";
import {
  formatReviewNotesMarkdown,
  type ResolvedAnchor,
  type ReviewAnchor,
  type ReviewNote,
} from "./file_review_notes";

export type HostReviewActor = Readonly<{
  actor_type: "operator" | "agent";
  actor_id: string;
  display_name?: string;
}>;

export type HostReviewSourceSpan = Readonly<{
  base_sha256: string;
  start_byte: number;
  end_byte: number;
  original_text: string;
  line_start: number;
  line_end: number;
  expected_after_sha256?: string;
}>;

export type HostReviewReply = Readonly<{
  id: string;
  author: HostReviewActor;
  body: string;
  created_at: string;
}>;

export type HostReviewDiskState =
  | "unchanged"
  | "applied_exact"
  | "likely_applied"
  | "file_changed"
  | "file_missing"
  | "";

export type HostReviewThread = Readonly<{
  id: string;
  kind: "comment" | "suggestion";
  status: "open" | "resolved";
  created_by: HostReviewActor;
  created_at: string;
  updated_at: string;
  resolved_at?: string;
  resolved_by?: HostReviewActor;
  anchor: Readonly<{
    kind: "quote" | "lines" | "file";
    exact?: string;
    prefix?: string;
    suffix?: string;
    start_line?: number;
    end_line?: number;
    section_heading?: string;
  }>;
  source_span?: HostReviewSourceSpan;
  comment: string;
  suggestion?: string;
  replies: readonly HostReviewReply[];
  disk_state?: HostReviewDiskState;
}>;

export type HostReviewDocument = Readonly<{
  schema_version: number;
  doc_key: string;
  canonical_path: string;
  display_path: string;
  realm?: string;
  revision: number;
  updated_at: string;
  threads: readonly HostReviewThread[];
}>;

export type HostReviewGetResponse = Readonly<{
  enabled: boolean;
  realm?: string;
  document?: HostReviewDocument;
  review_md_path?: string;
  review_md?: string;
  critic_md?: string;
  critic_reason?: string;
  current_sha256?: string;
}>;

export type HostReviewMutateResponse = Readonly<{
  replayed?: boolean;
  conflict?: boolean;
  error_code?: string;
  error?: string;
  thread_id?: string;
  document?: HostReviewDocument;
  review_md_path?: string;
  review_md?: string;
  imported_source_ids?: readonly string[];
  skipped_count?: number;
}>;

export type HostReviewGetResult =
  | Readonly<{ ok: true; data: HostReviewGetResponse }>
  | Readonly<{ ok: false; status: number; error: string }>;

export type RawSourceSpanExtraction = Readonly<{
  span: HostReviewSourceSpan;
  expandedToRawLines: boolean;
  label?: string;
}>;

export function toWireAnchor(a: ReviewAnchor): HostReviewThread["anchor"] {
  return Object.freeze({
    kind: a.kind,
    ...(a.exact !== undefined ? { exact: a.exact } : {}),
    ...(a.prefix !== undefined ? { prefix: a.prefix } : {}),
    ...(a.suffix !== undefined ? { suffix: a.suffix } : {}),
    ...(a.startLine !== undefined ? { start_line: a.startLine } : {}),
    ...(a.endLine !== undefined ? { end_line: a.endLine } : {}),
    ...(a.sectionHeading !== undefined ? { section_heading: a.sectionHeading } : {}),
  });
}

export function fromWireAnchor(a: HostReviewThread["anchor"]): ReviewAnchor {
  return Object.freeze({
    kind: a.kind,
    ...(a.exact !== undefined ? { exact: a.exact } : {}),
    ...(a.prefix !== undefined ? { prefix: a.prefix } : {}),
    ...(a.suffix !== undefined ? { suffix: a.suffix } : {}),
    ...(a.start_line !== undefined ? { startLine: a.start_line } : {}),
    ...(a.end_line !== undefined ? { endLine: a.end_line } : {}),
    ...(a.section_heading !== undefined ? { sectionHeading: a.section_heading } : {}),
  });
}

export function hostThreadToReviewNote(th: HostReviewThread): ReviewNote {
  return Object.freeze({
    id: th.id,
    kind: th.kind,
    anchor: fromWireAnchor(th.anchor),
    comment: th.comment,
    ...(th.kind === "suggestion" && th.suggestion !== undefined ? { suggestion: th.suggestion } : {}),
    createdAt: th.created_at,
    updatedAt: th.updated_at,
  });
}

export function newReviewOpId(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `op_${Date.now().toString(36)}_${hex}`;
}

// Pure-TS SHA-256 fallback (for non-secure contexts where crypto.subtle is absent).
function sha256FallbackBytes(data: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e! >>> 6) | (e! << 26)) ^ ((e! >>> 11) | (e! << 21)) ^ ((e! >>> 25) | (e! << 7));
      const ch = (e! & f!) ^ (~e! & g!);
      const temp1 = (h! + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = ((a! >>> 2) | (a! << 30)) ^ ((a! >>> 13) | (a! << 19)) ^ ((a! >>> 22) | (a! << 10));
      const maj = (a! & b!) ^ (a! & c!) ^ (b! & c!);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d! + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0]! + a!) >>> 0; H[1] = (H[1]! + b!) >>> 0;
    H[2] = (H[2]! + c!) >>> 0; H[3] = (H[3]! + d!) >>> 0;
    H[4] = (H[4]! + e!) >>> 0; H[5] = (H[5]! + f!) >>> 0;
    H[6] = (H[6]! + g!) >>> 0; H[7] = (H[7]! + h!) >>> 0;
  }
  return Array.from(H).map((x) => x.toString(16).padStart(8, "0")).join("");
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.digest === "function") {
    try {
      const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      // Fall through to pure-TS implementation.
    }
  }
  return sha256FallbackBytes(bytes);
}

export async function sha256HexUtf8(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

type RawLineBounds = Readonly<{
  lineNum: number;
  charStart: number;
  charEnd: number; // excludes trailing \r\n or \n
  fullEnd: number; // includes trailing line terminator
}>;

function indexRawLines(rawText: string): readonly RawLineBounds[] {
  const out: RawLineBounds[] = [];
  let lineNum = 1;
  let pos = 0;
  while (pos <= rawText.length) {
    const nl = rawText.indexOf("\n", pos);
    if (nl < 0) {
      const charEnd = rawText.endsWith("\r") && rawText.length > pos ? rawText.length - 1 : rawText.length;
      if (pos < rawText.length || out.length === 0) {
        out.push(Object.freeze({ lineNum, charStart: pos, charEnd, fullEnd: rawText.length }));
      }
      break;
    }
    const charEnd = nl > pos && rawText[nl - 1] === "\r" ? nl - 1 : nl;
    out.push(Object.freeze({ lineNum, charStart: pos, charEnd, fullEnd: nl + 1 }));
    lineNum += 1;
    pos = nl + 1;
    if (pos === rawText.length) break;
  }
  return out;
}

function utf8ByteOffset(text: string, charIndex: number): number {
  if (charIndex <= 0) return 0;
  return new TextEncoder().encode(text.slice(0, charIndex)).length;
}

function lineSpanForCharRange(lines: readonly RawLineBounds[], charStart: number, charEnd: number): Readonly<{ start: number; end: number }> {
  let start = 1;
  let end = 1;
  const effEnd = Math.max(charStart, charEnd - 1);
  for (const lb of lines) {
    if (charStart >= lb.charStart && charStart <= lb.fullEnd) start = lb.lineNum;
    if (effEnd >= lb.charStart && effEnd <= lb.fullEnd) end = lb.lineNum;
  }
  return { start, end: Math.max(start, end) };
}

function scoreContextMatch(rawText: string, idx: number, len: number, prefix?: string, suffix?: string): number {
  let score = 0;
  if (prefix) {
    const before = rawText.slice(Math.max(0, idx - prefix.length), idx);
    let i = before.length - 1;
    let j = prefix.length - 1;
    while (i >= 0 && j >= 0 && before.charCodeAt(i) === prefix.charCodeAt(j)) {
      score += 1;
      i -= 1;
      j -= 1;
    }
  }
  if (suffix) {
    const after = rawText.slice(idx + len, idx + len + suffix.length);
    let i = 0;
    while (i < after.length && i < suffix.length && after.charCodeAt(i) === suffix.charCodeAt(i)) {
      score += 1;
      i += 1;
    }
  }
  return score;
}

/**
 * Maps a UI selection anchor onto an exact UTF-8 byte interval `[start_byte, end_byte)`
 * in the complete raw source file.
 *
 * - For exact raw matches inside the source line window, binds directly to those bytes.
 * - For rendered Markdown selections crossing inline formatting (e.g. `**bold**`
 *   or `[link](url)`), cleanly expands to the exact raw Markdown source lines
 *   so suggestions always edit real source syntax explicitly.
 */
export function extractRawSourceSpan(
  rawText: string,
  anchor: ReviewAnchor,
  baseSha256: string,
  mode: "code" | "markdown" | "other",
  byteOffsetBase = 0,
  rawLineCharStart?: number,
): RawSourceSpanExtraction | undefined {
  if (!rawText || !baseSha256 || anchor.kind === "file") return undefined;
  const lines = indexRawLines(rawText);
  if (lines.length === 0) return undefined;

  const hasLineWindow = anchor.startLine !== undefined && anchor.startLine >= 1;
  const startLineIdx = hasLineWindow ? Math.max(0, Math.min(lines.length - 1, anchor.startLine! - 1)) : 0;
  const endLineIdx = hasLineWindow
    ? Math.max(startLineIdx, Math.min(lines.length - 1, (anchor.endLine ?? anchor.startLine!) - 1))
    : lines.length - 1;

  if (anchor.kind === "quote" && anchor.exact) {
    // Search STRICTLY within [startLineIdx, endLineIdx] when a line window is
    // known — never pad across adjacent paragraphs, so formatted Markdown on
    // line 1 (`**one** two`) cannot silently bind to literal `one two` on line 3.
    const winCharStart = lines[startLineIdx]!.charStart;
    const winCharEnd = lines[endLineIdx]!.fullEnd;
    const windowStr = rawText.slice(winCharStart, winCharEnd);

    const needles = [anchor.exact];
    if (anchor.exact.includes("\n") && rawText.includes("\r\n")) {
      needles.push(anchor.exact.replace(/\n/g, "\r\n"));
    }

    // 1. Exact DOM-captured character offset in literal code/text views.
    if (mode === "code" && hasLineWindow && rawLineCharStart !== undefined && rawLineCharStart >= 0) {
      const exactCs = lines[startLineIdx]!.charStart + rawLineCharStart;
      for (const needle of needles) {
        if (exactCs + needle.length <= rawText.length && rawText.slice(exactCs, exactCs + needle.length) === needle) {
          const ce = exactCs + needle.length;
          const ls = lineSpanForCharRange(lines, exactCs, ce);
          return Object.freeze({
            span: Object.freeze({
              base_sha256: baseSha256,
              start_byte: byteOffsetBase + utf8ByteOffset(rawText, exactCs),
              end_byte: byteOffsetBase + utf8ByteOffset(rawText, ce),
              original_text: rawText.slice(exactCs, ce),
              line_start: ls.start,
              line_end: ls.end,
            }),
            expandedToRawLines: false,
          });
        }
      }
    }

    // 2. For rendered Markdown, if the source line window contains inline Markdown
    //    formatting syntax (e.g. `**one** two and one two`), never substring-match
    //    rendered plain text against raw Markdown (which could bind to a later
    //    literal occurrence on the same line); expand cleanly to the raw lines!
    const rawHasInlineMarkdownSyntax = mode === "markdown" && /[*_`\[\]<>~\\]/.test(windowStr);
    if (!rawHasInlineMarkdownSyntax && (mode !== "markdown" || hasLineWindow)) {
      for (const needle of needles) {
        const hits: number[] = [];
        let from = 0;
        while (from <= windowStr.length - needle.length) {
          const idx = windowStr.indexOf(needle, from);
          if (idx < 0) break;
          hits.push(winCharStart + idx);
          from = idx + 1;
          if (hits.length >= 64) break;
        }
        if (hits.length === 1) {
          const cs = hits[0]!;
          const ce = cs + needle.length;
          const ls = lineSpanForCharRange(lines, cs, ce);
          return Object.freeze({
            span: Object.freeze({
              base_sha256: baseSha256,
              start_byte: byteOffsetBase + utf8ByteOffset(rawText, cs),
              end_byte: byteOffsetBase + utf8ByteOffset(rawText, ce),
              original_text: rawText.slice(cs, ce),
              line_start: ls.start,
              line_end: ls.end,
            }),
            expandedToRawLines: false,
          });
        }
        if (hits.length > 1) {
          let bestIdx = -1;
          let bestScore = -1;
          let tied = false;
          for (const h of hits) {
            const sc = scoreContextMatch(rawText, h, needle.length, anchor.prefix, anchor.suffix);
            if (sc > bestScore) {
              bestScore = sc;
              bestIdx = h;
              tied = false;
            } else if (sc === bestScore) {
              tied = true;
            }
          }
          if (bestIdx >= 0 && !tied && bestScore > 0) {
            const cs = bestIdx;
            const ce = cs + needle.length;
            const ls = lineSpanForCharRange(lines, cs, ce);
            return Object.freeze({
              span: Object.freeze({
                base_sha256: baseSha256,
                start_byte: byteOffsetBase + utf8ByteOffset(rawText, cs),
                end_byte: byteOffsetBase + utf8ByteOffset(rawText, ce),
                original_text: rawText.slice(cs, ce),
                line_start: ls.start,
                line_end: ls.end,
              }),
              expandedToRawLines: false,
            });
          }
        }
      }
    }

    // Rendered Markdown selection crossing inline formatting: expand cleanly to raw lines.
    if (mode === "markdown" && hasLineWindow) {
      const cs = lines[startLineIdx]!.charStart;
      const ce = lines[endLineIdx]!.charEnd;
      if (ce > cs && ce - cs <= 3800) {
        const lStart = lines[startLineIdx]!.lineNum;
        const lEnd = lines[endLineIdx]!.lineNum;
        const label = lEnd > lStart
          ? `Editing raw Markdown lines L${lStart}\u2013L${lEnd}`
          : `Editing raw Markdown line L${lStart}`;
        return Object.freeze({
          span: Object.freeze({
            base_sha256: baseSha256,
            start_byte: byteOffsetBase + utf8ByteOffset(rawText, cs),
            end_byte: byteOffsetBase + utf8ByteOffset(rawText, ce),
            original_text: rawText.slice(cs, ce),
            line_start: lStart,
            line_end: lEnd,
          }),
          expandedToRawLines: true,
          label,
        });
      }
    }
    return undefined;
  }

  if (anchor.kind === "lines" && hasLineWindow) {
    const cs = lines[startLineIdx]!.charStart;
    const ce = lines[endLineIdx]!.charEnd;
    if (ce > cs && ce - cs <= 3800) {
      const lStart = lines[startLineIdx]!.lineNum;
      const lEnd = lines[endLineIdx]!.lineNum;
      return Object.freeze({
        span: Object.freeze({
          base_sha256: baseSha256,
          start_byte: byteOffsetBase + utf8ByteOffset(rawText, cs),
          end_byte: byteOffsetBase + utf8ByteOffset(rawText, ce),
          original_text: rawText.slice(cs, ce),
          line_start: lStart,
          line_end: lEnd,
        }),
        expandedToRawLines: true,
        label: lEnd > lStart ? `Lines L${lStart}\u2013L${lEnd}` : `Line L${lStart}`,
      });
    }
  }
  return undefined;
}

export function formatDiskStateBadge(state: HostReviewDiskState | undefined): Readonly<{ label: string; tone: "ok" | "warn" }> | undefined {
  switch (state) {
    case "applied_exact":
      return Object.freeze({ label: "Matches disk", tone: "ok" as const });
    case "likely_applied":
      return Object.freeze({ label: "Likely on disk", tone: "ok" as const });
    case "file_changed":
      return Object.freeze({ label: "File changed", tone: "warn" as const });
    case "file_missing":
      return Object.freeze({ label: "File missing", tone: "warn" as const });
    default:
      return undefined;
  }
}

export function formatActorDisplay(actor: HostReviewActor): string {
  if (actor.actor_type === "agent") {
    if (actor.display_name && actor.actor_id) return `${actor.display_name} (${actor.actor_id})`;
    return actor.actor_id || actor.display_name || "Agent";
  }
  if (actor.display_name && actor.actor_id) return `${actor.display_name} (${actor.actor_id})`;
  return actor.display_name || "Operator";
}

export function shellSingleQuote(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function safeCodeSpan(text: string): string {
  const runs = text.match(/`+/g);
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 0;
  const fence = "`".repeat(maxRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") || text.startsWith(" ") || text.endsWith(" ") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function safeFence(text: string): string {
  const runs = text.match(/`{3,}/g);
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 2;
  return "`".repeat(maxRun + 1);
}

export function formatAgentHandoffMarkdown(
  filePath: string,
  realm: string,
  threads: readonly HostReviewThread[],
  opts?: Readonly<{
    reviewMdPath?: string;
    resolvedMap?: ReadonlyMap<string, ResolvedAnchor>;
    singleThreadId?: string;
  }>,
): string {
  const chosen = opts?.singleThreadId
    ? threads.filter((t) => t.id === opts.singleThreadId)
    : threads.filter((t) => t.status !== "resolved");
  const list = chosen.length > 0 ? chosen : threads;
  if (list.length === 0) return "";

  const quotedPath = shellSingleQuote(filePath);
  const quotedRealm = shellSingleQuote(realm);
  const header: string[] = [
    `Please review and address feedback on ${safeCodeSpan(filePath)}:`,
    `- **Editable source file:** ${safeCodeSpan(filePath)}`,
    `- **Inspect full review:** ${safeCodeSpan(`persea-terminal agent review show --realm ${quotedRealm} --path ${quotedPath}`)}`,
  ];
  if (list.length === 1) {
    const id = list[0]!.id;
    header.push(
      `- **Reply / resolve:** ${safeCodeSpan(`persea-terminal agent review reply --realm ${quotedRealm} --path ${quotedPath} --thread ${shellSingleQuote(id)} --body '...'`)} / ${safeCodeSpan(`persea-terminal agent review resolve --realm ${quotedRealm} --path ${quotedPath} --thread ${shellSingleQuote(id)}`)}`,
    );
  } else {
    header.push(
      `- **Reply / resolve:** ${safeCodeSpan(`persea-terminal agent review reply --realm ${quotedRealm} --path ${quotedPath} --thread <id> --body '...'`)} / ${safeCodeSpan(`persea-terminal agent review resolve --realm ${quotedRealm} --path ${quotedPath} --thread <id>`)}`,
    );
  }
  if (opts?.reviewMdPath) {
    header.push(`- **Generated summary (read-only):** ${safeCodeSpan(opts.reviewMdPath)}`);
  }

  // Render full v2 thread fidelity: source_span original_text (including line-range
  // suggestions where anchor.exact is absent), explicit deletions, status/disk_state, and replies.
  const sections: string[] = [];
  for (const th of list) {
    const locParts: string[] = [];
    const ls = th.source_span?.line_start ?? th.anchor.start_line;
    const le = th.source_span?.line_end ?? th.anchor.end_line ?? ls;
    if (ls !== undefined && ls >= 1) {
      locParts.push(le && le > ls ? `\`L${ls}-L${le}\`` : `\`L${ls}\``);
    }
    if (th.anchor.section_heading) {
      locParts.push(`(\u00a7 ${safeCodeSpan(th.anchor.section_heading)})`);
    }
    const meta = [th.kind, th.status, ...(th.disk_state && th.disk_state !== "unchanged" ? [th.disk_state] : [])].join(" \u00b7 ");
    const locSuffix = locParts.length > 0 ? ` ${locParts.join(" ")}` : "";
    const lines: string[] = [`- **[${th.id}]** (${meta})${locSuffix}`];

    const orig = th.source_span?.original_text ?? th.anchor.exact;
    if (th.kind === "suggestion" && th.suggestion !== undefined && orig !== undefined) {
      const sug = th.suggestion;
      const hasDelim = (s: string) => s.includes("~>") || s.includes("{~~") || s.includes("~~}") || s.includes("{--") || s.includes("--}");
      if (sug === "") {
        if (!orig.includes("\n") && !hasDelim(orig)) {
          lines.push(`  > Suggested deletion: ${safeCodeSpan(`{--${orig}--}`)}`);
        } else {
          const f = safeFence(orig);
          lines.push("  Suggested deletion:", `  ${f}text`, ...orig.split("\n").map((l) => `  ${l}`), `  ${f}`);
        }
      } else if (!orig.includes("\n") && !sug.includes("\n") && !hasDelim(orig) && !hasDelim(sug)) {
        lines.push(`  > Suggested edit: ${safeCodeSpan(`{~~${orig}~>${sug}~~}`)}`);
      } else {
        const f = safeFence(`${orig}\n${sug}`);
        lines.push(
          "  Original:",
          `  ${f}text`,
          ...orig.split("\n").map((l) => `  ${l}`),
          `  ${f}`,
          "  Suggested replacement:",
          `  ${f}text`,
          ...sug.split("\n").map((l) => `  ${l}`),
          `  ${f}`,
        );
      }
    } else if (orig) {
      if (!orig.includes("\n") && orig.length <= 220) {
        lines.push(`  > ${safeCodeSpan(orig)}`);
      } else {
        const f = safeFence(orig);
        lines.push(`  ${f}text`, ...orig.split("\n").map((l) => `  ${l}`), `  ${f}`);
      }
    }
    if (th.comment.trim()) {
      const cLines = th.comment.trim().split("\n");
      lines.push(`  Comment: ${cLines[0]}`);
      for (let i = 1; i < cLines.length; i++) lines.push(`  ${cLines[i]}`);
    }
    if (th.replies.length > 0) {
      lines.push("  Replies:");
      for (const rep of th.replies) {
        lines.push(`  - ${formatActorDisplay(rep.author)}: ${rep.body.trim()}`);
      }
    }
    sections.push(lines.join("\n"));
  }
  return `${header.join("\n")}\n\nReview comments for ${safeCodeSpan(filePath)}:\n\n${sections.join("\n\n")}`;
}

// Keep reference used for backward compatibility exports if needed.
export { formatReviewNotesMarkdown };

export type HostMutateResult = Readonly<{
  ok: boolean;
  status: number;
  data?: HostReviewMutateResponse;
  error?: string;
}>;

export class HostReviewClient {
  constructor(
    private readonly fetchImpl: typeof boundedFetch = boundedFetch,
    private readonly win: Window = window,
  ) {}

  async getDoc(
    realm: string,
    filePath: string,
    opts?: Readonly<{ critic?: boolean; signal?: AbortSignal }>,
  ): Promise<HostReviewGetResult> {
    const q = new URLSearchParams({ realm, path: filePath });
    if (opts?.critic) q.set("critic", "1");
    try {
      const resp = await this.fetchImpl(`/api/files/reviews?${q.toString()}`, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
      if (!resp.ok) {
        let msg = `HTTP ${resp.status}`;
        try {
          const errJson = (await resp.json()) as { error?: string };
          if (errJson?.error) msg = errJson.error;
        } catch { /* ignore */ }
        return Object.freeze({ ok: false as const, status: resp.status, error: msg });
      }
      const data = (await resp.json()) as HostReviewGetResponse;
      return Object.freeze({ ok: true as const, data });
    } catch (err) {
      return Object.freeze({
        ok: false as const,
        status: 0,
        error: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async mutate(
    payload: Readonly<Record<string, unknown>>,
    expectedRevision?: number,
    signal?: AbortSignal,
  ): Promise<HostMutateResult> {
    let csrf = "";
    try {
      csrf = await csrfTokenOrRefresh(
        signal,
        (input, init) => this.fetchImpl(input, init),
        () => this.win.document?.cookie ?? "",
      );
    } catch {
      return Object.freeze({ ok: false, status: 0, error: "CSRF token unavailable" });
    }
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Persea-CSRF": csrf,
    };
    if (expectedRevision !== undefined) {
      headers["If-Match"] = `"rev-${expectedRevision}"`;
    }
    try {
      const resp = await this.fetchImpl("/api/files/reviews/mutate", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers,
        body: JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      });
      let data: HostReviewMutateResponse | undefined;
      try {
        data = (await resp.json()) as HostReviewMutateResponse;
      } catch {
        data = undefined;
      }
      if (!resp.ok) {
        return Object.freeze({
          ok: false,
          status: resp.status,
          ...(data ? { data } : {}),
          error: data?.error || `HTTP ${resp.status}`,
        });
      }
      return Object.freeze({
        ok: true,
        status: resp.status,
        ...(data ? { data } : {}),
      });
    } catch (err) {
      return Object.freeze({
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : "Network error",
      });
    }
  }
}
