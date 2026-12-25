// Shared terminal typography: self-hosted JetBrains Mono ("Persea Mono") +
// system monospace fallback, single-flight load gate, late-load refresh hooks,
// and live cell-metric measurement.

export const TERMINAL_FONTS = Object.freeze(["persea-mono", "system"] as const);
export type TerminalFontChoice = typeof TERMINAL_FONTS[number];
export const DEFAULT_TERMINAL_FONT: TerminalFontChoice = "persea-mono";

export const TERMINAL_FONT_LABELS: Readonly<Record<TerminalFontChoice, string>> = Object.freeze({
  "persea-mono": "JetBrains Mono",
  system: "System monospace",
});

export const PERSEA_MONO_FAMILY = "Persea Mono";
export const PERSEA_MONO_MATH_FAMILY = "Persea Mono Math";
export const PERSEA_MONO_STACK = '"Persea Mono", "Persea Mono Math", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
export const SYSTEM_MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Persea Mono Math", monospace';

export function isTerminalFontChoice(value: unknown): value is TerminalFontChoice {
  return value === "persea-mono" || value === "system";
}

export function terminalFontStack(choice: TerminalFontChoice = DEFAULT_TERMINAL_FONT): string {
  return choice === "system" ? SYSTEM_MONO_STACK : PERSEA_MONO_STACK;
}

const FONT_LOAD_QUERIES = Object.freeze([
  `400 14px "${PERSEA_MONO_FAMILY}"`,
  `700 14px "${PERSEA_MONO_FAMILY}"`,
]);

let fontLoadInFlight: Promise<boolean> | undefined;
let fontLoaded = false;
let loadingDoneBound = false;
const lateLoadListeners = new Set<() => void>();
const watchedMathFaces = new WeakSet<FontFace>();

function watchMathFallbackFaces(fonts: FontFaceSet): void {
  try {
    fonts.forEach((face) => {
      if (normalizeFontFamilyName(face.family) !== PERSEA_MONO_MATH_FAMILY) return;
      if (watchedMathFaces.has(face)) return;
      watchedMathFaces.add(face);
      if (face.status === "loaded") return;
      // Observing FontFace.loaded does NOT trigger a network fetch; it stays
      // lazy until a glyph in unicode-range renders, and resolves in both
      // Chromium and WebKit (unlike FontFaceSet "loadingdone" on WebKit).
      void face.loaded.then(() => {
        notifyLateLoad();
      }).catch(() => {
        /* fallback font load failure stays non-fatal */
      });
    });
  } catch {
    /* ignore degraded FontFaceSet implementations */
  }
}

function notifyLateLoad(): void {
  cellMetricCache.clear();
  for (const listener of [...lateLoadListeners]) {
    try {
      listener();
    } catch {
      /* isolate listener errors */
    }
  }
}

