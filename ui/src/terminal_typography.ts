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
export const PERSEA_MONO_STACK = '"Persea Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
export const SYSTEM_MONO_STACK = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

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
  if (hasLoadedPerseaMono(fonts)) {
    fontLoaded = true;
    return Promise.resolve(true);
  }
  if (!loadingDoneBound && typeof fonts.addEventListener === "function") {
    loadingDoneBound = true;
    fonts.addEventListener("loadingdone", () => {
      if (!fontLoaded && hasLoadedRegularPerseaMono(fonts)) {
        fontLoaded = true;
        notifyLateLoad();
      }
    });
  }
  fontLoadInFlight = (async (): Promise<boolean> => {
    if (perseaMonoFaces(fonts).length === 0) {
      await waitForPendingStylesheets();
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
  return () => {
    lateLoadListeners.delete(callback);
  };
}

export function isPerseaMonoLoaded(): boolean {
  return fontLoaded;
}

const cellMetricCache = new Map<string, Readonly<{ width: number; height: number }>>();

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
