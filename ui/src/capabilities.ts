import { boundedFetch } from "./bounded_fetch";
import { normalizeNotesRoot } from "./notes_links";
import { parseSafeHttpUrl } from "./terminal_links";

const REALM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export type SpeechCapability = Readonly<{
  enabled: true;
  max_bytes: number;
  max_duration_seconds: number;
  mode: "utterance";
  streaming: false;
  media_types: readonly string[];
  remote: boolean;
}>;

export function parseSpeechCapability(payload: unknown): SpeechCapability | undefined {
  const value = (payload as { speech_to_text?: Partial<SpeechCapability> } | null)?.speech_to_text;
  if (!value || value.enabled !== true || value.mode !== "utterance" || value.streaming !== false
    || typeof value.remote !== "boolean") return;
  const { max_bytes, max_duration_seconds, media_types } = value;
  if (!max_bytes || !Number.isSafeInteger(max_bytes) || max_bytes < 1 || max_bytes > 25 * 1024 * 1024
    || !max_duration_seconds || !Number.isSafeInteger(max_duration_seconds)
    || max_duration_seconds < 1 || max_duration_seconds > 1200
    || !Array.isArray(media_types) || !media_types.length
    || !media_types.every(type => ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"].includes(type))) return;
  return Object.freeze({ enabled: true, mode: "utterance", streaming: false, remote: value.remote,
    max_bytes, max_duration_seconds, media_types: Object.freeze([...media_types]) });
}

// Mounted panes and parked editors can outlive the policy injected at boot.
// An explicit undefined override also fences newly mounted stale snapshots.
const overrides = new WeakMap<Document, SpeechCapability | undefined>();
export function currentSpeech(doc: Document, initial?: SpeechCapability): SpeechCapability | undefined {
  return overrides.has(doc) ? overrides.get(doc) : initial;
}

const policyEvent = "persea-speech-policy";
export function watchSpeech(doc: Document, signal: AbortSignal, update: (cap?: SpeechCapability) => void): void {
  doc.addEventListener(policyEvent, () => update(overrides.get(doc)), { signal });
}

export async function refreshSpeech(doc: Document): Promise<void> {
  const publish = (cap?: SpeechCapability) => {
    overrides.set(doc, cap);
    doc.dispatchEvent(new Event(policyEvent));
  };
  publish(); // Block fresh activations while the new policy is unknown.
  try {
    const response = await boundedFetch("/api/capabilities", {
      credentials: "same-origin", cache: "no-store", redirect: "error",
    });
    if (response.ok) publish(parseSpeechCapability(await response.json()));
  } catch { /* Remain disabled until a successful refresh or reload. */ }
}

function documentSpeech(doc: Document): SpeechCapability | undefined {
  if (overrides.has(doc)) return overrides.get(doc);
  const raw = doc.querySelector<HTMLMetaElement>('meta[name="persea-speech-to-text"]')?.content;
  if (!raw) return;
  try { return parseSpeechCapability({ speech_to_text: JSON.parse(raw) }); }
  catch { return; }
}

export type DocumentCapabilities = Readonly<{
  speechToText?: SpeechCapability;
  filePreviewUrl?: string;
  fileBrowserRealms: readonly string[];
  reviewRealms: readonly string[];
  noteRealms: readonly string[];
  notesRoot?: string;
  noteImageMaxBytes: number;
  usageGauge: boolean;
  ephemeralApi: boolean;
  // How long the server keeps Composer drafts and prompts, 0 when it keeps
  // none, and the state it had when it served the page.
  composerRetentionDays: number;
  composerEtag: string;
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
      composerRetentionDays: 0,
      composerEtag: "",
    });
  }
  const speechToText = documentSpeech(doc);
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="persea-file-preview-url"]');
  const raw = meta?.content?.trim() ?? "";
  const filePreviewUrl = raw ? parseSafeHttpUrl(raw) : undefined;
  const usageMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-usage-gauge"]');
  const usageGauge = usageMeta?.content?.trim() === "1";
  const ephemeralMeta = doc.querySelector<HTMLMetaElement>('meta[name="persea-ephemeral-api"]');
  const ephemeralApi = ephemeralMeta?.content?.trim() === "1";
  const retentionRaw = doc.querySelector<HTMLMetaElement>('meta[name="persea-composer-retention-days"]')?.content?.trim() ?? "";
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
  const noteRealms = parseRealmList("persea-note-realms");
  const notesRoot = noteRealms.length > 0
    ? normalizeNotesRoot(doc.querySelector<HTMLMetaElement>('meta[name="persea-notes-root"]')?.content)
    : undefined;
  const noteImageMaxRaw = doc.querySelector<HTMLMetaElement>('meta[name="persea-note-image-max-bytes"]')?.content?.trim() ?? "";
  const parsedMax = /^[1-9][0-9]{0,8}$/.test(noteImageMaxRaw) ? Number.parseInt(noteImageMaxRaw, 10) : 0;
  const noteImageMaxBytes = Number.isSafeInteger(parsedMax) && parsedMax > 0
    ? Math.min(parsedMax, 100 * 1024 * 1024)
    : 0;
  return Object.freeze({
    ...(speechToText ? { speechToText } : {}),
    ...(filePreviewUrl ? { filePreviewUrl } : {}),
    fileBrowserRealms: parseRealmList("persea-file-browser-realms"),
    reviewRealms: parseRealmList("persea-review-realms"),
    noteRealms,
    ...(notesRoot ? { notesRoot } : {}),
    noteImageMaxBytes,
    usageGauge,
    ephemeralApi,
    composerRetentionDays: /^[1-9][0-9]?$/.test(retentionRaw) ? Math.min(Number(retentionRaw), 90) : 0,
    composerEtag: doc.querySelector<HTMLMetaElement>('meta[name="persea-composer-etag"]')?.content?.trim() ?? "",
  });
}
