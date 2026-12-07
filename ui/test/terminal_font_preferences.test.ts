import {
  TERMINAL_FONT_STORAGE_KEY,
  clampTerminalFontPx,
  readTerminalFontOverride,
  resolveTerminalFont,
  saveTerminalFontOverride,
  terminalFontOverrideDiffersFromDefault,
} from "../src/terminal_font_preferences";

function fail(message: string): never {
  throw new Error(message);
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
}

const storage = new MemoryStorage();

equal(readTerminalFontOverride("local:default:$1", storage), null, "initial empty override");
equal(resolveTerminalFont(null, 14), 14, "null override falls back to numeric default");
equal(resolveTerminalFont(null, null), null, "null override falls back to auto default");

// Saving a px override isolates scopes from one another.
equal(saveTerminalFontOverride("local:default:$1", { mode: "px", px: 18 }, storage), true, "save px override");
equal(readTerminalFontOverride("local:default:$1", storage), { mode: "px", px: 18 }, "read saved px override");
equal(readTerminalFontOverride("local:default:$2", storage), null, "sibling scope unaffected");
equal(resolveTerminalFont(readTerminalFontOverride("local:default:$1", storage), 14), 18, "override beats default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "px", px: 18 }, 14), true, "differs from default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "px", px: 14 }, 14), false, "matches numeric default");

// Auto override wins over an explicit default font.
equal(saveTerminalFontOverride("local:default:$2", { mode: "auto" }, storage), true, "save auto override");
equal(readTerminalFontOverride("local:default:$2", storage), { mode: "auto" }, "read auto override");
equal(resolveTerminalFont(readTerminalFontOverride("local:default:$2", storage), 16), null, "auto override beats fixed default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "auto" }, 16), true, "auto override differs from fixed default");
equal(terminalFontOverrideDiffersFromDefault({ mode: "auto" }, null), false, "auto override matches auto default");

// Clearing removes only that scope.
equal(saveTerminalFontOverride("local:default:$1", null, storage), true, "clear scope 1");
equal(readTerminalFontOverride("local:default:$1", storage), null, "scope 1 cleared");
equal(readTerminalFontOverride("local:default:$2", storage), { mode: "auto" }, "scope 2 retained");

// Clamping and bounded 128-entry LRU eviction.
equal(clampTerminalFontPx(2), 9, "clamp low");
equal(clampTerminalFontPx(99), 24, "clamp high");
for (let i = 0; i < 140; i += 1) {
  saveTerminalFontOverride(`scope-${i}`, { mode: "px", px: 12 + (i % 6) }, storage);
}
const raw = JSON.parse(storage.getItem(TERMINAL_FONT_STORAGE_KEY) ?? "[]") as unknown[];
equal(raw.length, 128, "bounded 128 entries");
equal(readTerminalFontOverride("scope-0", storage), null, "oldest evicted");
equal(readTerminalFontOverride("scope-139", storage), { mode: "px", px: 12 + (139 % 6) }, "newest retained");

// Invalid scopes and corrupt storage fail closed without throwing.
equal(saveTerminalFontOverride("", { mode: "px", px: 15 }, storage), false, "empty scope refused");
storage.setItem(TERMINAL_FONT_STORAGE_KEY, "{not-valid-json");
equal(readTerminalFontOverride("scope-139", storage), null, "corrupt JSON ignored");

console.log("terminal font preferences unit tests: PASS");
