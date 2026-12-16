// ---------------------------------------------------------------------------
// The local job/company database: shapes and the pure logic that fills them.
//
// Nothing here touches chrome.* or IndexedDB, so every rule below is unit
// testable — which matters, because contact mining and company typing are
// guesses, and a guess you cannot test is a guess you cannot improve.
// ---------------------------------------------------------------------------

import type { Colour, DeepAnalysis, JobCard, JobDetail, Verdict } from './types.ts';

/**
 * How the company engages you.
 *   product  - builds and sells its own product; you work on that product.
 *   service  - IT services / consultancy / staffing; you work at its clients.
 *   c2h      - contract-to-hire: a fixed contract first, conversion only maybe.
 *   unknown  - not enough signal. Deliberately not a synonym for "product":
 *              guessing product is the expensive mistake of the three.
 */
export type CompanyType = 'product' | 'service' | 'c2h' | 'unknown';

export const COMPANY_TYPE_LABEL: Record<CompanyType, string> = {
  product: 'Product',
  service: 'Service / consultancy',
  c2h: 'Contract to hire (C2H)',
  unknown: 'Unknown',
};

export interface CompanyRecord {
  /** Primary key: the normalised name. One row per company, by name. */
  key: string;
  /** Display name, as last seen on a listing (or as the user typed it). */
  name: string;
  type: CompanyType;
  /**
   * Who decided the type.
   *   auto  - the local keyword rules in this file.
   *   model - Jev, from everything saved about the company.
   *   user  - a human. Pins the type: nothing may overwrite it.
   */
  typeSource: 'auto' | 'user' | 'model';
  /** Why that type was chosen. Empty once the user has edited it. */
  typeReason: string;
  /**
   * Whether the rules were decisive rather than guessing from loose keywords.
   * A weak guess is worth sending to the model; a decisive one is not.
   */
  typeStrong: boolean;
  /** Jev's confidence, when the model decided. Null otherwise. */
  typeConfidence: number | null;
  hrEmails: string[];
  phones: string[];
  /** Staffing firms seen listing for this company, or vice versa. */
  postedBy: string[];
  notes: string;
  jobCount: number;
  firstSeenAt: number;
  updatedAt: number;
}

export interface JobRecord {
  /** Primary key. Naukri's own job id. */
  jobId: string;
  title: string;
  url: string;
  company: string;
  companyKey: string;
  postedBy: string | null;
  locations: string[];
  experienceText: string | null;
  salaryText: string | null;
  skillTags: string[];
  teaser: string | null;
  postedAgo: string | null;

  // --- the score, flattened out of Verdict so the table can sort on it ---
  colour: Colour;
  fitScore: number | null;
  confidence: number | null;
  seniority: 'under' | 'match' | 'over' | null;
  dealbreakerProb: number | null;
  reason: string;
  model: string | null;
  costUsd: number;
  profileVersion: string;
  scoredAt: number;

  /** Filled in only if the user ran a deep dive on this job. */
  analysis: DeepAnalysis | null;
  /** Contacts mined from this posting's own text. */
  hrEmails: string[];
  phones: string[];
  /** The user's own marks. Never touched by capture. */
  notes: string;
  starred: boolean;
  savedAt: number;
}

// --- company identity -----------------------------------------------------

/** Legal and marketing suffixes that do not distinguish one company from another. */
const SUFFIXES = [
  'private limited', 'pvt limited', 'pvt ltd', 'private ltd', 'p ltd', 'pvt',
  'limited', 'ltd', 'llp', 'llc', 'inc', 'incorporated', 'corporation', 'corp',
  'co', 'company', 'gmbh', 'ag', 'sa', 'bv', 'plc', 'india', 'india pvt',
];

/**
 * Collapse a company name to a stable key, so "Infosys Ltd.", "INFOSYS
 * LIMITED" and "Infosys" are one row and not three.
 *
 * Suffixes are stripped repeatedly from the end only: stripping them anywhere
 * would turn "Limited Brands" into "Brands".
 */
export function companyKey(name: string): string {
  let s = name
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9']+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let changed = true;
  while (changed) {
    changed = false;
    for (const suf of SUFFIXES) {
      if (s.endsWith(' ' + suf)) {
        s = s.slice(0, -(suf.length + 1)).trim();
        changed = true;
      }
    }
  }
  return s || name.toLowerCase().trim();
}

// --- contact mining -------------------------------------------------------

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/**
 * Addresses that are never a hiring contact: Naukri's own, and the dead ends
 * every ATS footer carries.
 */
const EMAIL_DOMAIN_BLOCK = [
  'naukri.com', 'infoedge.com', 'ambitionbox.com', 'example.com', 'example.org',
  'sentry.io', 'googleapis.com', 'gstatic.com', 'w3.org', 'schema.org',
];
const EMAIL_LOCAL_BLOCK = ['noreply', 'no-reply', 'donotreply', 'do-not-reply', 'mailer-daemon'];