function normalizeFontFamilyName(family: string): string {
  return family.trim().replace(/^["']|["']$/g, "");
}

function isRegularWeight(weight: string): boolean {
  const normalized = weight.trim().toLowerCase();
  return normalized === "400" || normalized === "normal";
}

function isBoldWeight(weight: string): boolean {
  const normalized = weight.trim().toLowerCase();
  return normalized === "700" || normalized === "bold";
}

function perseaMonoFaces(fonts: FontFaceSet): FontFace[] {
  const faces: FontFace[] = [];
  try {
    fonts.forEach((face) => {
      if (normalizeFontFamilyName(face.family) === PERSEA_MONO_FAMILY) {
        faces.push(face);
      }
    });
  } catch {
    return [];
  }
  return faces;
}

function hasLoadedRegularPerseaMono(fonts: FontFaceSet): boolean {
  return perseaMonoFaces(fonts).some((face) => isRegularWeight(face.weight) && face.status === "loaded");
}

function hasLoadedPerseaMono(fonts: FontFaceSet): boolean {
  const faces = perseaMonoFaces(fonts);
  if (faces.length === 0) return false;
  const hasRegular = faces.some((face) => isRegularWeight(face.weight) && face.status === "loaded");
  const hasBold = faces.some((face) => isBoldWeight(face.weight) && face.status === "loaded");
  return hasRegular && hasBold;
}

function waitForPendingStylesheets(): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  const pending = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
    .filter((link) => !link.sheet);
  if (pending.length === 0) return Promise.resolve();
  return Promise.all(pending.map((link) => new Promise<void>((resolve) => {
    const done = (): void => {
      link.removeEventListener("load", done);
      link.removeEventListener("error", done);
      resolve();
    };
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
  }))).then(() => undefined);
}

function startFontLoad(): Promise<boolean> {
  if (fontLoaded) return Promise.resolve(true);
  if (fontLoadInFlight !== undefined) return fontLoadInFlight;
  if (typeof document === "undefined" || !("fonts" in document) || !document.fonts) {
    return Promise.resolve(false);
  }
  const fonts = document.fonts;
  watchMathFallbackFaces(fonts);
  if (hasLoadedPerseaMono(fonts)) {
    fontLoaded = true;
    return Promise.resolve(true);
  }
  if (!loadingDoneBound && typeof fonts.addEventListener === "function") {
    loadingDoneBound = true;
    fonts.addEventListener("loadingdone", () => {
      watchMathFallbackFaces(fonts);
      if (!fontLoaded && hasLoadedRegularPerseaMono(fonts)) {
        fontLoaded = true;
        notifyLateLoad();
      }
    });
  }
  fontLoadInFlight = (async (): Promise<boolean> => {
    if (perseaMonoFaces(fonts).length === 0) {
      await waitForPendingStylesheets();
      watchMathFallbackFaces(fonts);
    }
    if (hasLoadedPerseaMono(fonts)) {
      fontLoaded = true;
      return true;
    }
    const results = await Promise.all(
      FONT_LOAD_QUERIES.map((query) => fonts.load(query).catch(() => [])),
    );
    const loadedByQuery = results.every((faces) => Array.isArray(faces) && faces.length > 0);
    const ok = hasLoadedPerseaMono(fonts) || loadedByQuery || hasLoadedRegularPerseaMono(fonts);
    if (ok && !fontLoaded) {
      fontLoaded = true;
      notifyLateLoad();
    }
    return ok;
  })().catch(() => false);
  return fontLoadInFlight;
}

/**
 * Awaits the self-hosted Regular (400) and Bold (700) faces of "Persea Mono"
 * up to `timeoutMs` before returning. Safe to call repeatedly across mounts:
 * shares one document-level load promise and never rejects if fonts 404 or stall.
 */
export async function ensureTerminalFontsLoaded(timeoutMs = 1_200): Promise<boolean> {
  const load = startFontLoad();
  if (fontLoaded) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
  });
  try {
    return await Promise.race([load, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Subscribes to late-arriving "Persea Mono" font availability (for example when
 * the initial boot gate timed out on a slow link and the WOFF2 files finished
 * downloading after xterm opened).
 */
export function onTerminalFontsLateLoad(callback: () => void): () => void {
  lateLoadListeners.add(callback);
  if (typeof document !== "undefined" && "fonts" in document && document.fonts) {
    watchMathFallbackFaces(document.fonts);
  }
  return () => {
    lateLoadListeners.delete(callback);
  };
}

export function isPerseaMonoLoaded(): boolean {
  return fontLoaded;
}

const cellMetricCache = new Map<string, Readonly<{ width: number; height: number }>>();

type OffscreenTextMeasure = Readonly<{
  width: number;
  fontBoundingBoxAscent: number;
  fontBoundingBoxDescent: number;
}>;

let cachedOffscreenCtx: OffscreenCanvasRenderingContext2D | null | undefined;

function getOffscreenMeasureContext(): OffscreenCanvasRenderingContext2D | null {
  if (cachedOffscreenCtx !== undefined) return cachedOffscreenCtx;
  try {
    if (typeof OffscreenCanvas === "undefined") {
      cachedOffscreenCtx = null;
      return null;
    }
    const canvas = new OffscreenCanvas(100, 100);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      cachedOffscreenCtx = null;
      return null;
    }
    const probe = ctx.measureText("W") as Partial<OffscreenTextMeasure>;
    if (
      typeof probe.width === "number"
      && typeof probe.fontBoundingBoxAscent === "number"
      && typeof probe.fontBoundingBoxDescent === "number"
    ) {
      cachedOffscreenCtx = ctx;
      return ctx;
    }
  } catch {
    /* fall back to DOM span probe */
  }
  cachedOffscreenCtx = null;
  return null;
}

const MAX_MEASURED_FONTS = 16;
const MAX_MEASURED_GLYPHS = 4_096;
const glyphAdvances = new Map<string, Map<string, number | undefined>>();

/** Unspaced advance of `glyph` in CSS pixels, or `undefined` when the engine cannot measure text off-screen. */
export function measureGlyphAdvance(cssFont: string, glyph: string): number | undefined {
  // Metrics taken before the self-hosted font arrived belong to a fallback face.
  const font = fontLoaded ? cssFont : `fallback ${cssFont}`;
  let advances = glyphAdvances.get(font);
  if (!advances || advances.size >= MAX_MEASURED_GLYPHS) {
    if (glyphAdvances.size >= MAX_MEASURED_FONTS) glyphAdvances.clear();
    advances = new Map();
    glyphAdvances.set(font, advances);
  }
  if (advances.has(glyph)) return advances.get(glyph);
  const ctx = getOffscreenMeasureContext();
  let advance: number | undefined;
  if (ctx) {
    ctx.font = cssFont;
    advance = ctx.measureText(glyph).width;
  }
  advances.set(glyph, advance);
  return advance;
}

export type XtermGridProbe = Readonly<{
  measure: (fontSizePx: number) => Readonly<{ width: number; height: number; cellHeight: number }> | undefined;
  dispose: () => void;
}>;

/**
 * Predicts xterm.js DOM-renderer screen dimensions for a candidate font size
 * without mutating `terminal.options.fontSize` (which rewrites xterm's `<style>`
 * sheets and forces a full-document CSS/font-selector rebuild on every step in
 * WebKit). Mirrors xterm's CharSizeService + DomRenderer._updateDimensions math.
 */
export function createXtermGridProbe(options: Readonly<{
  fontFamily: string;
  cols: number;
  rows: number;
  letterSpacing?: number;
  lineHeight?: number;
  host?: HTMLElement | null;
}>): XtermGridProbe {
  const { fontFamily, cols, rows } = options;
  const letterSpacing = options.letterSpacing ?? 0;
  const lineHeight = options.lineHeight ?? 1;
  if (!(cols > 0) || !(rows > 0)) {
    return Object.freeze({ measure: () => undefined, dispose: () => undefined });
  }
  const dpr = (typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0)
    ? window.devicePixelRatio
    : 1;
  const project = (charW: number, charH: number): Readonly<{ width: number; height: number; cellHeight: number }> | undefined => {
    if (!Number.isFinite(charW) || !Number.isFinite(charH) || charW <= 0 || charH <= 0) return undefined;
    const deviceCharWidth = charW * dpr;
    const deviceCharHeight = Math.ceil(charH * dpr);
    const deviceCellWidth = deviceCharWidth + Math.round(letterSpacing);
    const deviceCellHeight = Math.floor(deviceCharHeight * lineHeight);
    const width = Math.round((deviceCellWidth * cols) / dpr);
    const height = Math.round((deviceCellHeight * rows) / dpr);
    const cellHeight = deviceCellHeight / dpr;
    if (!(width > 0) || !(height > 0) || !(cellHeight > 0)) return undefined;
    return { width, height, cellHeight };
  };

  const offscreen = getOffscreenMeasureContext();
  if (offscreen) {
    return Object.freeze({
      measure: (fontSizePx: number) => {
        try {
          offscreen.font = `${fontSizePx}px ${fontFamily}`;
          const m = offscreen.measureText("W") as OffscreenTextMeasure;
          return project(m.width, m.fontBoundingBoxAscent + m.fontBoundingBoxDescent);
        } catch {
          return undefined;
        }
      },
      dispose: () => undefined,
    });
  }

  let span: HTMLSpanElement | undefined;
  const ensureSpan = (): HTMLSpanElement | undefined => {
    if (span) return span;
    if (typeof document === "undefined") return undefined;
    const parent = options.host ?? document.body;
    if (!parent) return undefined;
    const el = document.createElement("span");
    el.className = "xterm-char-measure-element";
    el.setAttribute("aria-hidden", "true");
    el.textContent = "W".repeat(32);
    el.style.whiteSpace = "pre";
    el.style.fontKerning = "none";
    el.style.fontFamily = fontFamily;
    parent.appendChild(el);
    span = el;
    return el;
  };
  return Object.freeze({
    measure: (fontSizePx: number) => {
      const el = ensureSpan();
      if (!el) return undefined;
      el.style.fontSize = `${fontSizePx}px`;
      return project(Number(el.offsetWidth) / 32, Number(el.offsetHeight));
    },
    dispose: () => {
      span?.remove();
      span = undefined;
    },
  });
}

/**
 * Measures the effective single-cell advance width and line-box height at a
 * given font size and terminal font choice. Uses a real hidden inline probe in
 * browser environments (caching per font choice + size + loaded state), and
 * falls back to empirically measured ratios when DOM layout is unavailable.
 */
export function measureTerminalCell(
  fontSizePx: number,
  fontChoice: TerminalFontChoice = DEFAULT_TERMINAL_FONT,
): Readonly<{ width: number; height: number }> {
  const px = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 14;
  const fallback = Object.freeze({
    width: Math.max(6, px * 0.6),
    height: Math.max(12, Math.ceil(px * (fontChoice === "persea-mono" ? 1.32 : 1.25))),
  });
  if (typeof document === "undefined" || !document.body) return fallback;
  const key = `${fontChoice}:${px}:${fontLoaded ? 1 : 0}`;
  const cached = cellMetricCache.get(key);
  if (cached) return cached;
  try {
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.style.position = "fixed";
    probe.style.top = "-9999px";
    probe.style.left = "-9999px";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.whiteSpace = "pre";
    probe.style.lineHeight = "1";
    probe.style.fontFamily = terminalFontStack(fontChoice);
    probe.style.fontSize = `${px}px`;
    probe.style.fontWeight = "400";
    probe.style.fontVariantLigatures = "none";
    probe.textContent = "MMMMMMMMMM";
    document.body.append(probe);
    const rect = probe.getBoundingClientRect();
    probe.remove();
    if (rect.width > 10 && rect.height > 6) {
      const measured = Object.freeze({
        width: Math.max(5, rect.width / 10),
        height: Math.max(10, Math.ceil(rect.height)),
      });
      cellMetricCache.set(key, measured);
      return measured;
    }
  } catch {
    /* fallback below */
  }
  return fallback;
}
