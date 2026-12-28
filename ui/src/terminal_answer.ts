import type { IBuffer } from "@xterm/xterm";
import type { FrozenTerminalSnapshot } from "./frozen_terminal_snapshot";

export type TerminalRow = Readonly<{
  /** Every cell, with the blanks at the end. */
  cells: string;
  /** Without the blanks at the end. */
  text: string;
  /** Whether the terminal wrapped the row above onto this one. */
  isWrapped: boolean;
}>;

/** The rows of a terminal, live or frozen, from the oldest one down. */
export type TerminalRows = Readonly<{ length: number; at: (row: number) => TerminalRow }>;

/** Rows as lines of text, and which of them were on screen. */
export type TerminalAnswer = Readonly<{ lines: readonly string[]; firstLine: number; lastLine: number }>;

export function terminalRow(cells: string, isWrapped: boolean): TerminalRow {
  const plain = cells.replace(/\u00a0/g, " ");
  return { cells: plain, text: plain.trimEnd(), isWrapped };
}

/** How far an answer is followed above and below the screen. */
const MAX_ROWS = 500;

export function bufferRows(buffer: IBuffer): TerminalRows {
  return {
    length: buffer.length,
    at: (row) => {
      const line = buffer.getLine(row);
      return terminalRow(line?.translateToString(false) ?? "", line?.isWrapped === true);
    },
  };
}

export function snapshotRows({ lines }: FrozenTerminalSnapshot): TerminalRows {
  return {
    length: lines.length,
    at: (row) => terminalRow(lines[row]?.copyText ?? lines[row]?.text ?? "", lines[row]?.isWrapped === true),
  };
}

/**
 * Remembers the rows that have scrolled off the live screen. They no longer
 * change, and reading them again for every new line of output would take longer
 * than everything that is done with their text.
 */
export class HistoryRows {
  private readonly kept = new Map<number, TerminalRow>();

  /** For when the rows that are kept no longer exist, or were wrapped anew. */
  clear(): void {
    this.kept.clear();
  }

  /** The rows of the normal buffer, which has dropped `evicted` older ones. */
  read(buffer: IBuffer, evicted: number): TerminalRows {
    const live = bufferRows(buffer);
    return {
      length: live.length,
      at: (row) => {
        if (row >= buffer.baseY) return live.at(row);
        let known = this.kept.get(evicted + row);
        if (!known) {
          // More than one look needs. Scrolling through the history must not end up copying it.
          if (this.kept.size > 4 * MAX_ROWS) this.kept.clear();
          known = live.at(row);
          this.kept.set(evicted + row, known);
        }
        return known;
      },
    };
  }
}

/**
 * The answer that the rows `first` to `last` show, or show part of. Agents print
 * an answer inside a margin and only its first row at the left edge, so it goes
 * on in both directions up to the next row that starts there.
 */
export function answerAround(rows: TerminalRows, first: number, last: number): TerminalAnswer {
  const isBlank = ({ text }: TerminalRow): boolean => text === "";
  const isInside = ({ text, isWrapped }: TerminalRow): boolean => isWrapped || text === "" || text[0] === " ";
  const shown: TerminalRow[] = [];
  for (let row = Math.max(0, first); row <= Math.min(rows.length - 1, last); row += 1) shown.push(rows.at(row));
  let top = Math.max(0, first);
  while (shown.length > 1 && isBlank(shown[0]!)) {
    shown.shift();
    top += 1;
  }
  const above: TerminalRow[] = [];
  while (above.length < Math.min(top, MAX_ROWS) && isInside(above[above.length - 1] ?? shown[0]!)) above.push(rows.at(top - above.length - 1));
  const answer = [...above.reverse(), ...shown];
  let end = top + shown.length;
  const limit = Math.min(rows.length, end + MAX_ROWS);
  for (; end < limit; end += 1) {
    const row = rows.at(end);
    if (!isInside(row)) break;
    answer.push(row);
  }
  while (answer.length > above.length + 1 && isBlank(answer[answer.length - 1]!)) answer.pop();

  const lines: string[] = [];
  let firstLine = 0;
  let lastLine = 0;
  answer.forEach((row, at) => {
    const text = answer[at + 1]?.isWrapped ? row.cells : row.text;
    // A wrapped row stays part of its line.
    if (at > 0 && row.isWrapped) lines[lines.length - 1] += text;
    else lines.push(text);
    if (at === above.length) firstLine = lines.length - 1;
    if (at < above.length + shown.length) lastLine = lines.length - 1;
  });
  return { lines, firstLine, lastLine };
}
