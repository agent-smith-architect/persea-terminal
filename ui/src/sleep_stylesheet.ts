// Lazily managed nonced <style> sheet for sleeping workspace panes.
//
// Appended to document.head only while at least one sleeping pane is active
// (so every <style> node carries the document nonce and has >= 1 rule), and
// removed as soon as the last sleeping pane wakes or is retired. All dynamic
// updates (theme palette tokens, per-cell typography during divider drags, and
// deduplicated 256/24-bit color classes) operate strictly via CSSOM rules on
// the nonced stylesheet — never writing inline `style` attributes on DOM nodes.

import { unifiedTheme, type UnifiedThemeID } from "./unified_themes";

const MAX_DYNAMIC_SLEEP_COLOR_RULES = 2_000;
const HARD_MAX_SLEEP_COLOR_RULES = 2_480;

export type SleepCellTypographySpec = Readonly<{
  fontFamily: string;
  fontSizePx: number;
  rowHeightPx: number;
  gridWidthPx: number;
  padX: number;
  padY: number;
}>;

export class SleepStyleSheet {
  private readonly nonce: string;
  private styleEl?: HTMLStyleElement;
  private themeRule?: CSSStyleRule;
  private readonly activeTokens = new Set<number>();
  private readonly cellRules = new Map<number, CSSStyleRule>();
  private readonly colorClasses = new Set<string>();
  private themeId: UnifiedThemeID = "default";

  constructor(private readonly doc: Document, explicitNonce?: string) {
    this.nonce = explicitNonce
      || doc.querySelector<HTMLMetaElement>('meta[name="persea-style-nonce"]')?.content
      || "";
  }

  acquire(token: number): void {
    this.activeTokens.add(token);
    if (this.styleEl || !this.nonce || !this.doc.head) return;
    const el = this.doc.createElement("style");
    el.setAttribute("nonce", this.nonce);
    el.dataset.wsSleepStyle = "true";
    this.doc.head.append(el);
    this.styleEl = el;
    const sheet = el.sheet;
    if (sheet) {
      const idx = sheet.insertRule(".ws-cell__sleep{}", 0);
      const rule = sheet.cssRules[idx];
      if (rule instanceof CSSStyleRule) {
        this.themeRule = rule;
        this.applyThemeVars();
      }
    }
  }

  release(token: number): void {
    this.activeTokens.delete(token);
    const cellRule = this.cellRules.get(token);
    if (cellRule) {
      this.cellRules.delete(token);
      const sheet = this.styleEl?.sheet;
      if (sheet) {
        for (let i = sheet.cssRules.length - 1; i >= 1; i -= 1) {
          if (sheet.cssRules[i] === cellRule) {
            sheet.deleteRule(i);
            break;
          }
        }
      }
    }
    if (this.activeTokens.size === 0) {
      this.teardown();
    }
  }

  setTheme(themeId: UnifiedThemeID): void {
    this.themeId = themeId;
    this.applyThemeVars();
  }

  private applyThemeVars(): void {
    const rule = this.themeRule;
    if (!rule) return;
    const palette = unifiedTheme(this.themeId);
    rule.style.setProperty("--wt-bg", palette.background);
    rule.style.setProperty("--wt-fg", palette.foreground);
    for (let i = 0; i < 16; i += 1) {
      rule.style.setProperty(`--wt-${i}`, palette.ansi[i]!);
    }
  }

  setCellTypography(token: number, spec: SleepCellTypographySpec): void {
    this.acquire(token);
    const sheet = this.styleEl?.sheet;
    if (!sheet) return;
    let rule = this.cellRules.get(token);
    if (!rule) {
      const idx = sheet.insertRule(`.ws-cell__sleep-screen[data-ws-sleep-t="${token}"]{}`, sheet.cssRules.length);
      const inserted = sheet.cssRules[idx];
      if (!(inserted instanceof CSSStyleRule)) return;
      rule = inserted;
      this.cellRules.set(token, rule);
    }
    rule.style.setProperty("font-family", spec.fontFamily);
    rule.style.setProperty("font-size", `${Number(spec.fontSizePx.toFixed(2))}px`);
    rule.style.setProperty("line-height", "1");
    rule.style.setProperty("--ws-row", `${Number(spec.rowHeightPx.toFixed(3))}px`);
    rule.style.setProperty("--ws-grid-w", `${Math.max(1, Math.round(spec.gridWidthPx))}px`);
    rule.style.setProperty("padding", `${Math.max(0, Math.round(spec.padY))}px ${Math.max(0, Math.round(spec.padX))}px`);
  }

  ensureColorClass(hex: string, kind: "fg" | "bg", fallbackQuantized?: () => string): string | undefined {
    const sheet = this.styleEl?.sheet;
    if (!sheet) return undefined;
    let cleanHex = hex;
    let cls = (kind === "fg" ? "wsf-x" : "wsb-x") + cleanHex;
    if (this.colorClasses.has(cls)) return cls;
    if (this.colorClasses.size >= MAX_DYNAMIC_SLEEP_COLOR_RULES && fallbackQuantized) {
      cleanHex = fallbackQuantized();
      cls = (kind === "fg" ? "wsf-x" : "wsb-x") + cleanHex;
      if (this.colorClasses.has(cls)) return cls;
    }
    if (this.colorClasses.size >= HARD_MAX_SLEEP_COLOR_RULES) return undefined;
    const body = kind === "fg"
      ? `--ws-run-fg:#${cleanHex};color:var(--ws-run-fg)`
      : `background-color:#${cleanHex}`;
    sheet.insertRule(`.ws-cell__sleep-screen .${cls}{${body}}`, sheet.cssRules.length);
    this.colorClasses.add(cls);
    return cls;
  }

  private teardown(): void {
    this.styleEl?.remove();
    this.styleEl = undefined;
    this.themeRule = undefined;
    this.cellRules.clear();
    this.colorClasses.clear();
  }

  destroy(): void {
    this.activeTokens.clear();
    this.teardown();
  }
}
