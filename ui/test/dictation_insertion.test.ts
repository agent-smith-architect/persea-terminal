import { planDictationInsertion } from "../src/dictation_insertion";
import { parseSpeechCapability, readDocumentCapabilities } from "../src/capabilities";

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}

for (const [before, speech, after] of [
  ...["*", "**", "_", "__", "`", "~~"].map(mark => [mark + "[old]" + mark, "new", mark + "new|" + mark]),
  ...[...".?!。！？"].flatMap(mark => [
    ["Use |" + mark, "this" + mark, "Use this" + mark + "|"],
    ["Use" + mark + "|", mark + " Next", "Use" + mark + " Next|"],
  ]),
  ["Use this.|", "Next.", "Use this. Next.|"],
  ["Keep.[OLD] text", ".", "Keep..| text"],
  ["Keep [OLD].", ".", "Keep .|."],
  ["Keep.| text", ".", "Keep.| text"],
  ["Use |...", "this.", "Use this.|..."],
  ["Use |.", "this...", "Use this...|."],
  ["Wow!!|", "! yes", "Wow!!! yes|"],
  ["Why|?", "now??", "Why now??|?"],
  ["Use |?!", "this?", "Use this?|?!"],
  ["Use |!", "this?!", "Use this?!|!"],
  ["Value |.14", "3.", "Value 3.|.14"],
  ["Use |.", "3.14.", "Use 3.14.|"],
  ["**[old]**", "new.", "**new.|**"],
  ["**old** next|**bold**", "word", "**old** next word| **bold**"],
  ["**old\nnext|**", "word", "**old\nnext word| **"],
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
for (const mark of ["**", "*", "__", "_", "`", "~~"]) {
  const first = planDictationInsertion(mark + "old" + mark, mark.length, mark.length + 3, "first")!;
  const second = planDictationInsertion(first.next, first.caret, first.caret, "second")!;
  check(first.next === mark + "first" + mark && second.next === mark + "first second" + mark
    && second.caret === second.next.length - mark.length, "continued Live phrase inside " + mark);
}
for (const [template, expected] of [
  ["* send *old* now", "* send *first second* now"],
  ["  - * send *old* now", "  - * send *first second* now"],
  ["> * send *old* now", "> * send *first second* now"],
  [">* send *old* now", ">* send *first second* now"],
  [">*old*", ">*first second*"],
  ["`*.ts` *old* now", "`*.ts` *first second* now"],
  ["``a_b`` _old_ now", "``a_b`` _first second_ now"],
  ["`\\*` *old* now", "`\\*` *first second* now"],
  ["1. * send *old* now", "1. * send *first second* now"],
  ["foo_bar _old_", "foo_bar _first second_"],
  ["a_b_c _old_ end", "a_b_c _first second_ end"],
  ["foo__bar __old__ end", "foo__bar __first second__ end"],
  ["2 * 3 *old* end", "2 * 3 *first second* end"],
  ["\\*literal *old*", "\\*literal *first second*"],
]) {
  const start = template.indexOf("old");
  const first = planDictationInsertion(template, start, start + 3, "first")!;
  const second = planDictationInsertion(first.next, first.caret, first.caret, "second")!;
  check(second.next === expected, `${template} -> ${second.next}`);
}
check(planDictationInsertion("* hello*world*", 7, 7, "big")?.next === "* hello big *world*",
  "bullet marker must not glue text onto opening emphasis");
check(planDictationInsertion("foo_bar_baz", 7, 7, "extra")?.next === "foo_bar extra _baz",
  "intraword underscore must not be treated as closing emphasis");
const image = "![alt](image.png)";
const wow = planDictationInsertion("See " + image, 4, 4, "Wow!")!;
check(wow.next === "See Wow! " + image && wow.caret === 8, "Markdown image opener is not punctuation");
const next = planDictationInsertion(wow.next, wow.caret, wow.caret, "Next.")!;
check(next.next === "See Wow! Next. " + image, "next phrase preserves Markdown image");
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
