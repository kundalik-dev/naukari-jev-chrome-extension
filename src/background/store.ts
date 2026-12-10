import {
  DEFAULT_SETTINGS, type Colour, type DeepAnalysis, type Settings, type Stats, type Verdict,
} from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Persistence. Two stores, on purpose:
//   chrome.storage.local - settings and counters (small, synchronous-ish API)
//   IndexedDB            - verdict and analysis cache (can grow to thousands)
// ---------------------------------------------------------------------------

const DB_NAME = 'naukri-jev';
const DB_VERSION = 1;
const VERDICTS = 'verdicts';
const ANALYSES = 'analyses';

/** Verdicts older than this are re-scored: listings get edited and filled. */
export const TTL_MS = 14 * 24 * 60 * 60 * 1000;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VERDICTS)) {
        db.createObjectStore(VERDICTS, { keyPath: 'key' }).createIndex('scoredAt', 'scoredAt');
      }
      if (!db.objectStoreNames.contains(ANALYSES)) {
        db.createObjectStore(ANALYSES, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

/**
 * Cache key includes the profile hash, so editing your profile silently
 * invalidates every cached verdict instead of showing stale colours.
 */
export const cacheKey = (jobId: string, profileVersion: string) => `${jobId}:${profileVersion}`;

export async function getCachedVerdict(jobId: string, profileVersion: string): Promise<Verdict | null> {
  try {
    const row = await tx<{ key: string; verdict: Verdict; scoredAt: number } | undefined>(
      VERDICTS, 'readonly', (s) => s.get(cacheKey(jobId, profileVersion)));
    if (!row) return null;
    if (Date.now() - row.scoredAt > TTL_MS) return null;
    // Never serve a cached error as if it were a real verdict.
    if (row.verdict.colour === 'grey' && row.verdict.fitScore === null) return null;
    return row.verdict;
  } catch {
    return null; // a broken cache must never block scoring
  }
}

export async function putVerdict(v: Verdict): Promise<void> {
  try {
    await tx(VERDICTS, 'readwrite', (s) =>
      s.put({ key: cacheKey(v.jobId, v.profileVersion), verdict: v, scoredAt: v.scoredAt }));
  } catch { /* cache writes are best-effort */ }
}

export async function getCachedAnalysis(jobId: string, profileVersion: string): Promise<DeepAnalysis | null> {
  try {
    const row = await tx<{ key: string; analysis: DeepAnalysis } | undefined>(
      ANALYSES, 'readonly', (s) => s.get(cacheKey(jobId, profileVersion)));
    return row?.analysis ?? null;
  } catch {
    return null;
  }
}

export async function putAnalysis(a: DeepAnalysis): Promise<void> {
  try {
    await tx(ANALYSES, 'readwrite', (s) =>
      s.put({ key: cacheKey(a.jobId, a.profileVersion), analysis: a }));
  } catch { /* best-effort */ }
}

export async function clearCache(): Promise<void> {
  for (const store of [VERDICTS, ANALYSES]) {
    await tx(store, 'readwrite', (s) => s.clear()).catch(() => {});
  }
}

// --- settings -------------------------------------------------------------

export async function getSettings(): Promise<Settings> {
  const raw = await chrome.storage.local.get('settings');
  const stored = (raw['settings'] ?? {}) as Partial<Settings>;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    thresholds: { ...DEFAULT_SETTINGS.thresholds, ...(stored.thresholds ?? {}) },
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

/**
 * Stable hash of the parsed profile. Key order is normalised first so that
 * re-parsing the same Markdown does not invalidate the cache spuriously.
 */
export async function hashProfile(profile: unknown): Promise<string> {
  const canonical = JSON.stringify(profile, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- stats ----------------------------------------------------------------

const ZERO: Stats = {
  scored: 0, cacheHits: 0, errors: 0, totalCostUsd: 0,
  byColour: { green: 0, orange: 0, red: 0, grey: 0 },
};

export async function getStats(): Promise<Stats> {
  const raw = await chrome.storage.local.get('stats');
  const s = (raw['stats'] ?? {}) as Partial<Stats>;
  return { ...ZERO, ...s, byColour: { ...ZERO.byColour, ...(s.byColour ?? {}) } };
}

export async function bumpStats(patch: {
  scored?: number; cacheHits?: number; errors?: number; cost?: number; colour?: Colour;
}): Promise<void> {
  const s = await getStats();
  s.scored += patch.scored ?? 0;
  s.cacheHits += patch.cacheHits ?? 0;
  s.errors += patch.errors ?? 0;
  s.totalCostUsd += patch.cost ?? 0;
  if (patch.colour) s.byColour[patch.colour] += 1;
  await chrome.storage.local.set({ stats: s });
}

export async function resetStats(): Promise<void> {
  await chrome.storage.local.set({ stats: ZERO });
}
