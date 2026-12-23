import { boundedFetch } from "./bounded_fetch";
import { normalizeAbsoluteDirPath } from "./terminal_links";

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const REALM_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const RETRY_BACKOFF_MS = 30_000;

// Cached per-realm home directory (`null` means the realm advertised no
// disclosed home directory; `undefined` means not yet loaded or transient error).
const cachedHomeDirs = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | undefined>>();
const failedAtMs = new Map<string, number>();

export function getRealmHomeDir(realm: string | undefined): string | undefined {
  if (!realm) return undefined;
  const val = cachedHomeDirs.get(realm);
  return typeof val === "string" ? val : undefined;
}

/**
 * Loads the realm's disclosed home directory once via `/api/files/roots`
 * (single-flight per realm). Caches definitive hits and absent responses for
 * the document lifetime; transient network/5xx/429 errors back off for 30s
 * before retrying automatically on subsequent link resolution or pane mount.
 */
export function ensureRealmHomeDirLoaded(
  realm: string | undefined,
  opts?: Readonly<{ fetcher?: FetchLike; onLoaded?: (homeDir: string | undefined) => void; now?: () => number }>,
): Promise<string | undefined> {
  if (!realm || !REALM_RE.test(realm)) return Promise.resolve(undefined);
  if (cachedHomeDirs.has(realm)) {
    const val = cachedHomeDirs.get(realm) ?? undefined;
    opts?.onLoaded?.(val);
    return Promise.resolve(val);
  }
  const existing = inFlight.get(realm);
  if (existing) {
    if (opts?.onLoaded) {
      void existing.then((val) => opts.onLoaded?.(val));
    }
    return existing;
  }
  const nowFn = opts?.now ?? Date.now;
  const lastFailed = failedAtMs.get(realm);
  if (lastFailed !== undefined && nowFn() - lastFailed < RETRY_BACKOFF_MS) {
    return Promise.resolve(undefined);
  }
  const fetcher = opts?.fetcher ?? boundedFetch;
  const req = (async (): Promise<string | undefined> => {
    try {
      const resp = await fetcher(`/api/files/roots?realm=${encodeURIComponent(realm)}`, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (resp.status === 403 || resp.status === 404) {
        failedAtMs.delete(realm);
        cachedHomeDirs.set(realm, null);
        return undefined;
      }
      if (!resp.ok) {
        failedAtMs.set(realm, nowFn());
        return undefined;
      }
      const body = (await resp.json()) as { home_dir?: unknown } | null;
      const rawHome = typeof body?.home_dir === "string" ? body.home_dir : undefined;
      const cleanHome = normalizeAbsoluteDirPath(rawHome);
      const valid = cleanHome && cleanHome !== "/" ? cleanHome : null;
      failedAtMs.delete(realm);
      cachedHomeDirs.set(realm, valid);
      return valid ?? undefined;
    } catch {
      failedAtMs.set(realm, nowFn());
      return undefined;
    } finally {
      inFlight.delete(realm);
    }
  })();
  inFlight.set(realm, req);
  if (opts?.onLoaded) {
    void req.then((val) => opts.onLoaded?.(val));
  }
  return req;
}

/** Test-only cache reset helper. */
export function resetRealmHomeDirCache(): void {
  cachedHomeDirs.clear();
  inFlight.clear();
  failedAtMs.clear();
}
