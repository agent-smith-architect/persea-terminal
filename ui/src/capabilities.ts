import { parseSafeHttpUrl } from "./terminal_links";

const REALM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export type DocumentCapabilities = Readonly<{
  filePreviewUrl?: string;
  fileBrowserRealms: readonly string[];
  reviewRealms: readonly string[];
  noteRealms: readonly string[];
  noteImageMaxBytes: number;
  usageGauge: boolean;
  ephemeralApi: boolean;
}>;

/**
 * Reads optional front-door integration capabilities injected into the HTML
 * document by the server. Unconfigured deployments omit these meta tags so no
 * extra HTTP requests or 404 responses occur during page boot.
 */
export function readDocumentCapabilities(doc: Document | undefined): DocumentCapabilities {
  if (!doc) {
    return Object.freeze({
      fileBrowserRealms: Object.freeze([]),
      reviewRealms: Object.freeze([]),
      noteRealms: Object.freeze([]),
      noteImageMaxBytes: 0,
      usageGauge: false,
      ephemeralApi: false,
    });
  }
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="persea-file-preview-url"]');
  const raw = meta?.content?.trim() ?? "";
  const filePreviewUrl = raw ? parseSafeHttpUrl(raw) : undefined;
  const usageMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-usage-gauge"]');
  const usageGauge = usageMeta?.content?.trim() === "1";
  const ephemeralMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-ephemeral-api"]');
  const ephemeralApi = ephemeralMeta?.content?.trim() === "1";
  const parseRealmList = (metaName: string): readonly string[] => {
    const el = doc.querySelector<HTMLMetaElement>(`meta[name="${metaName}"]`);
    const rawList = el?.content?.trim() ?? "";
    const out: string[] = [];
    const seen = new Set<string>();
    if (rawList) {
      for (const part of rawList.split(",")) {
        const name = part.trim();
        if (REALM_NAME_RE.test(name) && !seen.has(name)) {
          seen.add(name);
          out.push(name);
        }
      }
    }
    return Object.freeze(out);
  };
  const noteImageMaxRaw = doc.querySelector<HTMLMetaElement>('meta[name="persea-note-image-max-bytes"]')?.content?.trim() ?? "";
  const parsedMax = /^[1-9][0-9]{0,8}$/.test(noteImageMaxRaw) ? Number.parseInt(noteImageMaxRaw, 10) : 0;
  const noteImageMaxBytes = Number.isSafeInteger(parsedMax) && parsedMax > 0
    ? Math.min(parsedMax, 100 * 1024 * 1024)
    : 0;
  return Object.freeze({
    ...(filePreviewUrl ? { filePreviewUrl } : {}),
    fileBrowserRealms: parseRealmList("persea-file-browser-realms"),
    reviewRealms: parseRealmList("persea-review-realms"),
    noteRealms: parseRealmList("persea-note-realms"),
    noteImageMaxBytes,
    usageGauge,
    ephemeralApi,
  });
}
