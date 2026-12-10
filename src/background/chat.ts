import type { DeepAnalysis, JobCard, JobDetail, Profile } from '../shared/types.ts';

const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

// ---------------------------------------------------------------------------
// The heavy-reasoning path. Jev cannot do this: it returns probabilities, not
// prose. So two jobs go to a normal chat model instead:
//   1. Markdown profile -> Profile JSON (once, cached by hash)
//   2. Full job description -> written gap analysis (on click only)
// ---------------------------------------------------------------------------

interface ChatResponse {
  choices?: { message?: { content?: string } }[];
  usage?: { total_tokens?: number; cost?: number };
  error?: { message?: string };
}

async function chat(
  apiKey: string,
  model: string,
  system: string,
  user: string,
  signal?: AbortSignal,
): Promise<{ text: string; cost: number }> {
  const res = await fetch(CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://github.com/local/naukri-jev-fit',
      'X-Title': 'Naukri Job Fit',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      temperature: 0,
      usage: { include: true },
    }),
    signal,
  });

  const body = (await res.json().catch(() => ({}))) as ChatResponse;
  if (!res.ok) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  const text = body.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty response from chat model');
  return { text, cost: body.usage?.cost ?? 0 };
}

/** Models sometimes wrap JSON in a fenced block despite response_format. */
function parseJson<T>(text: string): T {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first > -1 && last > first) return JSON.parse(cleaned.slice(first, last + 1)) as T;
    throw new Error('Model did not return valid JSON');
  }
}

// --- 1. profile parsing ---------------------------------------------------

const PROFILE_SYSTEM = `You convert a job-seeker's Markdown profile into strict JSON.

Return ONLY a JSON object with exactly these keys:
{
  "yearsExperience": number|null,
  "currentTitle": string|null,
  "baseLocation": string|null,
  "skillsStrong": string[],
  "skillsRusty": string[],
  "hardConstraints": {
    "locationsAllowed": string[],
    "relocation": boolean,
    "minSalaryLpa": number|null,
    "excludedRoleTypes": string[],
    "noNightShift": boolean
  },
  "targetRoles": string[],
  "companyPreference": string|null
}

Rules:
- Extract only what the Markdown states. Never invent a skill, a salary floor or a location.
- skillsStrong: technologies used hands-on and currently. skillsRusty: known but dated or secondary.
- A skill belongs in exactly one of the two lists, never both.
- Normalise technology names to their common form ("TS" -> "TypeScript", "k8s" -> "Kubernetes").
- locationsAllowed: include "Remote" as a literal entry if remote work is acceptable.
- relocation: true only if the profile says relocation is acceptable. Default false.
- minSalaryLpa: a number in lakhs per annum, or null if unstated.
- excludedRoleTypes: short lowercase phrases, e.g. ["manual QA","support","BPO"].
- Keep every array tight. This JSON is resent on every scoring call, so brevity matters.`;

export async function parseProfile(
  markdown: string,
  apiKey: string,
  model: string,
  signal?: AbortSignal,
): Promise<{ profile: Profile; cost: number }> {
  if (!markdown.trim()) throw new Error('Profile is empty');
  const { text, cost } = await chat(apiKey, model, PROFILE_SYSTEM, markdown, signal);
  const raw = parseJson<Partial<Profile>>(text);

  const arr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  const hc = (raw.hardConstraints ?? {}) as Partial<Profile['hardConstraints']>;

  // Normalise defensively: this JSON is about to be trusted by the scoring path.
  const profile: Profile = {
    yearsExperience: typeof raw.yearsExperience === 'number' ? raw.yearsExperience : null,
    currentTitle: typeof raw.currentTitle === 'string' ? raw.currentTitle : null,
    baseLocation: typeof raw.baseLocation === 'string' ? raw.baseLocation : null,
    skillsStrong: arr(raw.skillsStrong),
    skillsRusty: arr(raw.skillsRusty),
    hardConstraints: {
      locationsAllowed: arr(hc.locationsAllowed),
      relocation: hc.relocation === true,
      minSalaryLpa: typeof hc.minSalaryLpa === 'number' ? hc.minSalaryLpa : null,
      excludedRoleTypes: arr(hc.excludedRoleTypes),
      noNightShift: hc.noNightShift === true,
    },
    targetRoles: arr(raw.targetRoles),
    companyPreference: typeof raw.companyPreference === 'string' ? raw.companyPreference : null,
  };

  if (!profile.skillsStrong.length) {
    throw new Error('No skills found in your profile - add a section listing the tech you use');
  }
  // A skill in both lists would be double-counted by the scorer.
  const strong = new Set(profile.skillsStrong.map((s) => s.toLowerCase()));
  profile.skillsRusty = profile.skillsRusty.filter((s) => !strong.has(s.toLowerCase()));

  return { profile, cost };
}

