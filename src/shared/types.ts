// ---------------------------------------------------------------------------
// Job data scraped from Naukri's own rendered DOM.
// Nothing here comes from Naukri's jobapi endpoints: those are reCAPTCHA-gated
// and replaying them is both off-limits and brittle. See PLAN.md §1.2.
// ---------------------------------------------------------------------------

import type { AppliedRecord } from './applied.ts';
import type { CompanyRecord, JobRecord } from './db.ts';

export type Range = { min: number | null; max: number | null };

/** Tier 1 payload: everything readable from a search-result card. */
export interface JobCard {
  jobId: string;
  title: string;
  url: string;
  company: string;
  /** Set when the lister is a staffing firm rather than the employer. */
  postedBy: string | null;
  companyRating: number | null;
  reviewCount: number | null;
  experienceText: string | null;
  experienceYears: Range | null;
  salaryText: string | null;
  salaryLpa: Range | null;
  workMode: 'Remote' | 'Hybrid' | 'On-site' | null;
  locations: string[];
  skillTags: string[];
  /** Naukri truncates this to ~150 chars on the card. Not the full JD. */
  teaser: string | null;
  postedAgo: string | null;
}

/** Tier 2 payload: the full JD, readable only from a rendered detail page. */
export interface JobDetail {
  jobId: string;
  url: string;
  title: string | null;
  company: string | null;
  experienceText: string | null;
  salaryText: string | null;
  locationText: string | null;
  /** Full job description text. ~8k chars in practice. */
  description: string;
  keySkills: string[];
  /** "Role", "Industry Type", "Department", "Employment Type", "Role Category" */
  meta: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Candidate profile. Authored as Markdown, parsed once into this shape.
// Kept deliberately small: it is resent on every Jev call, and TypeSafe warn
// that accuracy degrades when the state carries irrelevant detail.
// ---------------------------------------------------------------------------

export interface HardConstraints {
  locationsAllowed: string[];
  relocation: boolean;
  minSalaryLpa: number | null;
  excludedRoleTypes: string[];
  noNightShift: boolean;
}

export interface Profile {
  yearsExperience: number | null;
  currentTitle: string | null;
  baseLocation: string | null;
  skillsStrong: string[];
  skillsRusty: string[];
  hardConstraints: HardConstraints;
  targetRoles: string[];
  companyPreference: string | null;
}

// ---------------------------------------------------------------------------
// Jev decision model (typesafe/jev-*) via OpenRouter's Decisions API.
// POST https://openrouter.ai/api/alpha/decisions
// ---------------------------------------------------------------------------

export type JevQuestion =
  | { type: 'score'; instructions: string; criteria: string[] }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'noul'; instructions: string; criteria: { true: string; false: string } };

export interface JevRequest {
  model: string;
  state: unknown;
  questions: Record<string, JevQuestion>;
  session_id?: string;
  user?: string;
}

export type JevAnswer =
  | { type: 'score'; score: number; probabilities: Record<string, number>; legend?: Record<string, string>; confidence?: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence?: number }
  | { type: 'noul'; noul: number; confidence?: number }
  | { type: 'refusal' };

export interface JevUsage {
  input_tokens: number;
  output_tokens: number;
  cost?: number;
}

