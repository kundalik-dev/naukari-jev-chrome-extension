// ---------------------------------------------------------------------------
// Backup files: the format, the validation, and the merge rules.
//
// Pure, like db.ts, so all of it is unit testable. A backup is an untrusted
// file - hand-edited, truncated, or somebody else's - and the pages assume
// their rows are well formed, so nothing is written until every row has been
// rebuilt field by field here. Rows that cannot be are dropped and counted.
// ---------------------------------------------------------------------------

import { mergeApplied, type AppliedRecord } from './applied.ts';
import type { Label } from './calibrate.ts';
import { mergeList, type CompanyRecord, type JobRecord } from './db.ts';
import {
  DEFAULT_SETTINGS, type DeepAnalysis, type JevAnswer, type JobCard, type Profile,
  type Range, type Settings, type Stats, type Verdict,
} from './types.ts';
import { naukriUrl } from './url.ts';

export const BACKUP_FORMAT = 'naukri-fit-backup';
export const BACKUP_VERSION = 1;

/** One entry per IndexedDB store, in the shape the store holds. */
export interface BackupStores {
  jobs: JobRecord[];
  companies: CompanyRecord[];
  cards: (JobCard & { seenAt: number })[];
  labels: { jobId: string; label: Label }[];
  answers: {
    key: string; jobId: string; model: string; profileVersion: string;
    answers: Record<string, JevAnswer>;
  }[];
  verdicts: { key: string; verdict: Verdict; scoredAt: number }[];
  analyses: { key: string; analysis: DeepAnalysis }[];
  applied: AppliedRecord[];
}
export type StoreName = keyof BackupStores;
export const STORE_NAMES: StoreName[] =
  ['jobs', 'companies', 'cards', 'labels', 'answers', 'verdicts', 'analyses', 'applied'];

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  /** apiKey is absent unless the user chose to include it. */
  settings: Partial<Settings>;
  stats: Stats;
  stores: BackupStores;
}

/** A checked file. A section is missing when the file did not carry it. */
export interface ParsedBackup {
  exportedAt: string | null;
  settings: Settings | null;
  hasApiKey: boolean;
  stats: Stats | null;
  stores: Partial<BackupStores>;
  /** Rows dropped because they were malformed. */
  skipped: number;
}

export type ImportMode = 'merge' | 'replace';

export function buildBackup(
  data: { settings: Settings; stats: Stats; stores: BackupStores },
  opts: { includeApiKey: boolean; now?: Date },
): BackupFile {
  const { apiKey, ...rest } = data.settings;
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: (opts.now ?? new Date()).toISOString(),
    settings: opts.includeApiKey && apiKey ? { ...rest, apiKey } : rest,
    stats: data.stats,
    stores: data.stores,
  };
}