// --- 2. deep analysis -----------------------------------------------------

const ANALYSIS_SYSTEM = `You advise a job seeker on a single job, comparing their profile with the full job description.

Return ONLY a JSON object with exactly these keys:
{
  "verdictLine": string,      // one sentence: apply, apply with caveats, or skip, and why
  "matchedSkills": string[],  // required skills the candidate genuinely has
  "missingSkills": string[],  // required skills they lack or are rusty on
  "seniorityRead": string,    // one sentence on experience fit
  "emphasise": string[],      // 2-4 things to foreground in their resume for THIS job
  "coverLine": string         // one or two sentences they could open a cover note with
}

Rules:
- Judge against the job description, not the job title.
- Only list a skill under matchedSkills if the description actually asks for it.
- Be blunt. If this is a poor use of their time, the verdictLine should say so plainly.
- Never invent experience the candidate does not claim. The coverLine must be true for them.
- No markdown, no prose outside the JSON.`;

/** Cap the JD so one unusually long posting cannot blow up a request. */
const MAX_JD_CHARS = 14000;

export async function analyseDeep(
  job: JobCard,
  detail: JobDetail,
  profile: Profile,
  profileVersion: string,
  apiKey: string,
  model: string,
  signal?: AbortSignal,
): Promise<DeepAnalysis> {
  const jd = detail.description.length > MAX_JD_CHARS
    ? `${detail.description.slice(0, MAX_JD_CHARS)}\n…[truncated]`
    : detail.description;

  const user = [
    '## Candidate', JSON.stringify(profile, null, 1),
    '', '## Job',
    `Title: ${detail.title ?? job.title}`,
    `Company: ${detail.company ?? job.company}`,
    job.postedBy ? `Listed by staffing firm: ${job.postedBy}` : '',
    `Experience asked: ${detail.experienceText ?? job.experienceText ?? 'not stated'}`,
    `Salary: ${detail.salaryText ?? job.salaryText ?? 'not disclosed'}`,
    `Location: ${detail.locationText ?? job.locations.join(', ')}`,
    job.workMode ? `Work mode: ${job.workMode}` : '',
    detail.keySkills.length ? `Key skills: ${detail.keySkills.join(', ')}` : '',
    Object.entries(detail.meta).map(([k, v]) => `${k}: ${v}`).join('\n'),
    '', '### Full description', jd,
  ].filter(Boolean).join('\n');

  const { text, cost } = await chat(apiKey, model, ANALYSIS_SYSTEM, user, signal);
  const raw = parseJson<Partial<DeepAnalysis>>(text);
  const arr = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

  return {
    jobId: job.jobId,
    verdictLine: typeof raw.verdictLine === 'string' ? raw.verdictLine : 'No verdict returned.',
    matchedSkills: arr(raw.matchedSkills),
    missingSkills: arr(raw.missingSkills),
    seniorityRead: typeof raw.seniorityRead === 'string' ? raw.seniorityRead : '',
    emphasise: arr(raw.emphasise),
    coverLine: typeof raw.coverLine === 'string' ? raw.coverLine : '',
    analysedAt: Date.now(),
    profileVersion,
    costUsd: cost,
  };
}

export { parseJson, CHAT_URL };
