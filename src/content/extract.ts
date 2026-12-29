import { naukriUrl } from '../shared/url.ts';
import { sentAt, type AppliedRecord } from '../shared/applied.ts';
import type { JobCard, JobDetail, Range } from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Every Naukri selector in the project lives here. When Naukri ships a
// redesign, this is the only file that should need touching.
//
// Two different naming regimes are in play:
//
//   Search results (SRP)  - plain, stable class names: .srp-jobtuple-wrapper,
//                           .comp-name, .tags-gt. Safe to match exactly.
//   Recommended jobs      - the older "jobTuple" layout, still used behind
//                           login at /mnjuser/recommendedjobs. Different
//                           markup entirely, NOT a variant of the SRP card.
//                           Note the trap: `.job-desc` is the teaser on the
//                           SRP but the experience/salary/location row here,
//                           so the two sets must never be merged.
//   Job detail page       - CSS-module names with a build hash appended, e.g.
//                           styles_JDC__dang-inner-html__h0K4t. The hash
//                           CHANGES on every Naukri rebuild, so these must be
//                           matched on the stable middle segment only, with
//                           [class*="..."]. Never hard-code the full class.
// ---------------------------------------------------------------------------

export const SEL = {
  /** A whole search-result card. `data-job-id` is our stable cache key. */
  card: '.srp-jobtuple-wrapper[data-job-id]',
  title: 'a.title',
  company: 'a.comp-name',
  postedBy: '.client-company-name a',
  rating: 'a.rating .main-2',
  reviews: 'a.review',
  experience: '.exp-wrap .expwdth',
  salary: '.sal-wrap span[title]',
  location: '.loc-wrap .locWdth',
  teaser: '.job-desc',
  tags: 'ul.tags-gt li',
  postedAgo: '.job-post-day',
} as const;

/**
 * Recommended-jobs cards (/mnjuser/recommendedjobs), which use Naukri's older
 * `jobTuple` markup. Same fields, different names.
 */
export const REC_SEL = {
  card: 'article.jobTuple[data-job-id]',
  /** The <p> carries the full title; the <a> carries the href. */
  title: 'p.title',
  titleLink: 'a.jt-title-link',
  // The company name is a <button> when the company has an AmbitionBox
  // rating and a plain <span> when it does not; both carry .subTitle.
  company: '.companyWrapper .subTitle',
  // A consultancy listing adds a second "Posted by X" button as a direct
  // child of .companyInfo, beside (not inside) the company wrapper.
  postedBy: '.companyInfo > button[title]',
  rating: '.starRating .typ-12Bold',
  reviews: 'a.reviewsCount',
  experience: 'ul.job-desc li.experience',
  salary: 'ul.job-desc li.salary',
  location: 'ul.job-desc li.location',
  teaser: '.job-description span',
  tags: 'ul.tags li',
  postedAgo: '.jobTupleFooter .type span.fw500',
} as const;

/** Matches a card in either listing layout. */
export const ANY_CARD = `${SEL.card}, ${REC_SEL.card}`;

/** Detail-page selectors. Substring form only - see the note above. */
export const DETAIL_SEL = {
  title: '[class*="jd-header-title"]',
  company: '[class*="jd-header-comp-name"] a, [class*="comp-name"] a, [class*="comp-name"]',
  experience: '[class*="jhc__exp"]',
  salary: '[class*="jhc__salary"]',
  location: '[class*="jhc__location"]',
  description: '[class*="dang-inner-html"]',
  keySkills: '[class*="key-skill"] a, [class*="key-skill"] span',
  otherDetails: '[class*="other-details"]',
  detailRow: '[class*="details"]',
} as const;

/** Applying. The ids and plain class names here carry no build hash. */
export const APPLY_SEL = {
  /** Shown in place of the Apply button once you have applied. */
  applied: '#already-applied',
  onNaukri: '#apply-button',
  onCompanySite: '#company-site-button',
  /** Recommended jobs: tick up to five cards, then one Apply for all of them. */
  bulkButton: '.multi-apply-button',
  bulkTick: 'input.tuple-check-input:checked',
  /** The application status page. */
  historyRow: '.jdTupleContainer',
  historyStatus: '.apply-status',
} as const;

const WORK_MODES = ['Remote', 'Hybrid', 'On-site', 'Onsite', 'Work from office'] as const;

// --- small DOM helpers ----------------------------------------------------
// textContent (not innerText) throughout, so the same code runs under
// linkedom in tests as in a real browser.

function txt(root: ParentNode, sel: string): string | null {
  const el = root.querySelector(sel);
  if (!el) return null;
  const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return t || null;
}

