import { parseSafeHttpUrl } from "./terminal_links";

export type ClientCapabilities = Readonly<{
  filePreviewUrl?: string;
  usageGauge?: boolean;
}>;

/**
 * Reads optional front-door integration capabilities injected into the HTML
 * document by the server. Zero extra network requests on boot; absent meta
 * tags leave optional integrations disabled cleanly.
 */
export function readDocumentCapabilities(doc: Document | undefined = typeof document !== "undefined" ? document : undefined): ClientCapabilities {
  if (!doc) return Object.freeze({});
  const previewMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-file-preview-url"]');
  const rawPreview = previewMeta?.content?.trim() ?? "";
  const filePreviewUrl = rawPreview ? parseSafeHttpUrl(rawPreview) : undefined;
  const usageMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-usage-gauge"]');
  const usageGauge = usageMeta?.content?.trim() === "1";
  return Object.freeze({
    ...(filePreviewUrl ? { filePreviewUrl } : {}),
    ...(usageGauge ? { usageGauge: true } : {}),
  });
}
