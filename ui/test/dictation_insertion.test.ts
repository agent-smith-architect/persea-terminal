import { planDictationInsertion } from "../src/dictation_insertion";
import { parseSpeechCapability, readDocumentCapabilities } from "../src/capabilities";

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}

for (const [before, speech, after] of [
  ...["*", "**", "_", "__", "`", "~~"].map(mark => [mark + "[old]" + mark, "new", mark + "new|" + mark]),
  ["Hello|world", " beautiful ", "Hello beautiful| world"],
  ["Hello |world", "a", "Hello a| world"],
  ["Hello| world", "a", "Hello a| world"],
  ["Hello [old] world", "new", "Hello new| world"],
  ["( |)", "one", "( one|)"],
  ['He said "|" today.', "hello", 'He said "hello|" today.'],
  ["“|”", "hello", "“hello|”"],
  ["|café", "☕", "☕| café"],
  ["|", "naïve", "naïve|"],
  ["Hello|", ", everyone!", "Hello, everyone!|"],
  ["Check (|)", "the logs", "Check (the logs|)"],
  ["a|.", "\u0000one\r\ntwo\u001b\u007f\u0085", "a one\ntwo|."],
  ["你好|吗", "世界", "你好世界|吗"],
  ["สวัสดี|", "ครับ", "สวัสดีครับ|"],
  ["I|you", "see", "I see| you"],
  ["One two| four", "three", "One two three| four"],
]) {
  const start = before.search(/[\[|]/);
  const end = before.includes("]") ? before.indexOf("]") - 1 : start;
  const draft = before.replace(/[\[\]|]/g, "");
  const plan = planDictationInsertion(draft, start, end, speech);
  check(!!plan && plan.next.slice(0, plan.caret) + "|" + plan.next.slice(plan.caret) === after
    && draft.slice(0, start) + plan.replacement + draft.slice(end) === plan.next, before);
}
check(planDictationInsertion("[old](link)", 1, 4, "new")?.next === "[new](link)", "link label");
for (const text of ["", " \n\t", "\u0000\u001b"]) {
  check(!planDictationInsertion("keep", 0, 4, text), "empty result erased selection");
}
const speech = { enabled: true, mode: "utterance", streaming: false, max_bytes: 8388608,
  max_duration_seconds: 300, remote: true, media_types: ["audio/webm"] };
check(parseSpeechCapability({ speech_to_text: speech })?.remote === true, "API");
for (const invalid of [{ enabled: false }, { remote: 0 }, { max_duration_seconds: 0 }, { media_types: [] },
  { media_types: ["text/plain"] }, { max_bytes: Infinity }, { streaming: true }, { mode: "other" }]) {
  check(!parseSpeechCapability({ speech_to_text: { ...speech, ...invalid } }), JSON.stringify(invalid));
}
const doc = { querySelector: () => ({ content: "{" }) } as unknown as Document;
check(!readDocumentCapabilities(doc).speechToText, "malformed JSON");
console.log("dictation insertion and capabilities passed");
