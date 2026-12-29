import {
  DEFAULT_SETTINGS, type Colour, type DeepAnalysis, type JevAnswer, type JobCard,
  type Settings, type Stats, type Verdict,
} from '../shared/types.ts';
import { mergeApplied, type AppliedRecord } from '../shared/applied.ts';
import type { Label } from '../shared/calibrate.ts';
import {
  companyKey, inferCompanyType, mergeList,
  type CompanyRecord, type CompanyType, type JobRecord,
} from '../shared/db.ts';
import {
  MERGERS, STORE_NAMES, settingsAfterImport,
  type BackupStores, type ImportMode, type ParsedBackup, type StoreName,
} from '../shared/backup.ts';

// ---------------------------------------------------------------------------
// Persistence. Two stores, on purpose:
//   chrome.storage.local - settings and counters (small, synchronous-ish API)
//   IndexedDB            - verdict and analysis cache (can grow to thousands)
// ---------------------------------------------------------------------------

const DB_NAME = 'naukri-jev';
const DB_VERSION = 4;
const VERDICTS = 'verdicts';
const ANALYSES = 'analyses';
/** Every card the extension has seen, so calibration has a corpus to label. */
const CARDS = 'cards';
/** Raw Jev answers kept for calibration, so re-fitting never re-pays. */
const ANSWERS = 'answers';
const LABELS = 'labels';
/** The user's own saved-job database: one row per job they had scored. */
const JOBS = 'jobs';
/** One row per company, keyed by the normalised name so it stays unique. */
const COMPANIES = 'companies';
/**
 * Jobs applied to. Its own store rather than a field on the job row, because
 * an application can be seen before the job has ever been scored.
 */
const APPLIED = 'applied';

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
      if (!db.objectStoreNames.contains(CARDS)) {
        db.createObjectStore(CARDS, { keyPath: 'jobId' }).createIndex('seenAt', 'seenAt');
      }
      if (!db.objectStoreNames.contains(ANSWERS)) {
        db.createObjectStore(ANSWERS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(LABELS)) {
        db.createObjectStore(LABELS, { keyPath: 'jobId' });
      }
      if (!db.objectStoreNames.contains(JOBS)) {
        const s = db.createObjectStore(JOBS, { keyPath: 'jobId' });
        s.createIndex('scoredAt', 'scoredAt');
        s.createIndex('companyKey', 'companyKey');
      }
      if (!db.objectStoreNames.contains(APPLIED)) {
        db.createObjectStore(APPLIED, { keyPath: 'jobId' });
      }
      if (!db.objectStoreNames.contains(COMPANIES)) {
        db.createObjectStore(COMPANIES, { keyPath: 'key' }).createIndex('name', 'name');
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
  // Labels and the card corpus deliberately survive a cache clear: they are
  // the user's own work, not a cache.
  for (const store of [VERDICTS, ANALYSES]) {
    await tx(store, 'readwrite', (s) => s.clear()).catch(() => {});
  }
}

// --- calibration corpus ---------------------------------------------------

function all<T>(store: string): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll()).catch(() => []);
}

/**
 * Remember a card the user scrolled past. This is what makes in-extension
 * calibration possible without scraping anything separately: browsing Naukri
 * normally IS the corpus capture.
 */
export async function rememberCard(card: JobCard): Promise<void> {
  try {
    await tx(CARDS, 'readwrite', (s) => s.put({ ...card, seenAt: Date.now() }));
  } catch { /* best-effort */ }
}

export const getCards = () => all<JobCard & { seenAt: number }>(CARDS);

export async function countCards(): Promise<number> {
  return tx<number>(CARDS, 'readonly', (s) => s.count()).catch(() => 0);
}

export async function getLabels(): Promise<Record<string, Label>> {
  const rows = await all<{ jobId: string; label: Label }>(LABELS);
  return Object.fromEntries(rows.map((r) => [r.jobId, r.label]));
}

export async function setLabel(jobId: string, label: Label | null): Promise<void> {
  if (label === null) {
    await tx(LABELS, 'readwrite', (s) => s.delete(jobId)).catch(() => {});
    return;
  }
  await tx(LABELS, 'readwrite', (s) => s.put({ jobId, label })).catch(() => {});
}