export function extractEmails(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.match(EMAIL_RE) ?? []) {
    // Trailing punctuation rides along when the address ends a sentence.
    const e = raw.toLowerCase().replace(/[.,;:)\]]+$/, '');
    const at = e.lastIndexOf('@');
    if (at < 1) continue;
    const local = e.slice(0, at);
    const domain = e.slice(at + 1);
    if (EMAIL_DOMAIN_BLOCK.some((d) => domain === d || domain.endsWith('.' + d))) continue;
    if (EMAIL_LOCAL_BLOCK.some((l) => local.startsWith(l))) continue;
    // An image or asset name that happens to contain an @.
    if (/\.(png|jpe?g|gif|svg|webp|css|js)$/.test(domain)) continue;
    out.add(e);
  }
  return [...out];
}

/**
 * Indian mobile numbers, which is what a JD's "call/WhatsApp" line carries.
 *
 * Normalised to bare 10 digits so the same number written "+91-98765 43210",
 * "09876543210" and "9876543210" is stored once. Landlines and 11-digit
 * numbers are skipped on purpose: an HR contact on a Naukri posting is a
 * mobile, and loosening this to catch them floods the field with salary
 * figures, PIN codes and requisition ids.
 */
export function extractPhones(text: string): string[] {
  const out = new Set<string>();
  // Ten digits starting 6-9, with separators allowed anywhere between them,
  // because "+91-98765-43210" and "98765 43210" are the same number written by
  // two different recruiters. An optional +91 / 0 trunk prefix is consumed.
  const re = /(?:\+?\s*91|\b0)?[\s.()-]?([6-9](?:[\s.-]?\d){9})(?!\d)/g;
  for (const m of text.matchAll(re)) {
    // A digit immediately before the match means we have cut into a longer
    // number — an account number or a requisition id, not a phone.
    if (m.index > 0 && /\d/.test(text[m.index - 1] ?? '')) continue;
    const digits = (m[1] ?? '').replace(/\D/g, '');
    if (digits.length !== 10) continue;
    // A run of identical digits is a placeholder, not a number.
    if (/^(\d)\1{9}$/.test(digits)) continue;
    out.add(digits);
  }
  return [...out];
}

