import type { JevRequest, JevResponse, JobCard, Profile } from '../shared/types.ts';
import { FIT_LEVELS } from '../shared/verdict.ts';

const DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions';

// ---------------------------------------------------------------------------
// Jev is a decision model, not a chat model: it returns typed probability
// distributions and no prose. All questions in one request are answered in
// PARALLEL and cannot see each other's answers, so each must stand alone -
// we combine them ourselves in shared/verdict.ts.
// ---------------------------------------------------------------------------

/** Trim the card down to what actually bears on fit. Smaller state scores better. */
function jobState(job: JobCard) {
  return {
    title: job.title,
    company: job.company,
    posted_by_staffing_firm: job.postedBy ?? undefined,
    experience_required: job.experienceText ?? 'not stated',
    locations: job.locations,
    work_mode: job.workMode ?? 'not stated',
    salary: job.salaryText ?? 'not disclosed',
    skill_tags: job.skillTags,
    description_excerpt: job.teaser ?? undefined,
    company_rating: job.companyRating ?? undefined,
    posted: job.postedAgo ?? undefined,
  };
}

export function buildRequest(job: JobCard, profile: Profile, model: string): JevRequest {
  const c = profile.hardConstraints;
  return {
    model,
    state: {
      candidate: profile,
      job: jobState(job),
      note:
        'The job description is only a short excerpt from the listing card, ' +
        'not the full posting. Judge on the skill tags and title above all.',
    },
    questions: {
      fit: {
        type: 'score',
        instructions:
          "How well does this candidate match this job? Weigh the overlap between the candidate's " +
          "hands-on skills and the job's required skills most heavily. Skills the candidate listed " +
          'as rusty count for less than their strong skills.',
        criteria: [
          "Poor match. The core required skills are absent from the candidate's stack, or the role is in an unrelated domain or discipline.",
          'Weak match. Some adjacent or transferable skills, but major required technologies are missing and would have to be learned on the job.',
          'Good match. Most required skills are present; the remaining gaps are minor or quickly learnable.',
          "Strong match. The candidate's skills and domain experience map directly onto what this role requires.",
        ],
      },
      seniority: {
        type: 'choice',
        instructions:
          "Compare the candidate's years of experience with the experience range this job asks for.",
        criteria: {
          under: "The candidate has clearly less experience than the job's stated minimum.",
          match: "The candidate's experience falls within, or just at the edge of, the stated range.",
          over: 'The candidate is clearly more senior than this role targets; it would be a step down.',
        },
      },
      dealbreaker: {
        type: 'noul',
        instructions:
          "Does this job violate at least one of the candidate's hard constraints? The constraints are: " +
          `work only in ${c.locationsAllowed.join(' or ') || 'any location'}; ` +
          `relocation ${c.relocation ? 'acceptable' : 'NOT acceptable'}; ` +
          (c.minSalaryLpa ? `minimum salary ${c.minSalaryLpa} LPA; ` : '') +
          (c.excludedRoleTypes.length ? `will not take these role types: ${c.excludedRoleTypes.join(', ')}; ` : '') +
          (c.noNightShift ? 'no night shifts.' : ''),
        criteria: {
          true: 'At least one hard constraint is clearly violated by this job.',
          false:
            'No hard constraint is clearly violated, OR the listing does not say enough to ' +
            'establish a violation. Undisclosed salary is NOT a violation.',
        },
      },
    },
  };
}

// Written out longhand rather than using constructor parameter properties:
// Node's strip-only TypeScript mode cannot compile those, and keeping it
// strippable is what lets `npm test` run the real source with no build step.
export class JevError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = 'JevError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** Status codes worth a retry. 502s are explicitly not billed by OpenRouter. */
const RETRYABLE = new Set([429, 500, 502, 503, 524, 529]);

// ---------------------------------------------------------------------------
// Company typing.
//
// Jev rather than a chat model, on purpose. This is a closed four-way
// classification over a small state, which is exactly what a decision model
// is for: it returns a probability distribution and a confidence instead of
// prose, so there is no JSON to parse, nothing to mis-align across a batch,
// and almost no output tokens to pay for. The confidence is the point — a
// company it cannot read stays 'unknown' instead of being guessed at.
// ---------------------------------------------------------------------------

export function buildCompanyRequest(evidence: unknown, model: string): JevRequest {
  return {
    model,
    state: {
      company: evidence,
      note:
        'This is everything one job-seeker has seen this company post on Naukri. ' +
        'Judge the company, not any single posting. Indian IT market.',
    },
    questions: {
      company_type: {
        type: 'choice',
        instructions:
          'What kind of employer is this company, judged across all of its postings? ' +
          'Weigh how the work is described: whose product the work is on, whether staff ' +
          'are placed at clients, and whether the engagement is permanent.',
        criteria: {
          product:
            'Builds and sells its own product or platform. Hires engineers to work on that ' +
            'product, in its own teams, on its own payroll, permanently.',
          service:
            'An IT services, consultancy, outsourcing or staffing firm. Its engineers work on ' +
            "client projects, often at client sites or on a client's requirement, and move " +
            'between clients. Includes recruitment agencies listing on an employer\'s behalf.',
          c2h:
            'Hires on a fixed-term contract, or through a third party\'s payroll, with permanent ' +
            'conversion only a possibility. Contract-to-hire, contractual and temporary staffing ' +
            'postings all belong here, whoever the end client is.',
          unknown:
            'The postings do not say enough to tell these apart. Choose this rather than ' +
            'guessing: a wrong label here is worse than no label.',
        },
      },
    },
  };
}

export async function callJev(
  req: JevRequest,
  apiKey: string,
  signal?: AbortSignal,
): Promise<JevResponse> {
  const res = await fetch(DECISIONS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://github.com/local/naukri-jev-fit',
      'X-Title': 'Naukri Job Fit',
    },
    body: JSON.stringify(req),
    signal,
  });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string }; message?: string };
      msg = body.error?.message ?? body.message ?? msg;
    } catch { /* non-JSON error body */ }
    throw new JevError(msg, res.status, RETRYABLE.has(res.status));
  }

  const body = (await res.json()) as JevResponse;
  if (!body || typeof body !== 'object' || !body.answers) {
    throw new JevError('Malformed Decisions response: no answers', 200, false);
  }
  return body;
}

export { FIT_LEVELS, DECISIONS_URL };
