import type { SpeechCapability } from "./capabilities";
import { dbFS } from "./dictation_vad";
import { TranscriptionError } from "./transcription_client";

export interface Recording {
  finish(rotate: boolean): Promise<Blob>;
  resume?(): void;
  close(): void;
}

export type AudioLevel = number | "duplicate" | undefined;
export type RecorderEvents = {
  // Missing measurements must never be treated as silence.
  sample(db: AudioLevel, elapsed: number, allZero?: boolean): void;
  interrupted(message: string, recover?: boolean): void;
};

const formats = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"];

function supportedTypes(cap: SpeechCapability): string[] {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined"
    || typeof MediaRecorder.isTypeSupported !== "function") return [];
  return formats.filter(type => cap.media_types.includes(type.split(";")[0]) && MediaRecorder.isTypeSupported(type));
}

export function canRecord(cap: SpeechCapability): boolean {
  return supportedTypes(cap).length > 0;
}

function beginClip(stream: MediaStream, types: string[], maxBytes: number, events: RecorderEvents, signal: AbortSignal) {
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
        let stopped = false;
        recorder.onstop = () => {
          stopped = true;
          events.interrupted("Microphone disconnected.", true);
        };
        recorder.start(1000);
        return (discard: boolean): Promise<Blob> => {
          finishing = true;
          if (discard) {
            recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
            if (recorder.state !== "inactive") recorder.stop();
            return Promise.resolve(new Blob());
          }
          return new Promise((resolve, reject) => {
            const cleanup = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", abort);
              recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
            };
            const abort = () => { cleanup(); reject(new TranscriptionError("invalid_audio")); };
            const timer = setTimeout(abort, 5000);
            signal.addEventListener("abort", abort, { once: true });
            const complete = () => {
              cleanup();
              if (size > maxBytes) reject(new TranscriptionError("audio_too_large"));
              else if (!size || failed) reject(new TranscriptionError("invalid_audio"));
              else resolve(new Blob(chunks, { type: mimeType.split(";")[0] }));
            };
            recorder.onstop = complete;
            // An ended track may have already stopped the recorder. Its
            // queued final dataavailable still precedes the stop event.
            if (stopped) complete();
            else if (recorder.state !== "inactive") {
              try { recorder.stop(); } catch { abort(); }
            }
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
  let context: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  let lastTime = 0;
  let mutedAt: number | undefined;
  let recovery = false;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let stream: MediaStream | undefined;
  let clip: ReturnType<typeof beginClip> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const ended = () => events.interrupted("Microphone disconnected.", true);
  const mute = () => { mutedAt ??= performance.now(); };
  const unmute = () => { mutedAt = undefined; recovery = true; };
  const resume = () => {
    // WebKit can leave resume pending indefinitely. Never await it.
    try { void context?.resume().catch(() => {}); } catch { /* use clock checks */ }
  };
  const stateChanged = () => {
    if (context?.state !== "running") {
      recovery = true;
      resume();
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    clearInterval(timer);
    listeners.abort();
    try { void clip?.(true); } catch { /* release tracks even if stop fails */ }
    clip = undefined;
    for (const track of stream?.getTracks() ?? []) {
      track.stop();
    }
    void context?.close().catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    // Start both APIs within transient user activation. MediaRecorder can
    // still capture a manual clip if Web Audio initialization fails.
    try {
      context = new AudioContext();
      resume();
    } catch { /* manual fallback */ }
    stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: { ideal: 1 }, echoCancellation: { ideal: true },
      noiseSuppression: { ideal: true }, autoGainControl: { ideal: true },
    } });
    if (closed) {
      for (const track of stream.getTracks()) track.stop();
      signal.throwIfAborted();
    }
    for (const track of stream.getTracks()) {
      if (track.readyState === "ended") throw new Error("Microphone disconnected");
      if (track.muted) mute();
      track.addEventListener("mute", mute, options);
      track.addEventListener("unmute", unmute, options);
      track.addEventListener("ended", ended, options);
    }
    if (context) {
      context.addEventListener("statechange", stateChanged, options);
      try {
        analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(analyser);
        lastTime = context.currentTime;
        if (context.state !== "running") resume();
      } catch { analyser = undefined; }
    }
    const samples = new Float32Array(1024);
    clip = beginClip(stream, types, cap.max_bytes, events, signal);
    const started = performance.now();
    let lastProgressAt = started;
    // Verify startup and recovery on the same bounded wall-clock ticks.
    // The encoder runs while the analyser proves its clock is advancing.
    let stalled = false;
    timer = setInterval(() => {
      const now = performance.now();
      if (mutedAt !== undefined && now - mutedAt >= 1500) {
        events.interrupted("Microphone muted. Recording stopped.", true);
        return;
      }
      const time = context?.currentTime ?? 0;
      const advanced = Number.isFinite(time) && time > lastTime;
      // A clock reset must catch up before stale samples count as progress.
      if (advanced) {
        lastProgressAt = now;
        lastTime = time;
      }
      let db: number | undefined;
      let allZero = false;
      const running = mutedAt === undefined && !recovery && context?.state === "running";
      // A quantized audio clock can repeat across several wall-clock ticks.
      // Keep the duration limit running without counting the same frame twice.
      if (running && analyser && !advanced && now - lastProgressAt < 160) {
        events.sample("duplicate", now - started);
        return;
      }
      if (running && analyser && advanced) {
        try {
          analyser.getFloatTimeDomainData(samples);
          allZero = samples.every(sample => sample === 0);
          const level = dbFS(samples);
          if (Number.isFinite(level)) db = level;
        } catch { /* keep enforcing recording limits without VAD */ }
      }
      if (db === undefined && mutedAt === undefined && !stalled) resume();
      stalled = db === undefined;
      recovery = false;
      events.sample(db, now - started, allZero);
    }, 40);
    return {
      close,
      resume() {
        if (context?.state !== "running") resume();
      },
      finish(rotate) {
        const result = clip!(false);
        clip = undefined;
        if (rotate) {
          try { clip = beginClip(stream!, types, cap.max_bytes, events, signal); }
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
