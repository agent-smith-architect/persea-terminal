/**
 * Produces pasteable text without ever manufacturing an Enter. Ordering is
 * intentional: carriage returns are made visible to the trailing-newline rule,
 * hostile controls (including ESC) are removed, and only then are terminal
 * newlines discarded.
 */
export function normalizeComposedText(value: string): string {
  return value
    .replace(/\r\n?|\n/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/\n+$/g, "");
}

function needsSeparator(left: string, right: string): boolean {
  if (!left || !right || /[\s\p{Ps}\p{Pi}—/\\'-]$/u.test(left)
    || /^[\s\p{Pe}\p{Pf}.,;:!?…。，、！？：；—/\\'-]/u.test(right)) return false;
  // A straight quote has no Unicode open/close category. Use the
  // character outside the quote to distinguish its inner edge.
  if (/(?:^|[\s\p{Ps}])"$/u.test(left) || /^"(?:$|[\s\p{Pe}.,;:!?])/u.test(right)) return false;
  const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}。，、！？：；]/u;
  return !unspaced.test(left.match(/.$/u)![0]) && !unspaced.test(right.match(/^./u)![0]);
}

// Only coalesce isolated sentence endings. Runs, mixed punctuation and
// decimal points carry their own meaning on either side of the edit.
function duplicateEnding(left: string, right: string): boolean {
  const mark = right[0];
  return !!mark && ".?!。！？".includes(mark) && left.endsWith(mark)
    && !/[.?!。！？…,;:，；：]/.test(left.at(-2) ?? "")
    && !/[.?!。！？…,;:，；：]/.test(right[1] ?? "")
    && !(mark === "." && /\d/.test(right[1] ?? ""));
}

const delimiters = ["**", "__", "~~", "*", "_", "`"];

function closesMarkdown(left: string, right: string): boolean {
  const mark = delimiters.find(m => right.startsWith(m));
  if (!mark) return false;
  if ((mark === "_" || mark === "__") && new RegExp(`^${mark}[\\p{L}\\p{N}]`, "u").test(right)) return false;
  let line = left.slice(left.lastIndexOf("\n") + 1)
    .replace(/^(?:[ \t]*>[ \t]*|(?:[ \t]*(?:[*+-]|\d+[.)])[ \t]+))+/, "");
  if (mark !== "`") line = line.replace(/(`+)(?:(?!\1).)+?\1/g, "");
  line = line.replace(/\\./g, "");
  if (mark !== "`") {
    line = line.replace(/(\s)(?:\*\*?|__?|~~)(?=\s|$)/g, "$1");
  }
  if (mark === "_" || mark === "__") {
    line = line.replace(/([\p{L}\p{N}])__?(?=[\p{L}\p{N}])/gu, "$1");
  }
  return line.split(mark).length % 2 === 0;
}

export function planDictationInsertion(existing: string, start: number, end: number, transcript: string) {
  let text = normalizeComposedText(transcript).trim();
  if (!text || start < 0 || end < start || end > existing.length) return;
  const left = existing.slice(0, start);
  const right = existing.slice(end);
  // A selected Markdown span owns its delimiters. Separating them
  // from the replacement changes the Markdown grammar.
  if (delimiters.some(mark => left.endsWith(mark) && right.startsWith(mark))) {
    return { replacement: text, next: left + text + right, caret: start + text.length };
  }
  // Coalescing a lone mark must never turn a replacement into a deletion.
  const canCoalesce = start === end || text.length > 1;
  if (canCoalesce && duplicateEnding(left, text)) text = text.slice(1);
  // The exclamation mark belongs to the image, including on the next
  // phrase. Keep the caret before the separating space.
  const image = right.startsWith("![");
  const reuse = canCoalesce && !image && duplicateEnding(text, right);
  if (reuse) text = text.slice(0, -1);
  const phrase = (needsSeparator(left, text) ? " " : "") + text;
  const separate = image || (needsSeparator(text, right) && !(start === end && closesMarkdown(left, right)));
  const replacement = phrase + (separate ? " " : "");
  return { replacement, next: left + replacement + right, caret: start + phrase.length + (reuse ? 1 : 0) };
}
