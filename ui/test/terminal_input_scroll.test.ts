import {
  isAutomatedTerminalReply,
  isNonUserTerminalProtocolData,
  isTerminalQueryReply,
  shouldScrollToBottomOnTerminalData,
} from "../src/terminal_input_scroll";

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) throw new Error(message ?? `${String(actual)} !== ${String(expected)}`);
}

// Automated DECSET 1004 focus reports must never yank a scrolled-up viewport.
assertEqual(isAutomatedTerminalReply("\x1b[I"), true, "focus-in is an automated terminal reply");
assertEqual(isAutomatedTerminalReply("\x1b[O"), true, "focus-out is an automated terminal reply");
assertEqual(isTerminalQueryReply("\x1b[I"), false, "focus-in is NOT a duplicate VT query reply");
assertEqual(isTerminalQueryReply("\x1b[O"), false, "focus-out is NOT a duplicate VT query reply");
assertEqual(isNonUserTerminalProtocolData("\x1b[I"), true, "focus-in is protocol data");
assertEqual(isNonUserTerminalProtocolData("\x1b[O"), true, "focus-out is protocol data");
assertEqual(shouldScrollToBottomOnTerminalData("\x1b[I"), false, "focus-in does not scroll");
assertEqual(shouldScrollToBottomOnTerminalData("\x1b[O"), false, "focus-out does not scroll");

// Mouse tracking reports (SGR, SGR-Pixels, X10/UTF-8, URXVT) must never scroll,
// and are interactive pointer traffic rather than automated query replies.
for (const seq of [
  "\x1b[<0;12;34M",
  "\x1b[<0;12;34m",
  "\x1b[<64;1;1M",
  "\x1b[<35;200;150M",
  "\x1b[M !\"",
  "\x1b[32;12;34M",
]) {
  assertEqual(isAutomatedTerminalReply(seq), false, `mouse sequence is not automated query reply ${JSON.stringify(seq)}`);
  assertEqual(isNonUserTerminalProtocolData(seq), true, `mouse sequence ${JSON.stringify(seq)}`);
  assertEqual(shouldScrollToBottomOnTerminalData(seq), false, `mouse does not scroll ${JSON.stringify(seq)}`);
}

// Leaking VT query replies (DA1/DA2, DSR/CPR, DECRQM, XTWINOPS, OSC 4/12, DECRQSS)
// are suppressed (isTerminalQueryReply = true) and never scroll.
for (const seq of [
  "\x1b[?1;2c",
  "\x1b[>0;276;0c",
  "\x1b[?6c",
  "\x1b[c",
  "\x1b[0n",
  "\x1b[12;34R",
  "\x1b[?12;34R",
  "\x1b[?2026;1$y",
  "\x1b[20;2$y",
  "\x1b[4;600;800t",
  "\x1b[6;18;9t",
  "\x1b[8;24;80t",
  "\x1b]4;1;rgb:cccc/0000/0000\x1b\\",
  "\x1b]12;rgb:ffff/ffff/ffff\x07",
  "\x1bP1$r0m\x1b\\",
  "\x1bP0$r\x1b\\",
]) {
  assertEqual(isTerminalQueryReply(seq), true, `query reply is suppressed ${JSON.stringify(seq)}`);
  assertEqual(isAutomatedTerminalReply(seq), true, `query reply is automated ${JSON.stringify(seq)}`);
  assertEqual(isNonUserTerminalProtocolData(seq), true, `query reply ${JSON.stringify(seq)}`);
  assertEqual(shouldScrollToBottomOnTerminalData(seq), false, `query reply does not scroll ${JSON.stringify(seq)}`);
}

// OSC 10/11 foreground/background color replies are consumed by tmux on the
// shadow attach-session PTY without leaking into the pane: they MUST NOT be
// suppressed by isTerminalQueryReply, while remaining automated/non-scrolling.
for (const seq of [
  "\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
  "\x1b]11;rgb:1111/1313/1818\x07",
]) {
  assertEqual(isTerminalQueryReply(seq), false, `OSC 10/11 must NOT be suppressed ${JSON.stringify(seq)}`);
  assertEqual(isAutomatedTerminalReply(seq), true, `OSC 10/11 is automated ${JSON.stringify(seq)}`);
  assertEqual(isNonUserTerminalProtocolData(seq), true, `OSC 10/11 is protocol data ${JSON.stringify(seq)}`);
  assertEqual(shouldScrollToBottomOnTerminalData(seq), false, `OSC 10/11 does not scroll ${JSON.stringify(seq)}`);
}

// Modified F3 shares CSI 1;<mod>R syntax with CPR; synchronous onKey marks it as user input.
assertEqual(shouldScrollToBottomOnTerminalData("\x1b[1;2R", false), false, "unmarked CPR does not scroll");
assertEqual(shouldScrollToBottomOnTerminalData("\x1b[1;2R", true), true, "user Shift+F3 keystroke scrolls");

// Genuine user typing, control keys, navigation keys, and pastes must still scroll to bottom.
for (const input of [
  "a",
  "hello world",
  "\r",
  "\x7f",
  "\x03",
  "\x1b",
  "\x1b[A",
  "\x1b[B",
  "\x1b[C",
  "\x1b[D",
  "\x1bOA",
  "\x1b[5~",
  "\x1b[6~",
  "\x1b[1;5C",
  "\x1b[200~pasted text\x1b[201~",
  "\x1b[200~\x1b[I\x1b[201~",
]) {
  assertEqual(isNonUserTerminalProtocolData(input), false, `user input ${JSON.stringify(input)}`);
  assertEqual(shouldScrollToBottomOnTerminalData(input), true, `user input scrolls ${JSON.stringify(input)}`);
}

// Empty string never scrolls.
assertEqual(shouldScrollToBottomOnTerminalData(""), false, "empty payload never scrolls");

console.log("terminal_input_scroll: PASS");