/** Prefer the `title` attribute: Naukri puts the untruncated value there. */
function titleOrText(root: ParentNode, sel: string): string | null {
  const el = root.querySelector(sel);
  if (!el) return null;
  const attr = el.getAttribute('title');
  if (attr && attr.trim()) return attr.trim();
  const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return t || null;
}

function num(s: string | null): number | null {
  if (!s) return null;
  const m = s.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

// --- parsers (exported so they can be unit-tested directly) ---------------

/** "4-7 Yrs" -> {min:4,max:7}   "10+ Yrs" -> {min:10,max:null}   "Not Disclosed" -> null */
export function parseExperience(text: string | null): Range | null {
  if (!text) return null;
  if (/not disclosed/i.test(text)) return null;
  const plus = text.match(/(\d+(?:\.\d+)?)\s*\+/);
  if (plus?.[1] !== undefined) return { min: Number(plus[1]), max: null };
  const nums = text.match(/\d+(?:\.\d+)?/g);
  if (!nums?.length) return null;
  if (nums.length === 1) return { min: Number(nums[0]), max: Number(nums[0]) };
  return { min: Number(nums[0]), max: Number(nums[1]) };
}

/**
 * "5-12 Lacs PA" -> {min:5,max:12}   "12 Lacs PA" -> {min:12,max:12}
 * Crore values are converted to lakhs. "Not Disclosed" -> null.
 */
export function parseSalaryLpa(text: string | null): Range | null {
  if (!text) return null;
  if (/not disclosed/i.test(text)) return null;
  const nums = text.match(/\d+(?:\.\d+)?/g);
  if (!nums?.length) return null;
  const scale = /cr|crore/i.test(text) ? 100 : 1;
  const a = Number(nums[0]) * scale;
  const b = nums[1] !== undefined ? Number(nums[1]) * scale : a;
  return { min: a, max: b };
}

/**
 * Naukri prefixes the work mode onto the location string:
 *   "Hybrid - Hyderabad, Pune, Bengaluru" -> Hybrid + 3 locations
 *   "Bengaluru"                           -> no mode + 1 location
 */
export function parseLocation(text: string | null): { workMode: JobCard['workMode']; locations: string[] } {
  if (!text) return { workMode: null, locations: [] };
  let rest = text;
  let workMode: JobCard['workMode'] = null;

  const dash = text.indexOf(' - ');
  if (dash > -1) {
    const head = text.slice(0, dash).trim();
    const hit = WORK_MODES.find((m) => m.toLowerCase() === head.toLowerCase());
    if (hit) {
      workMode = hit === 'Onsite' || hit === 'Work from office' ? 'On-site' : (hit as JobCard['workMode']);
      rest = text.slice(dash + 3);
    }
  }
  const locations = rest
    .split(/[,/]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^\(.*\)$/.test(s));
  return { workMode, locations };
}

/** Naukri's card teaser is hard-truncated; drop the trailing ellipsis. */
export function cleanTeaser(text: string | null): string | null {
  if (!text) return null;
  const t = text.replace(/\s+/g, ' ').replace(/\s*\.{2,}\s*$/, '').replace(/\s*…\s*$/, '').trim();
  return t || null;
}

// --- card extraction ------------------------------------------------------

/**
 * Read one search-result card. Throws only when the job id is missing, since
 * without it we cannot cache or anchor a verdict. Every other field is
 * optional: consultancy listings omit the rating and the company href, and
 * most listings omit salary.
 */
/** Which listing layout is this card in? */
export function layoutOf(el: Element): 'srp' | 'recommended' {
  return el.matches(REC_SEL.card) ? 'recommended' : 'srp';
}

export function extractCard(el: Element): JobCard {
  const jobId = el.getAttribute('data-job-id');
  if (!jobId) throw new Error('extractCard: element has no data-job-id');

  const rec = layoutOf(el) === 'recommended';
  const S = rec ? REC_SEL : SEL;

  // On the SRP the title anchor carries both text and href. On recommended
  // jobs they are split across a <p> and a separate <a>.
  const titleEl = el.querySelector(S.title);
  const linkEl = rec ? el.querySelector(REC_SEL.titleLink) : titleEl;

  const experienceText = titleOrText(el, S.experience);
  const salaryText = titleOrText(el, S.salary);
  const locationText = titleOrText(el, S.location);
  const { workMode, locations } = parseLocation(locationText);

  const company = titleOrText(el, S.company) ?? '';

  // Naukri shows a "Posted by X" line only when a recruiter or consultancy
  // account posted the listing, and X is often the same name as the company.
  // That repetition is cosmetic: the line's PRESENCE is the staffing signal
  // (it reaches Jev as posted_by_staffing_firm), so it is kept either way.
  const postedByRaw = titleOrText(el, S.postedBy);
  const postedBy = postedByRaw
    ? postedByRaw.replace(/^posted by\s*/i, '').trim() || null
    : null;

  return {
    jobId,
    title: titleEl?.getAttribute('title')?.trim() || txt(el, S.title) || '',
    url: naukriUrl(linkEl?.getAttribute('href')),
    company,
    // "Posted by Careernet" -> "Careernet"
    postedBy,
    companyRating: num(txt(el, S.rating)),
    reviewCount: num(txt(el, S.reviews)),
    experienceText,
    experienceYears: parseExperience(experienceText),
    salaryText,
    salaryLpa: parseSalaryLpa(salaryText),
    workMode,
    locations,
    skillTags: [...el.querySelectorAll(S.tags)]
      .map((n) => (n.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean),
    teaser: cleanTeaser(rec ? titleOrText(el, S.teaser) : txt(el, S.teaser)),
    postedAgo: txt(el, S.postedAgo),
  };
}

/** Pull the numeric job id out of a Naukri detail URL (it is the last segment). */
export function jobIdFromUrl(url: string): string | null {
  const m = url.match(/-(\d{6,})(?:\?|#|$)/);
  return m?.[1] ?? null;
}

// --- application status page ----------------------------------------------

/**
 * The jobs listed on Naukri's application status page. A row has no job link,
 * but its interview-prep links carry the job id. Rows from "Applies on
 * External Site" have no status: Naukri knows you went there, not that you
 * finished, so those are clicks.
 */
export function readHistory(root: ParentNode, now: number): AppliedRecord[] {
  const out: AppliedRecord[] = [];
  for (const row of root.querySelectorAll(APPLY_SEL.historyRow)) {
    const jobId = [...row.querySelectorAll('a[href]')]
      .map((a) => /[?&](?:jobId|flowId)=(\d{6,})/.exec(a.getAttribute('href') ?? '')?.[1])
      .find(Boolean);
    if (!jobId) continue;
    const status = (row.querySelector(APPLY_SEL.historyStatus)?.textContent ?? '').trim();
    out.push(status
      ? { jobId, status: 'applied', via: 'naukri', at: sentAt(status, now) }
      : { jobId, status: 'clicked', via: 'company', at: 0 });
  }
  return out;
}

// --- detail extraction ----------------------------------------------------

/** Turn block-level markup into newlines so the JD keeps its paragraphing. */
function blockText(el: Element): string {
  const html = el.innerHTML
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ');
  const doc = el.ownerDocument;
  const scratch = doc.createElement('div');
  scratch.innerHTML = html;
  return (scratch.textContent ?? '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .trim();
}

/**
 * Read a rendered job detail page. Only works on a real, hydrated page:
 * fetching the URL returns an empty SPA shell, because the JD arrives via
 * Naukri's own reCAPTCHA-gated API after hydration. We let Naukri's page do
 * that itself and read the result. See PLAN.md §1.3 and §8.
 */
export function extractDetail(root: ParentNode, url: string): JobDetail | null {
  const descEl = root.querySelector(DETAIL_SEL.description);
  if (!descEl) return null; // not hydrated yet
  const description = blockText(descEl);
  if (description.length < 50) return null; // still rendering

  const meta: Record<string, string> = {};
  const container = root.querySelector(DETAIL_SEL.otherDetails);
  if (container) {
    for (const row of container.querySelectorAll(DETAIL_SEL.detailRow)) {
      const raw = (row.textContent ?? '').replace(/\s+/g, ' ').trim();
      const i = raw.indexOf(':');
      if (i > 0) {
        const k = raw.slice(0, i).trim();
        const v = raw.slice(i + 1).trim();
        if (k && v) meta[k] = v;
      }
    }
  }

  const skills = [...root.querySelectorAll(DETAIL_SEL.keySkills)]
    .map((n) => (n.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0 && s.length < 60);

  return {
    jobId: jobIdFromUrl(url) ?? '',
    url,
    title: txt(root, DETAIL_SEL.title),
    company: txt(root, DETAIL_SEL.company),
    experienceText: txt(root, DETAIL_SEL.experience),
    salaryText: txt(root, DETAIL_SEL.salary),
    locationText: txt(root, DETAIL_SEL.location),
    description,
    keySkills: [...new Set(skills)],
    meta,
  };
}
