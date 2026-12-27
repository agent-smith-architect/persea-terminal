import type { SpeechCapability } from "./capabilities";
import { dbFS } from "./dictation_vad";
import { TranscriptionError } from "./transcription_client";

export interface Recording {
  finish(rotate: boolean): Promise<Blob>;
  close(): void;
}

export type RecorderEvents = {
  sample(db: number, elapsed: number): void;
  interrupted(message: string): void;
};

const formats = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"];

function supportedTypes(cap: SpeechCapability): string[] {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined"
    || typeof MediaRecorder.isTypeSupported !== "function" || typeof AudioContext === "undefined") return [];
  return formats.filter(type => cap.media_types.includes(type.split(";")[0]) && MediaRecorder.isTypeSupported(type));
}

export function canRecord(cap: SpeechCapability): boolean {
  return supportedTypes(cap).length > 0;
}

function beginClip(stream: MediaStream, types: string[], maxBytes: number, events: RecorderEvents) {
  for (const mimeType of types) {
    const rate = mimeType.includes("opus") ? 32_000 : 64_000;
    for (const options of [{ mimeType, audioBitsPerSecond: rate }, { mimeType }]) {
      try {
        const recorder = new MediaRecorder(stream, options);
        const chunks: Blob[] = [];
        let size = 0;
        let failed = false;
        let finishing = false;
        // A timeslice bounds retained bytes. Only the complete container,
        // including the final dataavailable before stop, leaves this module.
        recorder.ondataavailable = ({ data }) => {
          size += data.size;
          if (size <= maxBytes) chunks.push(data);
          else if (!finishing) events.interrupted("Recording too large. Try a shorter phrase.");
        };
        recorder.onerror = () => {
          failed = true;
          if (!finishing) events.interrupted("Recording interrupted.");
        };
        recorder.onstop = () => events.interrupted("Microphone disconnected.");
        recorder.start(1000);
        return (discard: boolean): Promise<Blob> => {
          finishing = true;
          if (discard) {
            recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
            if (recorder.state !== "inactive") recorder.stop();
            return Promise.resolve(new Blob());
          }
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new TranscriptionError("invalid_audio")), 5000);
            recorder.onstop = () => {
              clearTimeout(timer);
              if (size > maxBytes) reject(new TranscriptionError("audio_too_large"));
              else if (!size || failed) reject(new TranscriptionError("invalid_audio"));
              else resolve(new Blob(chunks, { type: mimeType.split(";")[0] }));
            };
            recorder.stop();
          });
        };
      } catch {
        // Some engines accept the container but reject a bitrate hint.
      }
    }
  }
  throw new TranscriptionError("unsupported_audio");
}

export async function openRecorder(cap: SpeechCapability, signal: AbortSignal, events: RecorderEvents): Promise<Recording> {
  const types = supportedTypes(cap);
  if (!types.length) throw new TranscriptionError("unsupported_audio");
  signal.throwIfAborted();
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let clip: ReturnType<typeof beginClip> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const ended = () => events.interrupted("Microphone disconnected.");
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    clearInterval(timer);
    try { void clip?.(true); } catch { /* release tracks even if stop fails */ }
    clip = undefined;
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener("ended", ended);
      track.stop();
    }
    void context.close().catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    if (context.state === "suspended") void context.resume().catch(() => {});
    stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: { ideal: 1 }, echoCancellation: { ideal: true },
      noiseSuppression: { ideal: true }, autoGainControl: { ideal: true },
    } });
    if (closed) {
      for (const track of stream.getTracks()) track.stop();
      signal.throwIfAborted();
    }
    for (const track of stream.getTracks()) track.addEventListener("ended", ended);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    clip = beginClip(stream, types, cap.max_bytes, events);
    const started = performance.now();
    timer = setInterval(() => {
      try {
        analyser.getFloatTimeDomainData(samples);
        events.sample(dbFS(samples), performance.now() - started);
      } catch {
        events.interrupted("Could not measure microphone audio.");
      }
    }, 40);
    return {
      close,
      finish(rotate) {
        const result = clip!(false);
        clip = undefined;
        if (rotate) {
          try { clip = beginClip(stream!, types, cap.max_bytes, events); }
          catch { queueMicrotask(() => events.interrupted("Could not restart recording.")); }
        } else close();
        return result;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