// --- field readers --------------------------------------------------------

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strN = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const numN = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const num = (v: unknown, d = 0): number => numN(v) ?? d;
const bool = (v: unknown, d = false): boolean => (typeof v === 'boolean' ? v : d);
const strs = (v: unknown): string[] =>
  (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
  (allowed.includes(v as T) ? (v as T) : null);

const COLOURS = ['green', 'orange', 'red', 'grey'] as const;
const LABELS = ['green', 'orange', 'red'] as const;
const SENIORITY = ['under', 'match', 'over'] as const;

/** A usable link, '' for a row that never had one, or null for an unsafe one. */
function webUrl(v: unknown): string | null {
  const raw = str(v).trim();
  return raw ? naukriUrl(raw) || null : '';
}

function range(v: unknown): Range | null {
  return isObj(v) ? { min: numN(v['min']), max: numN(v['max']) } : null;
}

// --- row readers: a clean row, or null to drop it -------------------------

function readAnalysis(v: unknown): DeepAnalysis | null {
  if (!isObj(v) || !str(v['jobId'])) return null;
  return {
    jobId: str(v['jobId']),
    verdictLine: str(v['verdictLine']),
    matchedSkills: strs(v['matchedSkills']),
    missingSkills: strs(v['missingSkills']),
    seniorityRead: str(v['seniorityRead']),
    emphasise: strs(v['emphasise']),
    coverLine: str(v['coverLine']),
    ...(typeof v['raw'] === 'string' ? { raw: v['raw'] } : {}),
    analysedAt: num(v['analysedAt']),
    profileVersion: str(v['profileVersion']),
    costUsd: num(v['costUsd']),
  };
}

function readJob(v: unknown): JobRecord | null {
  if (!isObj(v)) return null;
  const url = webUrl(v['url']);
  const colour = oneOf(v['colour'], COLOURS);
  if (!str(v['jobId']) || !str(v['title']) || url === null || !colour) return null;
  return {
    jobId: str(v['jobId']), title: str(v['title']), url,
    company: str(v['company']), companyKey: str(v['companyKey']),
    postedBy: strN(v['postedBy']), locations: strs(v['locations']),
    experienceText: strN(v['experienceText']), salaryText: strN(v['salaryText']),
    skillTags: strs(v['skillTags']), teaser: strN(v['teaser']), postedAgo: strN(v['postedAgo']),
    colour, fitScore: numN(v['fitScore']), confidence: numN(v['confidence']),
    seniority: oneOf(v['seniority'], SENIORITY), dealbreakerProb: numN(v['dealbreakerProb']),
    reason: str(v['reason']), model: strN(v['model']), costUsd: num(v['costUsd']),
    profileVersion: str(v['profileVersion']), scoredAt: num(v['scoredAt']),
    analysis: readAnalysis(v['analysis']),
    hrEmails: strs(v['hrEmails']), phones: strs(v['phones']),
    notes: str(v['notes']), starred: bool(v['starred']), savedAt: num(v['savedAt']),
  };
}

function readCompany(v: unknown): CompanyRecord | null {
  if (!isObj(v) || !str(v['key']) || !str(v['name'])) return null;
  return {
    key: str(v['key']), name: str(v['name']),
    type: oneOf(v['type'], ['product', 'service', 'c2h', 'unknown'] as const) ?? 'unknown',
    typeSource: oneOf(v['typeSource'], ['auto', 'user', 'model'] as const) ?? 'auto',
    typeReason: str(v['typeReason']), typeStrong: bool(v['typeStrong']),
    typeConfidence: numN(v['typeConfidence']),
    hrEmails: strs(v['hrEmails']), phones: strs(v['phones']), postedBy: strs(v['postedBy']),
    notes: str(v['notes']), jobCount: num(v['jobCount']),
    firstSeenAt: num(v['firstSeenAt']), updatedAt: num(v['updatedAt']),
  };
}

function readCard(v: unknown): BackupStores['cards'][number] | null {
  if (!isObj(v)) return null;
  const url = webUrl(v['url']);
  if (!str(v['jobId']) || !str(v['title']) || url === null) return null;
  return {
    jobId: str(v['jobId']), title: str(v['title']), url, company: str(v['company']),
    postedBy: strN(v['postedBy']), companyRating: numN(v['companyRating']),
    reviewCount: numN(v['reviewCount']), experienceText: strN(v['experienceText']),
    experienceYears: range(v['experienceYears']), salaryText: strN(v['salaryText']),
    salaryLpa: range(v['salaryLpa']),
    workMode: oneOf(v['workMode'], ['Remote', 'Hybrid', 'On-site'] as const),
    locations: strs(v['locations']), skillTags: strs(v['skillTags']),
    teaser: strN(v['teaser']), postedAgo: strN(v['postedAgo']), seenAt: num(v['seenAt']),
  };
}

function readLabel(v: unknown): BackupStores['labels'][number] | null {
  if (!isObj(v)) return null;
  const label = oneOf(v['label'], LABELS);
  return str(v['jobId']) && label ? { jobId: str(v['jobId']), label } : null;
}

function readAnswer(v: unknown): JevAnswer | null {
  if (!isObj(v)) return null;
  const confidence = numN(v['confidence']);
  const conf = confidence === null ? {} : { confidence };
  const probabilities = Object.fromEntries(
    Object.entries(isObj(v['probabilities']) ? v['probabilities'] : {})
      .filter((e): e is [string, number] => numN(e[1]) !== null));
  if (v['type'] === 'score' && numN(v['score']) !== null) {
    return { type: 'score', score: num(v['score']), probabilities, ...conf };
  }
  if (v['type'] === 'choice' && str(v['choice'])) {
    return { type: 'choice', choice: str(v['choice']), probabilities, ...conf };
  }
  if (v['type'] === 'noul' && numN(v['noul']) !== null) {
    return { type: 'noul', noul: num(v['noul']), ...conf };
  }
  return v['type'] === 'refusal' ? { type: 'refusal' } : null;
}

function readAnswers(v: unknown): BackupStores['answers'][number] | null {
  if (!isObj(v) || !str(v['key']) || !str(v['jobId']) || !isObj(v['answers'])) return null;
  const answers: Record<string, JevAnswer> = {};
  for (const [q, raw] of Object.entries(v['answers'])) {
    const a = readAnswer(raw);
    // A half-read answer set would skew the fit; better to re-score the card.
    if (!a) return null;
    answers[q] = a;
  }
  return {
    key: str(v['key']), jobId: str(v['jobId']), model: str(v['model']),
    profileVersion: str(v['profileVersion']), answers,
  };
}

function readVerdict(v: unknown): BackupStores['verdicts'][number] | null {
  if (!isObj(v) || !str(v['key']) || !isObj(v['verdict'])) return null;
  const r = v['verdict'];
  const colour = oneOf(r['colour'], COLOURS);
  if (!str(r['jobId']) || !colour) return null;
  return {
    key: str(v['key']),
    scoredAt: num(v['scoredAt']),
    verdict: {
      jobId: str(r['jobId']), colour, fitScore: numN(r['fitScore']),
      confidence: numN(r['confidence']), seniority: oneOf(r['seniority'], SENIORITY),
      dealbreakerProb: numN(r['dealbreakerProb']), reason: str(r['reason']),
      scoredAt: num(r['scoredAt']), profileVersion: str(r['profileVersion']),
      ...(typeof r['model'] === 'string' ? { model: r['model'] } : {}),
      costUsd: num(r['costUsd']),
    },
  };
}

function readAnalysisRow(v: unknown): BackupStores['analyses'][number] | null {
  if (!isObj(v) || !str(v['key'])) return null;
  const analysis = readAnalysis(v['analysis']);
  return analysis ? { key: str(v['key']), analysis } : null;
}

function readApplied(v: unknown): AppliedRecord | null {
  if (!isObj(v) || !str(v['jobId'])) return null;
  const status = oneOf(v['status'], ['applied', 'clicked', 'dismissed'] as const);
  const via = oneOf(v['via'], ['naukri', 'company', 'manual'] as const);
  return status && via ? { jobId: str(v['jobId']), status, via, at: num(v['at']) } : null;
}

const READERS: { [K in StoreName]: (v: unknown) => BackupStores[K][number] | null } = {
  jobs: readJob, companies: readCompany, cards: readCard, labels: readLabel,
  answers: readAnswers, verdicts: readVerdict, analyses: readAnalysisRow,
  applied: readApplied,
};

function readProfile(v: unknown): Profile | null {
  if (!isObj(v)) return null;
  const c = isObj(v['hardConstraints']) ? v['hardConstraints'] : {};
  return {
    yearsExperience: numN(v['yearsExperience']), currentTitle: strN(v['currentTitle']),
    baseLocation: strN(v['baseLocation']),
    skillsStrong: strs(v['skillsStrong']), skillsRusty: strs(v['skillsRusty']),
    hardConstraints: {
      locationsAllowed: strs(c['locationsAllowed']), relocation: bool(c['relocation']),
      minSalaryLpa: numN(c['minSalaryLpa']), excludedRoleTypes: strs(c['excludedRoleTypes']),
      noNightShift: bool(c['noNightShift']),
    },
    targetRoles: strs(v['targetRoles']), companyPreference: strN(v['companyPreference']),
  };
}

function readSettings(v: Obj): Settings {
  const d = DEFAULT_SETTINGS;
  const t = isObj(v['thresholds']) ? v['thresholds'] : {};
  return {
    apiKey: str(v['apiKey']),
    jevModel: str(v['jevModel']) || d.jevModel,
    chatModel: str(v['chatModel']) || d.chatModel,
    profileMarkdown: str(v['profileMarkdown']),
    profileJson: readProfile(v['profileJson']),
    profileVersion: str(v['profileVersion']),
    thresholds: {
      green: num(t['green'], d.thresholds.green),
      orange: num(t['orange'], d.thresholds.orange),
      minConfidence: num(t['minConfidence'], d.thresholds.minConfidence),
      dealbreaker: num(t['dealbreaker'], d.thresholds.dealbreaker),
    },
    enabled: bool(v['enabled'], d.enabled),
    fadeRed: bool(v['fadeRed'], d.fadeRed),
    hideRed: bool(v['hideRed'], d.hideRed),
    offlineMode: bool(v['offlineMode'], d.offlineMode),
    captureEnabled: bool(v['captureEnabled'], d.captureEnabled),
    captureContacts: bool(v['captureContacts'], d.captureContacts),
  };
}

function readStats(v: Obj): Stats {
  const c = isObj(v['byColour']) ? v['byColour'] : {};
  return {
    scored: num(v['scored']), cacheHits: num(v['cacheHits']), errors: num(v['errors']),
    totalCostUsd: num(v['totalCostUsd']),
    byColour: {
      green: num(c['green']), orange: num(c['orange']), red: num(c['red']), grey: num(c['grey']),
    },
  };
}

/**
 * Check a backup file and rebuild its contents. Throws, with a message fit to
 * show the user, when the file as a whole cannot be used.
 *
 * Also reads the older jobs-and-companies file that the Saved jobs page
 * exports; its other sections are simply absent.
 */
export function parseBackup(text: string): ParsedBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON. It may be damaged or incomplete.');
  }
  if (!isObj(raw)) throw new Error('That file is not a Naukri Job Fit backup.');

  let source: Obj;
  if (raw['format'] === BACKUP_FORMAT) {
    const version = numN(raw['version']);
    if (version === null || version < 1) throw new Error('That backup has no readable version.');
    if (version > BACKUP_VERSION) {
      throw new Error('That backup was made by a newer version of this extension. Update it first.');
    }
    if (!isObj(raw['stores'])) throw new Error('That backup is incomplete: it holds no data.');
    source = raw['stores'];
  } else if (raw['format'] === undefined && Array.isArray(raw['jobs']) && Array.isArray(raw['companies'])) {
    source = { jobs: raw['jobs'], companies: raw['companies'] };
  } else {
    throw new Error('That file is not a Naukri Job Fit backup.');
  }

  let skipped = 0;
  const stores: Partial<BackupStores> = {};
  const read = <K extends StoreName>(name: K): void => {
    const rows = source[name];
    if (rows === undefined) return;
    if (!Array.isArray(rows)) throw new Error(`That backup is damaged: "${name}" is not a list.`);
    const good: BackupStores[K][number][] = [];
    for (const row of rows) {
      const clean = READERS[name](row);
      if (clean) good.push(clean);
      else skipped++;
    }
    // If nothing at all survived, importing would only wipe or do nothing.
    if (rows.length && !good.length) {
      throw new Error(`That backup is damaged: none of its "${name}" entries can be read.`);
    }
    stores[name] = good as BackupStores[K];
  };
  STORE_NAMES.forEach((n) => read(n));

  const settings = isObj(raw['settings']) ? readSettings(raw['settings']) : null;
  return {
    exportedAt: strN(raw['exportedAt']),
    settings,
    hasApiKey: Boolean(settings?.apiKey),
    stats: isObj(raw['stats']) ? readStats(raw['stats']) : null,
    stores,
    skipped,
  };
}