export async function clearLabels(): Promise<void> {
  await tx(LABELS, 'readwrite', (s) => s.clear()).catch(() => {});
}

const answerKey = (jobId: string, model: string, profileVersion: string) =>
  `${jobId}:${model}:${profileVersion}`;

export async function getAnswers(
  model: string,
  profileVersion: string,
): Promise<Record<string, Record<string, JevAnswer>>> {
  const rows = await all<{ key: string; jobId: string; model: string; profileVersion: string; answers: Record<string, JevAnswer> }>(ANSWERS);
  const out: Record<string, Record<string, JevAnswer>> = {};
  for (const r of rows) {
    if (r.model === model && r.profileVersion === profileVersion) out[r.jobId] = r.answers;
  }
  return out;
}

export async function putAnswers(
  jobId: string,
  model: string,
  profileVersion: string,
  answers: Record<string, JevAnswer>,
): Promise<void> {
  await tx(ANSWERS, 'readwrite', (s) =>
    s.put({ key: answerKey(jobId, model, profileVersion), jobId, model, profileVersion, answers }),
  ).catch(() => {});
}

export async function clearCorpus(): Promise<void> {
  for (const store of [CARDS, ANSWERS, LABELS]) {
    await tx(store, 'readwrite', (s) => s.clear()).catch(() => {});
  }
}

// --- saved jobs -----------------------------------------------------------
//
// This is the user's own record, not a cache: clearing cached verdicts, or
// re-fitting thresholds, must leave it alone. Only an explicit "clear" here,
// or deleting a row on the Saved jobs page, removes anything.

export const getJobs = () => all<JobRecord>(JOBS);

export const getJob = (jobId: string) =>
  tx<JobRecord | undefined>(JOBS, 'readonly', (s) => s.get(jobId)).catch(() => undefined);

/**
 * Write a scored job.
 *
 * Re-scoring a job the user has already seen must not wipe what they added to
 * it, so notes, stars and any contacts already on the row are carried over,
 * and the deep analysis survives a plain re-score that has none of its own.
 */
export async function putJob(rec: JobRecord): Promise<void> {
  try {
    const prev = await getJob(rec.jobId);
    const merged: JobRecord = prev
      ? {
          ...rec,
          notes: prev.notes || rec.notes,
          starred: prev.starred || rec.starred,
          analysis: rec.analysis ?? prev.analysis,
          hrEmails: mergeList(prev.hrEmails, rec.hrEmails),
          phones: mergeList(prev.phones, rec.phones),
          savedAt: prev.savedAt,
        }
      : rec;
    await tx(JOBS, 'readwrite', (s) => s.put(merged));
  } catch { /* capture is best-effort: it must never break scoring */ }
}

/** Patch the fields the Saved jobs page lets the user edit. */
export async function patchJob(jobId: string, patch: Partial<JobRecord>): Promise<JobRecord | null> {
  const prev = await getJob(jobId);
  if (!prev) return null;
  const next = { ...prev, ...patch, jobId: prev.jobId };
  await tx(JOBS, 'readwrite', (s) => s.put(next)).catch(() => {});
  return next;
}

export async function deleteJob(jobId: string): Promise<void> {
  await tx(JOBS, 'readwrite', (s) => s.delete(jobId)).catch(() => {});
  await tx(APPLIED, 'readwrite', (s) => s.delete(jobId)).catch(() => {});
}

// --- applications ---------------------------------------------------------

export const getApplied = () => all<AppliedRecord>(APPLIED);

/** Merge evidence in. Read and write share a transaction, so two pages reporting at once cannot undo each other. */
export async function addApplied(records: AppliedRecord[]): Promise<boolean> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let changed = false;
    const t = db.transaction(APPLIED, 'readwrite');
    const store = t.objectStore(APPLIED);
    for (const r of records) {
      const req = store.get(r.jobId);
      req.onsuccess = () => {
        const prev = req.result as AppliedRecord | undefined;
        const next = mergeApplied(prev, r);
        if (next !== prev) { changed = true; store.put(next); }
      };
    }
    t.oncomplete = () => resolve(changed);
    t.onabort = () => reject(t.error);
  });
}

