import { boundedFetchWithin, RequestTimeoutError } from "./bounded_fetch";
import { csrfTokenOrRefresh, mintCSRFToken } from "./csrf_refresh";

const messages = {
  speech_policy_changed: "Speech policy changed. Activate the microphone again.",
  audio_upload_incomplete: "Upload interrupted. Try again.",
  invalid_audio_request: "Invalid recording request.",
  audio_upload_timeout: "Audio upload timed out.",
  audio_too_large: "Recording too large. Try a shorter phrase.",
  unsupported_audio: "Recording format unsupported.",
  invalid_audio: "Could not read the recording.",
  transcription_busy: "Transcription is busy.",
  transcription_provider_error: "Transcription failed.",
  transcription_configuration: "Transcription needs configuration.",
  transcription_unavailable: "Transcription unavailable.",
  transcription_timeout: "Transcription timed out.",
  access_denied: "Access denied. Reload the page.",
  network: "Could not reach transcription service.",
};

export class TranscriptionError extends Error {
  constructor(readonly code: keyof typeof messages, readonly retryAfter = 0) {
    super(messages[code]);
  }

  get retryable(): boolean {
    return this.code === "network" || this.code === "audio_upload_incomplete" || this.code === "audio_upload_timeout"
      || this.code === "transcription_busy" || this.code === "transcription_provider_error"
      || this.code === "transcription_unavailable" || this.code === "transcription_timeout";
  }
}

const request = boundedFetchWithin(290_000);

export async function transcribe(audio: Blob, signal: AbortSignal, remote: boolean): Promise<string> {
  const send = (token: string) => {
    signal.throwIfAborted();
    return request("/api/transcriptions", {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
      headers: { "Content-Type": audio.type.split(";")[0], "X-Persea-CSRF": token,
        "X-Persea-Speech-Policy": remote ? "remote" : "local" },
      body: audio,
    });
  };
  try {
    let response = await send(await csrfTokenOrRefresh(signal));
    if (response.status === 403) response = await send(await mintCSRFToken(signal));
    // A deployment with speech disabled may not have a JSON handler.
    if (response.status === 404 || response.status === 405) throw new TranscriptionError("speech_policy_changed");
    const data = await response.json().catch(() => null);
    if (response.status === 200 && typeof data?.text === "string") return data.text;
    const retry = (response.status === 429 || response.status === 503)
      ? response.headers.get("Retry-After") : null;
    const fallback: Partial<Record<number, keyof typeof messages>> = {
      400: "invalid_audio_request", 401: "access_denied", 403: "access_denied", 408: "audio_upload_timeout",
      413: "audio_too_large", 415: "unsupported_audio", 422: "invalid_audio", 429: "transcription_busy",
      503: "transcription_unavailable", 504: "transcription_timeout",
    };
    const code = typeof data?.code === "string" && Object.hasOwn(messages, data.code)
      ? data.code : fallback[response.status] ?? "transcription_provider_error";
    throw new TranscriptionError(code, retry && /^[1-9]\d?$/.test(retry) ? Math.min(Number(retry), 60) : 0);
  } catch (error) {
    if (signal.aborted || error instanceof TranscriptionError) throw error;
    throw new TranscriptionError(error instanceof RequestTimeoutError ? "transcription_timeout" : "network");
  }
}
