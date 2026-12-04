import { parseSafeHttpUrl } from "./terminal_links";

const REALM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export type DocumentCapabilities = Readonly<{
  filePreviewUrl?: string;
  fileBrowserRealms: readonly string[];
  usageGauge: boolean;
}>;

/**
 * Reads optional front-door integration capabilities injected into the HTML
 * document by the server. Unconfigured deployments omit these meta tags so no
 * extra HTTP requests or 404 responses occur during page boot.
 */
export function readDocumentCapabilities(doc: Document | undefined): DocumentCapabilities {
  if (!doc) return Object.freeze({ fileBrowserRealms: Object.freeze([]), usageGauge: false });
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="persea-file-preview-url"]');
  const raw = meta?.content?.trim() ?? "";
  const filePreviewUrl = raw ? parseSafeHttpUrl(raw) : undefined;
  const usageMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-usage-gauge"]');
  const usageGauge = usageMeta?.content?.trim() === "1";
  const realmsMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-file-browser-realms"]');
  const rawRealms = realmsMeta?.content?.trim() ?? "";
  const realms: string[] = [];
  const seen = new Set<string>();
  if (rawRealms) {
    for (const part of rawRealms.split(",")) {
      const name = part.trim();
      if (REALM_NAME_RE.test(name) && !seen.has(name)) {
        seen.add(name);
        realms.push(name);
      }
    }
  }
  return Object.freeze({
    ...(filePreviewUrl ? { filePreviewUrl } : {}),
    fileBrowserRealms: Object.freeze(realms),
    usageGauge,
  });
}