/** "9876543210" -> "+91 98765 43210" */
export function formatPhone(digits: string): string {
  return digits.length === 10 ? `+91 ${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
}

export interface Contacts { emails: string[]; phones: string[] }

export function extractContacts(text: string): Contacts {
  return { emails: extractEmails(text), phones: extractPhones(text) };
}

// --- company typing -------------------------------------------------------

/**
 * The large Indian IT-services firms. Name alone is decisive for these: they
 * are service companies whatever a given posting's wording suggests.
 */
const SERVICE_NAMES = [
  'tata consultancy services', 'tcs', 'infosys', 'wipro', 'hcltech', 'hcl technologies',
  'tech mahindra', 'cognizant', 'accenture', 'capgemini', 'ltimindtree', 'l and t infotech',
  'mindtree', 'mphasis', 'hexaware', 'birlasoft', 'zensar', 'coforge', 'niit technologies',
  'persistent systems', 'virtusa', 'ust', 'ust global', 'genpact', 'syntel', 'cybage',
  'happiest minds', 'sonata software', 'quest global', 'kpit', 'tavant', 'infogain',
  'nagarro', 'globallogic', 'epam', 'luxoft', 'dxc technology', 'atos', 'ibm',
  'deloitte', 'pwc', 'ey', 'ernst and young', 'kpmg', 'random trees', 'iris software',
];

const C2H_RE = [
  /\bc2h\b/i,
  /contract[\s-]*to[\s-]*hire/i,
  /\bcontractual\b/i,
  /\bcontract\s+(?:role|position|basis|employment|job)\b/i,
  /\b(?:6|six|9|nine|12|twelve|18|eighteen)\s*months?\s+contract\b/i,
  /on\s+(?:the\s+)?payroll\s+of\b/i,
  /third[\s-]*party\s+payroll/i,
  /\btemp(?:orary)?\s+(?:staffing|position|role)\b/i,
];

const SERVICE_RE = [
  /\bconsultanc(?:y|ies)\b/i,
  /\bstaffing\b/i,
  /\brecruitment\s+(?:firm|agency|consultant)\b/i,
  /\bmanpower\b/i,
  /\bIT\s+services\b/i,
  /\boutsourcing\b/i,
  /\bsystem\s+integrator\b/i,
  /\bdeputation\b/i,
  /\bclient\s+(?:location|site|project|requirement)\b/i,
  /\bour\s+client\b/i,
  /\bservice[\s-]based\b/i,
];

const PRODUCT_RE = [
  /\bproduct[\s-]based\b/i,
  /\bproduct\s+(?:company|engineering|development\s+team)\b/i,
  /\bour\s+(?:flagship\s+)?product\b/i,
  /\bSaaS\b/,
  /\bB2B\s+(?:SaaS|platform)\b/i,
  /\bour\s+platform\b/i,
  /\bend[\s-]to[\s-]end\s+product\s+ownership\b/i,
];

const count = (res: RegExp[], text: string) => res.filter((r) => r.test(text)).length;

/**
 * Guess how a company engages you, from its name and the posting's text.
 *
 * Order is deliberate. C2H wins outright: a contract dressed as a product role
 * is still a contract, and that is the fact most worth not missing. A staffing
 * firm listing on someone's behalf is a service engagement even when the end
 * client builds a product.
 *
 * Returns 'unknown' when the signals are thin — see CompanyType.
 */
export interface TypeGuess {
  type: CompanyType;
  reason: string;
  /**
   * True when the rule that fired is decisive on its own — a named services
   * firm, a staffing listing, explicit contract wording. False when the answer
   * came from counting loose keywords, or when there was nothing to go on.
   * Only weak guesses are worth paying a model to settle.
   */
  strong: boolean;
}

export function inferCompanyType(input: {
  company: string;
  postedBy?: string | null;
  text?: string;
}): TypeGuess {
  const name = companyKey(input.company);
  const text = `${input.company} ${input.postedBy ?? ''} ${input.text ?? ''}`;

  if (count(C2H_RE, text)) {
    return { type: 'c2h', reason: 'posting mentions a contract / C2H engagement', strong: true };
  }

  if (SERVICE_NAMES.some((n) => name === n || name.startsWith(n + ' ') || name.endsWith(' ' + n))) {
    return { type: 'service', reason: 'known IT-services firm', strong: true };
  }

  if (input.postedBy && companyKey(input.postedBy) !== name) {
    return { type: 'service', reason: `listed by ${input.postedBy}, not the employer`, strong: true };
  }

  const svc = count(SERVICE_RE, text);
  const prod = count(PRODUCT_RE, text);
  if (svc > prod && svc > 0) {
    return { type: 'service', reason: 'consultancy / client-site wording', strong: false };
  }
  if (prod > svc && prod > 0) {
    return { type: 'product', reason: 'product-company wording', strong: false };
  }

  return { type: 'unknown', reason: 'no clear signal — set it yourself', strong: false };
}

// --- which companies are worth analysing ----------------------------------

/**
 * Is this row still open for the model to settle?
 *
 * A type the user set is final. A type the model already returned is paid for
 * and stays. A decisive rule is as good as an answer. What is left is the
 * unknowns and the loose keyword guesses — the ones actually worth spending on.
 */
export function isPendingAnalysis(c: CompanyRecord): boolean {
  return c.typeSource === 'auto' && !c.typeStrong;
}

/**
 * Everything saved about a company, shaped for the model.
 *
 * One company's whole history at once, which is strictly more than any single
 * card showed: several postings, their titles, what each asked for, and any
 * full-JD read already paid for. Capped, because a decision model scores worse
 * when the state carries bulk that does not bear on the question.
 */
export function companyEvidence(company: CompanyRecord, jobs: JobRecord[]) {
  const mine = jobs.filter((j) => j.companyKey === company.key);
  return {
    company_name: company.name,
    listed_by_other_firms: company.postedBy.length ? company.postedBy : undefined,
    hiring_contact_domains: company.hrEmails.length
      ? [...new Set(company.hrEmails.map((e) => e.slice(e.lastIndexOf('@') + 1)))]
      : undefined,
    total_postings_seen: mine.length,
    postings: mine.slice(0, 6).map((j) => ({
      title: j.title,
      experience_required: j.experienceText ?? undefined,
      salary: j.salaryText ?? undefined,
      locations: j.locations.length ? j.locations : undefined,
      skill_tags: j.skillTags.slice(0, 12),
      description_excerpt: j.teaser ?? undefined,
      // The one place a full-JD read exists, when the user paid for one.
      full_description_notes: j.analysis?.raw?.slice(0, 1200) ?? undefined,
    })),
  };
}

// --- assembling a record --------------------------------------------------

/** Build the row to store for a job we have just scored. */
export function toJobRecord(
  card: JobCard,
  verdict: Verdict,
  extra: { contacts?: Contacts; analysis?: DeepAnalysis | null } = {},
): JobRecord {
  return {
    jobId: card.jobId,
    title: card.title,
    url: card.url,
    company: card.company,
    companyKey: companyKey(card.company),
    postedBy: card.postedBy,
    locations: card.locations,
    experienceText: card.experienceText,
    salaryText: card.salaryText,
    skillTags: card.skillTags,
    teaser: card.teaser,
    postedAgo: card.postedAgo,

    colour: verdict.colour,
    fitScore: verdict.fitScore,
    confidence: verdict.confidence,
    seniority: verdict.seniority,
    dealbreakerProb: verdict.dealbreakerProb,
    reason: verdict.reason,
    model: verdict.model ?? null,
    costUsd: verdict.costUsd ?? 0,
    profileVersion: verdict.profileVersion,
    scoredAt: verdict.scoredAt,

    analysis: extra.analysis ?? null,
    hrEmails: extra.contacts?.emails ?? [],
    phones: extra.contacts?.phones ?? [],
    notes: '',
    starred: false,
    savedAt: Date.now(),
  };
}

/** The text worth mining for contacts on a detail page. */
export function detailText(detail: JobDetail): string {
  return [detail.description, ...Object.values(detail.meta)].join('\n');
}

/** Union that keeps order and drops duplicates — used when merging contacts. */
export function mergeList(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}