// --- merging --------------------------------------------------------------

/** Both notes when they differ, so neither side's writing is lost. */
function mergeNotes(mine: string, theirs: string): string {
  if (!theirs || mine.includes(theirs)) return mine;
  if (!mine || theirs.includes(mine)) return theirs;
  return `${mine}\n\n${theirs}`;
}

/** The earlier of two timestamps, ignoring 0, which means "not recorded". */
const earliest = (a: number, b: number): number => (a && b ? Math.min(a, b) : a || b);

function newerAnalysis(a: DeepAnalysis | null, b: DeepAnalysis | null): DeepAnalysis | null {
  return a && b ? (b.analysedAt > a.analysedAt ? b : a) : a ?? b;
}

/** Newest score wins; what the user added survives from both sides. */
export function mergeJob(mine: JobRecord, theirs: JobRecord): JobRecord {
  return {
    ...(theirs.scoredAt > mine.scoredAt ? theirs : mine),
    analysis: newerAnalysis(mine.analysis, theirs.analysis),
    hrEmails: mergeList(mine.hrEmails, theirs.hrEmails),
    phones: mergeList(mine.phones, theirs.phones),
    notes: mergeNotes(mine.notes, theirs.notes),
    starred: mine.starred || theirs.starred,
    savedAt: earliest(mine.savedAt, theirs.savedAt),
  };
}