export interface JevResponse {
  id?: string;
  model?: string;
  provider?: string;
  answers: Record<string, JevAnswer>;
  usage: JevUsage;
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

export type Colour = 'green' | 'orange' | 'red' | 'grey';

export interface Verdict {
  jobId: string;
  colour: Colour;
  /** 0..3 on the fit scale, or null when Jev refused / was unavailable. */
  fitScore: number | null;
  confidence: number | null;
  seniority: 'under' | 'match' | 'over' | null;
  dealbreakerProb: number | null;
  /** Short machine-built explanation of why this colour, for the badge tooltip. */
  reason: string;
  /** Epoch ms. */
  scoredAt: number;
  /** Hash of the profile this was scored against; part of the cache key. */
  profileVersion: string;
  model?: string;
  costUsd?: number;
}

export interface DeepAnalysis {
  jobId: string;
  verdictLine: string;
  matchedSkills: string[];
  missingSkills: string[];
  seniorityRead: string;
  emphasise: string[];
  coverLine: string;
  raw?: string;
  analysedAt: number;
  profileVersion: string;
  costUsd?: number;
}

export interface Thresholds {
  green: number;        // fitScore at or above this -> green
  orange: number;       // fitScore at or above this -> orange
  minConfidence: number;// below this -> grey
  dealbreaker: number;  // noul above this -> red
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  green: 2.2,
  orange: 1.2,
  minConfidence: 0.45,
  dealbreaker: 0.6,
};

export interface Settings {
  apiKey: string;
  jevModel: string;
  chatModel: string;
  profileMarkdown: string;
  profileJson: Profile | null;
  profileVersion: string;
  thresholds: Thresholds;
  enabled: boolean;
  /** Dim and shrink red cards so the eye skips them. */
  fadeRed: boolean;
  hideRed: boolean;
  /**
   * Score locally with keyword overlap instead of calling Jev. No API key
   * needed and nothing is spent. Useful to preview the UI, and as a baseline
   * to check whether Jev actually earns its cost on your own labels.
   */
  offlineMode: boolean;
  /**
   * Save every scored job, and the companies behind them, to the local
   * database that the Saved jobs page reads. Off means nothing is written:
   * scoring still works, the page simply stays empty.
   */
  captureEnabled: boolean;
  /**
   * Mine HR email addresses and phone numbers out of the posting's own text.
   * Separate from captureEnabled because it is the part that collects personal
   * contact details, so it is worth being able to decline on its own.
   */
  captureContacts: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  jevModel: 'typesafe/jev-1.14',
  chatModel: 'anthropic/claude-sonnet-5-5',
  profileMarkdown: '',
  profileJson: null,
  profileVersion: '',
  thresholds: DEFAULT_THRESHOLDS,
  enabled: true,
  fadeRed: true,
  hideRed: false,
  offlineMode: false,
  captureEnabled: true,
  captureContacts: true,
};

// ---------------------------------------------------------------------------
// Messages between content scripts, popup/options and the service worker.
// The API key never leaves the worker: content scripts share an origin with
// naukri.com page scripts, so they must never hold it.
// ---------------------------------------------------------------------------

export type Msg =
  | { type: 'SCORE'; job: JobCard }
  | { type: 'SCORE_CANCEL'; jobId: string }
  | { type: 'DEEP'; job: JobCard }
  | { type: 'DETAIL_SCRAPED'; detail: JobDetail }
  | { type: 'PARSE_PROFILE'; markdown: string }
  | { type: 'GET_SETTINGS' }
  | { type: 'GET_STATS' }
  | { type: 'RESET_CACHE' }
  | { type: 'GET_CORPUS' }
  | { type: 'SET_LABEL'; jobId: string; label: 'green' | 'orange' | 'red' | null }
  | { type: 'RUN_FIT' }
  | { type: 'APPLY_THRESHOLDS'; thresholds: Thresholds }
  | { type: 'CLEAR_LABELS' }
  | { type: 'CLEAR_CORPUS' }
  // --- saved jobs / companies database ---
  | { type: 'GET_DB' }
  | { type: 'UPDATE_JOB'; jobId: string; patch: Partial<Pick<JobRecord, 'notes' | 'starred' | 'hrEmails' | 'phones'>> }
  | { type: 'DELETE_JOB'; jobId: string }
  /** Evidence seen on Naukri; merged with what is known. */
  | { type: 'APPLIED_SEEN'; records: AppliedRecord[] }
  /** The user's own answer; always wins. */
  | { type: 'SET_APPLIED'; jobId: string; applied: boolean }
  | { type: 'GET_APPLIED_IDS' }
  | { type: 'UPSERT_COMPANY'; company: Partial<CompanyRecord> & { name: string } }
  | { type: 'DELETE_COMPANY'; key: string }
  | { type: 'CLEAR_DB'; what: 'jobs' | 'companies' | 'all' }
  | { type: 'RESCAN_COMPANIES' }
  | { type: 'ANALYSE_COMPANIES' };

export type MsgResult<T extends Msg['type']> =
  T extends 'SCORE' ? Verdict :
  T extends 'DEEP' ? DeepAnalysis :
  T extends 'PARSE_PROFILE' ? { profile: Profile; version: string } :
  T extends 'GET_SETTINGS' ? Settings :
  T extends 'GET_STATS' ? Stats :
  T extends 'GET_DB' ? DbSnapshot :
  void;

/** Everything the Saved jobs page needs, in one round trip. */
export interface DbSnapshot {
  jobs: (JobRecord & { applied: AppliedRecord | null })[];
  companies: CompanyRecord[];
  captureEnabled: boolean;
  captureContacts: boolean;
  /** Whether an OpenRouter key is set — model typing needs one. */
  hasKey: boolean;
  /** Average cost of a Jev call so far, for the pre-flight estimate. */
  avgCallUsd: number;
}

export interface Stats {
  scored: number;
  cacheHits: number;
  errors: number;
  totalCostUsd: number;
  byColour: Record<Colour, number>;
}
