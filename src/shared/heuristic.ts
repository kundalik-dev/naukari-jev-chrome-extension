import type { JobCard, Profile } from './types.ts';
import { FIT_MAX } from './verdict.ts';

// ---------------------------------------------------------------------------
// A purely local, no-network estimate of fit: token overlap between the
// candidate's skills and the job's skill tags, plus an experience-range check
// and a rule-based constraint check.
//
// It has two jobs:
//   1. Offline mode in the extension - see the UI and the shape of the output
//      before spending anything on an API key.
//   2. A BASELINE during calibration. If Jev cannot beat keyword overlap on
//      your own hand-labelled cards, it is not worth paying for, and you
//      should know that rather than assume otherwise.
// ---------------------------------------------------------------------------

/** Split a skill name into comparable tokens. "Django Rest API" -> django, rest, api */
function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, ' ')
    .split(/[\s\-/]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

const STOP = new Set([
  'and', 'the', 'for', 'with', 'development', 'developer', 'engineer', 'engineering',
  'senior', 'junior', 'lead', 'years', 'experience', 'skills', 'framework', 'frameworks',
  'tools', 'basics', 'testing', 'software',
]);

/** Common spellings that should match each other. */
const ALIAS: Record<string, string> = {
  js: 'javascript', ts: 'typescript', node: 'nodejs', py: 'python',
  postgres: 'postgresql', k8s: 'kubernetes', gha: 'actions',
  rest: 'api', restful: 'api', pytest: 'python', cicd: 'ci',
};

function normalise(list: string[]): Set<string> {
  const out = new Set<string>();
  for (const item of list) {
    for (const t of tokens(item)) out.add(ALIAS[t] ?? t);
  }
  return out;
}

export interface HeuristicResult {
  /** 0..FIT_MAX, directly comparable with Jev's `fit` score. */
  fitScore: number;
  /** 0..1, comparable with Jev's `dealbreaker` probability. */
  dealbreakerProb: number;
  seniority: 'under' | 'match' | 'over';
  matched: string[];
  missing: string[];
}

/**
 * Score a card against a profile with no network call.
 *
 * Rusty skills count half: knowing Selenium five years ago is not the same as
 * using Playwright this week, and the scorer should not pretend otherwise.
 */
export function heuristicScore(job: JobCard, profile: Profile): HeuristicResult {
  const strong = normalise(profile.skillsStrong);
  const rusty = normalise(profile.skillsRusty);
  const required = job.skillTags.length
    ? job.skillTags
    : // No tags on the card: fall back to the title, which is weak but better than nothing.
      [job.title];

  let credit = 0;
  const matched: string[] = [];
  const missing: string[] = [];

  for (const tag of required) {
    const tagTokens = normalise([tag]);
    if (tagTokens.size === 0) continue;
    const hitsStrong = [...tagTokens].some((t) => strong.has(t));
    const hitsRusty = [...tagTokens].some((t) => rusty.has(t));

    if (hitsStrong) { credit += 1; matched.push(tag); }
    else if (hitsRusty) { credit += 0.5; matched.push(`${tag} (rusty)`); }
    else missing.push(tag);
  }

  const denom = matched.length + missing.length;
  const ratio = denom > 0 ? credit / denom : 0;

  // --- seniority ---
  let seniority: HeuristicResult['seniority'] = 'match';
  const years = profile.yearsExperience;
  const req = job.experienceYears;
  if (years != null && req) {
    if (req.min != null && years < req.min) seniority = 'under';
    else if (req.max != null && years > req.max + 3) seniority = 'over';
  }

  // --- hard constraints ---
  const c = profile.hardConstraints;
  let dealbreakerProb = 0;

  if (c.locationsAllowed.length && job.locations.length) {
    const allowed = c.locationsAllowed.map((l) => l.toLowerCase());
    const remoteOk = allowed.includes('remote');
    const locOk =
      (remoteOk && job.workMode === 'Remote') ||
      job.locations.some((l) => allowed.some((a) => l.toLowerCase().includes(a) || a.includes(l.toLowerCase())));
    if (!locOk && !c.relocation) dealbreakerProb = Math.max(dealbreakerProb, 0.9);
  }

  // Only a DISCLOSED salary below the floor counts. "Not disclosed" is not a
  // violation - most Indian listings omit it, and treating silence as a
  // violation would turn the whole page red.
  if (c.minSalaryLpa != null && job.salaryLpa?.max != null && job.salaryLpa.max < c.minSalaryLpa) {
    dealbreakerProb = Math.max(dealbreakerProb, 0.85);
  }

  if (c.excludedRoleTypes.length) {
    const haystack = `${job.title} ${job.skillTags.join(' ')} ${job.teaser ?? ''}`.toLowerCase();
    if (c.excludedRoleTypes.some((r) => haystack.includes(r.toLowerCase()))) {
      dealbreakerProb = Math.max(dealbreakerProb, 0.7);
    }
  }

  return {
    fitScore: Math.round(ratio * FIT_MAX * 100) / 100,
    dealbreakerProb,
    seniority,
    matched,
    missing,
  };
}
