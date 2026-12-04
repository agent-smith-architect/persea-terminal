// Minimal same-origin Dedicated Web Worker timer for transport liveness.
//
// Chromium and Safari throttle Window.setTimeout to once per minute in
// background/occluded tabs, which starves the 10 s liveness ping against the
// front door's 20 s BrowserProofTimeout. Dedicated Worker timers are exempt
// from 1-minute Window intensive throttling, so posting a tick back to the
// main thread wakes TransportLiveness on schedule — while the actual
// PERSEA-LIVENESS/1 PING/PONG still runs on the main thread's WebSocket so
// a genuinely frozen page or sleeping device still expires at 20 s.

type WorkerCommand =
  | Readonly<{ type: "set"; id: number; delayMs: number }>
  | Readonly<{ type: "clear"; id: number }>;

type WorkerResponse =
  | Readonly<{ type: "ready" }>
  | Readonly<{ type: "fire"; id: number }>;

type WorkerScopeLike = Readonly<{
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerCommand>) => void): void;
  postMessage(message: WorkerResponse): void;
}>;

const workerScope = globalThis as unknown as WorkerScopeLike;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

workerScope.addEventListener("message", (event: MessageEvent<WorkerCommand>) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object" || typeof msg.id !== "number") return;
  if (msg.type === "clear") {
    const existing = timers.get(msg.id);
    if (existing !== undefined) {
      clearTimeout(existing);
      timers.delete(msg.id);
    }
    return;
  }
  if (msg.type === "set") {
    const existing = timers.get(msg.id);
    if (existing !== undefined) clearTimeout(existing);
    const delay = Number.isFinite(msg.delayMs) ? Math.max(0, Math.floor(msg.delayMs)) : 0;
    const handle = setTimeout(() => {
      timers.delete(msg.id);
      workerScope.postMessage({ type: "fire", id: msg.id });
    }, delay);
    timers.set(msg.id, handle);
  }
});

// Signal readiness immediately so the main thread can hand off any timers that
// were temporarily backed by Window.setTimeout while the worker script loaded.
workerScope.postMessage({ type: "ready" });