export async function setApplied(record: AppliedRecord): Promise<void> {
  await tx(APPLIED, 'readwrite', (s) => s.put(record));
}

// --- companies ------------------------------------------------------------

export const getCompanies = () => all<CompanyRecord>(COMPANIES);

export const getCompany = (key: string) =>
  tx<CompanyRecord | undefined>(COMPANIES, 'readonly', (s) => s.get(key)).catch(() => undefined);

/**
 * Add or update the company behind a job we just captured.
 *
 * `jobCount` is not incremented here: it is recomputed from the jobs store by
 * `refreshCompanyCounts`, so deleting a job cannot leave a count that drifts.
 * A type the user set by hand is never overwritten by inference.
 */
export async function captureCompany(input: {
  name: string;
  postedBy?: string | null;
  text?: string;
  emails?: string[];
  phones?: string[];
}): Promise<void> {
  const name = input.name.trim();
  if (!name) return;
  const key = companyKey(name);
  if (!key) return;

  try {
    const prev = await getCompany(key);
    const now = Date.now();
    const guess = inferCompanyType({ company: name, postedBy: input.postedBy, text: input.text });

    // A type the user set, or one the model was paid to settle, is final. Also
    // keep an existing answer rather than letting a vaguer later posting
    // downgrade it to 'unknown'.
    const keepType = Boolean(prev) &&
      (prev!.typeSource === 'user' || prev!.typeSource === 'model' || guess.type === 'unknown');
    const type: CompanyType = keepType ? prev!.type : guess.type;

    const next: CompanyRecord = {
      key,
      name: prev?.name ?? name,
      type,
      typeSource: prev?.typeSource ?? 'auto',
      typeReason: keepType ? prev!.typeReason : guess.reason,
      typeStrong: keepType ? (prev!.typeStrong ?? false) : guess.strong,
      typeConfidence: keepType ? (prev!.typeConfidence ?? null) : null,
      hrEmails: mergeList(prev?.hrEmails ?? [], input.emails ?? []),
      phones: mergeList(prev?.phones ?? [], input.phones ?? []),
      postedBy: mergeList(prev?.postedBy ?? [], input.postedBy ? [input.postedBy] : []),
      notes: prev?.notes ?? '',
      jobCount: prev?.jobCount ?? 0,
      firstSeenAt: prev?.firstSeenAt ?? now,
      updatedAt: now,
    };
    await tx(COMPANIES, 'readwrite', (s) => s.put(next));
  } catch { /* best-effort */ }
}

/** Save a company the user added or edited on the page. Their type wins. */
export async function upsertCompany(
  patch: Partial<CompanyRecord> & { name: string },
): Promise<CompanyRecord> {
  const key = patch.key || companyKey(patch.name);
  const prev = await getCompany(key);
  const now = Date.now();
  const next: CompanyRecord = {
    key,
    name: patch.name.trim() || prev?.name || key,
    type: patch.type ?? prev?.type ?? 'unknown',
    typeSource: 'user',
    typeReason: '',
    // A human answer is as decisive as it gets, so nothing re-opens it.
    typeStrong: true,
    typeConfidence: null,
    hrEmails: patch.hrEmails ?? prev?.hrEmails ?? [],
    phones: patch.phones ?? prev?.phones ?? [],
    postedBy: patch.postedBy ?? prev?.postedBy ?? [],
    notes: patch.notes ?? prev?.notes ?? '',
    jobCount: prev?.jobCount ?? 0,
    firstSeenAt: prev?.firstSeenAt ?? now,
    updatedAt: now,
  };
  await tx(COMPANIES, 'readwrite', (s) => s.put(next));
  return next;
}

/** Record the model's verdict on a company's type. */
export async function setCompanyType(
  key: string,
  v: { type: CompanyType; reason: string; confidence: number | null },
): Promise<void> {
  const prev = await getCompany(key);
  if (!prev) return;
  // Raced with a user edit while the batch was in flight: theirs wins.
  if (prev.typeSource === 'user') return;
  await tx(COMPANIES, 'readwrite', (s) => s.put({
    ...prev,
    type: v.type,
    typeSource: 'model' as const,
    typeReason: v.reason,
    // The model has spoken; the rules must not re-open it on the next card.
    typeStrong: true,
    typeConfidence: v.confidence,
    updatedAt: Date.now(),
  })).catch(() => {});
}

