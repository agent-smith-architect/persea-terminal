// Decides whether an xterm.js `onData` payload represents genuine user input
// that should snap a scrolled-up viewport back to the live prompt, versus an
// automated terminal protocol reply, focus event, or mouse tracking report that
// must never disturb the operator's reading/copying scroll position.

// Focus reporting (DECSET 1004): ESC [ I (focus in) / ESC [ O (focus out).
const FOCUS_REPORT_RE = /^\x1b\[[IO]$/;

// SGR / SGR-Pixels mouse tracking (DECSET 1006 / 1016): ESC [ < b ; x ; y M|m
const SGR_MOUSE_RE = /^\x1b\[<\d+;\d+;\d+[Mm]$/;

// X10 / UTF-8 mouse tracking (DECSET 1000 / 1002 / 1003 / 1005): ESC [ M + 3 chars
const X10_MOUSE_RE = /^\x1b\[M[\s\S]{3}$/;

// URXVT mouse tracking (DECSET 1015): ESC [ b ; x ; y M
const URXVT_MOUSE_RE = /^\x1b\[\d+;\d+;\d+M$/;

// Primary / secondary / tertiary Device Attributes replies:
// e.g. ESC [ ? 1 ; 2 c, ESC [ > 0 ; 276 ; 0 c, ESC [ ? 6 c, ESC [ c
const DEVICE_ATTRIBUTES_RE = /^\x1b\[[?>=]?[\d;]*c$/;

// Device Status Report (ESC [ 0 n) and Cursor Position Report (ESC [ r ; c R, ESC [ ? r ; c R).
// Note: modified F3 keystrokes (ESC [ 1 ; <mod> R) are distinguished by the
// synchronous `onKey` flag at the caller before consulting this predicate.
const DSR_CPR_RE = /^\x1b\[\??\d+(?:;\d+)*[nR]$/;

// DECRQM mode status report: ESC [ ? Pm ; Ps $ y or ESC [ Pm ; Ps $ y
const DECRQM_REPLY_RE = /^\x1b\[\??\d+;\d+\$y$/;

// XTWINOPS window/cell dimension reports: ESC [ 4|6|8 ; h ; w t
const XTWINOPS_REPLY_RE = /^\x1b\[[468];\d+;\d+t$/;

// OSC 4 / 10 / 11 / 12 color query replies: ESC ] 10 ; rgb:... ST|BEL
const OSC_COLOR_REPLY_RE = /^\x1b\](?:4;\d+|1[012]);rgb:[^\x07\x1b]*(?:\x07|\x1b\\)$/;

// DECRQSS status string reply: ESC P 0|1 $ r ... ESC \
const DECRQSS_REPLY_RE = /^\x1bP[01]\$r[\s\S]*?\x1b\\$/;

// XTVERSION reply: ESC P > | ... ESC \
const XTVERSION_REPLY_RE = /^\x1bP>\|[^\x1b]*\x1b\\$/;

/**
 * Returns true when an `xterm.onData` payload is a VT terminal query reply
 * (DA1/DA2/DA3, DSR/CPR, DECRQM, XTWINOPS, OSC color, DECRQSS, XTVERSION).
 * In tmux control mode (-CC), tmux's own terminal emulator has already
 * answered these pane-level queries directly into the pane PTY before
 * forwarding raw `%output` bytes, so echoing xterm.js's replies back via
 * `INPUT` produces duplicate late responses (e.g. `^[[31;3R` / `;3R` on TUI
 * exit). Focus events (`\x1b[I` / `\x1b[O`) are intentionally excluded.
 */
export function isTerminalQueryReply(data: string): boolean {
  if (!data || data.charCodeAt(0) !== 0x1b) return false;
  return DEVICE_ATTRIBUTES_RE.test(data)
    || DSR_CPR_RE.test(data)
    || DECRQM_REPLY_RE.test(data)
    || XTWINOPS_REPLY_RE.test(data)
    || OSC_COLOR_REPLY_RE.test(data)
    || DECRQSS_REPLY_RE.test(data)
    || XTVERSION_REPLY_RE.test(data);
}

export function isAutomatedTerminalReply(data: string): boolean {
  if (!data || data.charCodeAt(0) !== 0x1b) return false;
  return FOCUS_REPORT_RE.test(data) || isTerminalQueryReply(data);
}

export function isNonUserTerminalProtocolData(data: string): boolean {
  if (!data || data.charCodeAt(0) !== 0x1b) return false;
  return isAutomatedTerminalReply(data)
    || SGR_MOUSE_RE.test(data)
    || X10_MOUSE_RE.test(data)
    || URXVT_MOUSE_RE.test(data);
}

/**
 * Returns true when an `xterm.onData` payload should snap a scrolled-up normal
 * viewport back to the live bottom tail. Automated focus reports (DECSET 1004),
 * mouse tracking reports, and terminal query replies return false unless a
 * synchronous user key event (`fromUserKey === true`) produced the sequence.
 */
export function shouldScrollToBottomOnTerminalData(data: string, fromUserKey = false): boolean {
  if (!data) return false;
  if (fromUserKey) return true;
  return !isNonUserTerminalProtocolData(data);
}