/** A type set by hand beats the model's, which beats the keyword rules'. */
export function mergeCompany(mine: CompanyRecord, theirs: CompanyRecord): CompanyRecord {
  const rank = { auto: 0, model: 1, user: 2 };
  const diff = rank[theirs.typeSource] - rank[mine.typeSource];
  const t = diff > 0 || (diff === 0 && theirs.updatedAt > mine.updatedAt) ? theirs : mine;
  return {
    ...mine,
    type: t.type, typeSource: t.typeSource, typeReason: t.typeReason,
    typeStrong: t.typeStrong, typeConfidence: t.typeConfidence,
    hrEmails: mergeList(mine.hrEmails, theirs.hrEmails),
    phones: mergeList(mine.phones, theirs.phones),
    postedBy: mergeList(mine.postedBy, theirs.postedBy),
    notes: mergeNotes(mine.notes, theirs.notes),
    firstSeenAt: earliest(mine.firstSeenAt, theirs.firstSeenAt),
    updatedAt: Math.max(mine.updatedAt, theirs.updatedAt),
  };
}

/** How a row already here combines with the backup's row of the same key. */
export const MERGERS: {
  [K in StoreName]: (mine: BackupStores[K][number], theirs: BackupStores[K][number]) => BackupStores[K][number]
} = {
  jobs: mergeJob,
  companies: mergeCompany,
  cards: (a, b) => (b.seenAt > a.seenAt ? b : a),
  labels: (a) => a,
  answers: (a) => a,
  verdicts: (a, b) => (b.scoredAt > a.scoredAt ? b : a),
  analyses: (a, b) => (b.analysis.analysedAt > a.analysis.analysedAt ? b : a),
  applied: mergeApplied,
};

/**
 * The settings to end up with, or null to leave them alone.
 *
 * Merging keeps yours, unless this browser has no profile yet: then it is a
 * fresh install, and restoring everything but the profile would be useless.
 * A key already here is never blanked by a backup that carries none.
 */
export function settingsAfterImport(
  current: Settings, parsed: ParsedBackup, mode: ImportMode,
): Settings | null {
  if (!parsed.settings) return null;
  const fresh = !current.profileJson && !current.profileMarkdown.trim();
  if (mode === 'merge' && !fresh) return null;
  const apiKey = mode === 'merge'
    ? current.apiKey || parsed.settings.apiKey
    : parsed.settings.apiKey || current.apiKey;
  return { ...parsed.settings, apiKey };
}