export async function deleteCompany(key: string): Promise<void> {
  await tx(COMPANIES, 'readwrite', (s) => s.delete(key)).catch(() => {});
}

/** Recompute every company's job count from the jobs store. */
export async function refreshCompanyCounts(): Promise<CompanyRecord[]> {
  const [jobs, companies] = await Promise.all([getJobs(), getCompanies()]);
  const counts = new Map<string, number>();
  for (const j of jobs) counts.set(j.companyKey, (counts.get(j.companyKey) ?? 0) + 1);

  const out: CompanyRecord[] = [];
  for (const c of companies) {
    const n = counts.get(c.key) ?? 0;
    if (n !== c.jobCount) {
      const next = { ...c, jobCount: n };
      await tx(COMPANIES, 'readwrite', (s) => s.put(next)).catch(() => {});
      out.push(next);
    } else {
      out.push(c);
    }
  }
  return out;
}

export async function clearDb(what: 'jobs' | 'companies' | 'all'): Promise<void> {
  const stores = what === 'all' ? [JOBS, APPLIED, COMPANIES] : what === 'jobs' ? [JOBS, APPLIED] : [COMPANIES];
  for (const store of stores) {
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

// --- backup ---------------------------------------------------------------
//
// Called from the Settings page directly rather than through the worker: a
// full backup can outgrow the 64 MB limit on extension messages, and the
// worker can be stopped partway. Unlike the cache helpers above, nothing here
// swallows an error - a backup that silently came out empty is worse than none.

const STORE_OF: Record<StoreName, string> = {
  jobs: JOBS, companies: COMPANIES, cards: CARDS, labels: LABELS,
  answers: ANSWERS, verdicts: VERDICTS, analyses: ANALYSES, applied: APPLIED,
};

/** Every row of every store, read in one transaction so they agree. */
export async function dumpStores(): Promise<BackupStores> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(Object.values(STORE_OF), 'readonly');
    const out: Record<string, unknown[]> = {};
    for (const name of STORE_NAMES) {
      const req = t.objectStore(STORE_OF[name]).getAll();
      req.onsuccess = () => { out[name] = req.result; };
    }
    t.oncomplete = () => resolve(out as unknown as BackupStores);
    t.onabort = () => reject(t.error ?? new Error('Could not read the database'));
  });
}

/**
 * Write a checked backup. All stores change in one transaction, so a failure
 * partway (a full disk, say) leaves the existing data exactly as it was.
 * Sections the file did not carry are left alone, even when replacing.
 */
async function restoreStores(stores: Partial<BackupStores>, mode: ImportMode): Promise<void> {
  const names = STORE_NAMES.filter((n) => stores[n]);
  if (!names.length) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(names.map((n) => STORE_OF[n]), 'readwrite');
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error ?? new Error('The import was cancelled'));

    const write = <K extends StoreName>(name: K): void => {
      const store = t.objectStore(STORE_OF[name]);
      const merge = MERGERS[name];
      if (mode === 'replace') store.clear();
      for (const row of stores[name] as BackupStores[K][number][]) {
        // Reading back even when replacing means a key repeated within the
        // file is combined rather than silently dropped.
        const req = store.get((row as unknown as Record<string, string>)[store.keyPath as string]!);
        req.onsuccess = () => {
          const mine = req.result as BackupStores[K][number] | undefined;
          store.put(mine ? merge(mine, row) : row);
        };
      }
    };
    names.forEach((n) => write(n));
  });
}

export async function importBackup(parsed: ParsedBackup, mode: ImportMode): Promise<void> {
  const [current, stats] = await Promise.all([getSettings(), getStats()]);
  await restoreStores(parsed.stores, mode);
  await refreshCompanyCounts();

  const settings = settingsAfterImport(current, parsed, mode);
  // Counters are not added together: importing twice would double them.
  const useStats = parsed.stats && (mode === 'replace' || stats.scored === 0);
  await chrome.storage.local.set({
    ...(settings ? { settings } : {}),
    ...(useStats ? { stats: parsed.stats } : {}),
    // Tells an open Saved jobs page to reload.
    importedAt: Date.now(),
  });
}
