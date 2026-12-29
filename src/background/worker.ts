import type { DeepAnalysis, JobCard, JobDetail, Msg, Verdict } from '../shared/types.ts';
import { buildCompanyRequest, buildRequest, callJev, JevError } from './jev.ts';
import { analyseDeep, parseProfile } from './chat.ts';
import { Queue, delay, withRetry } from './queue.ts';
import { errorVerdict, toVerdict } from '../shared/verdict.ts';
import { heuristicScore } from '../shared/heuristic.ts';
import { decideColour } from '../shared/verdict.ts';
import {
  addApplied, bumpStats, captureCompany, clearCache, clearCorpus, clearDb, clearLabels, deleteCompany,
  deleteJob, getAnswers, getApplied, getCachedAnalysis, getCachedVerdict, getCards, getCompanies, getJob,
  getJobs, getLabels, getSettings, getStats, hashProfile, patchJob, putAnalysis, putAnswers,
  putJob, putVerdict, refreshCompanyCounts, rememberCard, resetStats, saveSettings, setApplied,
  setCompanyType, setLabel, upsertCompany,
} from './store.ts';
import {
  COMPANY_TYPE_LABEL, companyEvidence, detailText, extractContacts, isPendingAnalysis,
  mergeList, toJobRecord, type CompanyType, type Contacts,
} from '../shared/db.ts';
import { announceDbChange } from '../shared/live.ts';
import { naukriUrl } from '../shared/url.ts';
import { fitThresholds, type Label, type LabelledCard } from '../shared/calibrate.ts';

// ---------------------------------------------------------------------------
// The service worker is the only place the API key is ever read. Content
// scripts share an execution origin with naukri.com's own page scripts, so
// they must never hold it; they ask for verdicts over chrome.runtime instead.
// ---------------------------------------------------------------------------

const queue = new Queue(4);

// --- capture: the user's own job/company database -------------------------
//
// Capture runs only after a job has actually been scored, and only while the
// setting is on. It is deliberately fire-and-forget: a failed write must never
// turn into a failed score.

/**
 * jobId -> the scoredAt we last wrote. Scrolling a listing re-serves the same
 * cached verdicts repeatedly, and rewriting an unchanged row each time is pure
 * churn. Lives only as long as the worker, so a restart simply re-saves once.
 */
const captured = new Map<string, number>();

async function capture(job: JobCard, verdict: Verdict, analysis?: DeepAnalysis | null) {
  const s = await getSettings();
  if (!s.captureEnabled) return;
  // An analysis is new information, so it always writes.
  if (!analysis && captured.get(job.jobId) === verdict.scoredAt) return;
  captured.set(job.jobId, verdict.scoredAt);

  // The card teaser is all the text Tier 1 has; a deep dive adds the full JD.
  const text = [job.teaser ?? '', job.skillTags.join(' '), analysis?.raw ?? ''].join('\n');
  const contacts: Contacts = s.captureContacts
    ? extractContacts(text)
    : { emails: [], phones: [] };

  await putJob(toJobRecord(job, verdict, { contacts, analysis }));
  await captureCompany({
    name: job.company,
    postedBy: job.postedBy,
    text,
    emails: contacts.emails,
    phones: contacts.phones,
  });
  announceDbChange();
}

/**
 * A deep dive is the one place the full JD is available, which is where a
 * "mail your CV to…" line actually lives. Mine it and fold the result into
 * both the job row and its company.
 */
async function captureDetail(job: JobCard, detail: JobDetail) {
  const s = await getSettings();
  if (!s.captureEnabled || !s.captureContacts) return;

  const contacts = extractContacts(detailText(detail));
  if (!contacts.emails.length && !contacts.phones.length) {
    // Still worth re-typing the company: the full JD may say "contract to hire"
    // where the card said nothing.
    await captureCompany({ name: job.company, postedBy: job.postedBy, text: detail.description });
    return;
  }

  const prev = await getJob(job.jobId);
  if (prev) {
    await patchJob(job.jobId, {
      hrEmails: mergeList(prev.hrEmails, contacts.emails),
      phones: mergeList(prev.phones, contacts.phones),
    });
  }
  await captureCompany({
    name: job.company,
    postedBy: job.postedBy,
    text: detail.description,
    emails: contacts.emails,
    phones: contacts.phones,
  });
}

// --- Tier 1: score one card ----------------------------------------------

async function score(job: JobCard): Promise<Verdict> {
  const s = await getSettings();

  // Remember every card we are shown, whatever happens next. Browsing Naukri
  // normally is what builds the calibration corpus, so this must happen even
  // when scoring is paused or unconfigured.
  void rememberCard(job);

  if (!s.enabled) return errorVerdict(job.jobId, s.profileVersion, 'Scoring is paused');
  if (!s.profileJson) return errorVerdict(job.jobId, s.profileVersion, 'No profile yet - open Settings');

  // Offline mode: local keyword overlap, no network, nothing spent.
  if (s.offlineMode) {
    const h = heuristicScore(job, s.profileJson);
    const { colour, reason } = decideColour(
      {
        fit: { type: 'score', score: h.fitScore, probabilities: {} },
        seniority: { type: 'choice', choice: h.seniority, probabilities: {} },
        dealbreaker: { type: 'noul', noul: h.dealbreakerProb },
      },
      s.thresholds,
    );
    const v: Verdict = {
      jobId: job.jobId, colour, fitScore: h.fitScore, confidence: null,
      seniority: h.seniority, dealbreakerProb: h.dealbreakerProb,
      reason: `OFFLINE estimate - ${reason}. Matched: ${h.matched.slice(0, 5).join(', ') || 'none'}`,
      scoredAt: Date.now(), profileVersion: `offline:${s.profileVersion}`, costUsd: 0,
    };
    void bumpStats({ scored: 1, colour });
    void capture(job, v);
    return v;
  }

  if (!s.apiKey) return errorVerdict(job.jobId, s.profileVersion, 'No OpenRouter API key - open Settings');

  const cached = await getCachedVerdict(job.jobId, s.profileVersion);
  if (cached) {
    void bumpStats({ cacheHits: 1 });
    // Capture on a cache hit too, so turning capture on later still fills the
    // database from cards you are re-seeing rather than only brand-new ones.
    void capture(job, cached);
    return cached;
  }

  const req = buildRequest(job, s.profileJson, s.jevModel);

  try {
    const res = await queue.push(job.jobId, (signal) =>
      withRetry((sig) => callJev(req, s.apiKey, sig), {
        signal,
        attempts: 3,
        retryable: (e) => e instanceof JevError && e.retryable,
      }),
    );

    const verdict = toVerdict(job.jobId, res, s.thresholds, s.profileVersion);
    void putVerdict(verdict);
    // Keep the raw answers too: re-fitting thresholds must never re-pay for
    // scoring a card we have already scored.
    void putAnswers(job.jobId, s.jevModel, s.profileVersion, res.answers);
    void bumpStats({ scored: 1, cost: res.usage?.cost ?? 0, colour: verdict.colour });
    void capture(job, verdict);
    return verdict;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      // Scrolled past before we got to it. Not an error, and not billed.
      return errorVerdict(job.jobId, s.profileVersion, 'Skipped - scrolled past');
    }
    const msg = e instanceof Error ? e.message : String(e);
    void bumpStats({ errors: 1 });
    return errorVerdict(job.jobId, s.profileVersion, msg);
  }
}

// --- Tier 2: full-JD analysis --------------------------------------------
//
// Naukri's detail page is a client-rendered SPA whose JD arrives through a
// reCAPTCHA-gated API. We never call that API or touch the captcha. Instead we
// open the page in a background tab, let Naukri's own scripts fetch and render
// the JD exactly as they would for a human, and read the finished DOM.

const HYDRATE_TIMEOUT_MS = 25_000;
const TAB_COOLDOWN_MS = 2_000;

/** jobId -> resolver, for a detail tab we are waiting on. */
const awaitingDetail = new Map<string, (d: JobDetail) => void>();
let lastTabAt = 0;
/** One detail tab at a time: keeps traffic shaped like ordinary browsing. */
let tabChain: Promise<unknown> = Promise.resolve();

function scrapeInTab(job: JobCard): Promise<JobDetail> {
  const run = async (): Promise<JobDetail> => {
    const since = Date.now() - lastTabAt;
    if (since < TAB_COOLDOWN_MS) await delay(TAB_COOLDOWN_MS - since);
    lastTabAt = Date.now();

    const tab = await chrome.tabs.create({ url: naukriUrl(job.url), active: false });
    try {
      return await new Promise<JobDetail>((resolve, reject) => {
        const timer = setTimeout(() => {
          awaitingDetail.delete(job.jobId);
          reject(new Error('Job page did not finish loading in time'));
        }, HYDRATE_TIMEOUT_MS);

        awaitingDetail.set(job.jobId, (d) => {
          clearTimeout(timer);
          awaitingDetail.delete(job.jobId);
          resolve(d);
        });
      });
    } finally {
      if (tab.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
    }
  };

  // Serialise through a chain so two clicks never open two tabs at once.
  const next = tabChain.then(run, run);
  tabChain = next.catch(() => {});
  return next;
}

async function deep(job: JobCard): Promise<DeepAnalysis> {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('No OpenRouter API key - open Settings');
  if (!s.profileJson) throw new Error('No profile yet - open Settings');

  const cached = await getCachedAnalysis(job.jobId, s.profileVersion);
  if (cached) return cached;

  const detail = await scrapeInTab(job);
  const analysis = await analyseDeep(
    job, detail, s.profileJson, s.profileVersion, s.apiKey, s.chatModel);

  void putAnalysis(analysis);
  void bumpStats({ cost: analysis.costUsd ?? 0 });

  // Fold the full-JD read into the saved row: the analysis itself, and the
  // contacts only the full description carries.
  void (async () => {
    const existing = await getJob(job.jobId);
    if (existing) await patchJob(job.jobId, { analysis });
    else {
      const v = await getCachedVerdict(job.jobId, s.profileVersion);
      if (v) await capture(job, v, analysis);
    }
    await captureDetail(job, detail);
    announceDbChange();
  })();

  return analysis;
}

// --- profile --------------------------------------------------------------

async function handleParseProfile(markdown: string) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('Add your OpenRouter API key first');
  const { profile, cost } = await parseProfile(markdown, s.apiKey, s.chatModel);
  const version = await hashProfile(profile);
  await saveSettings({ profileMarkdown: markdown, profileJson: profile, profileVersion: version });
  void bumpStats({ cost });
  // Verdicts are keyed by profile version, so old ones simply stop matching.
  return { profile, version };
}

// --- calibration ----------------------------------------------------------

async function getCorpus() {
  const s = await getSettings();
  const [cards, labels, answers] = await Promise.all([
    getCards(), getLabels(), getAnswers(s.jevModel, s.profileVersion),
  ]);
  cards.sort((a, b) => b.seenAt - a.seenAt);
  return {
    cards: cards.map((c) => ({ ...c, url: naukriUrl(c.url) })),
    labels,
    scoredIds: Object.keys(answers),
    thresholds: s.thresholds,
    model: s.jevModel,
    hasKey: Boolean(s.apiKey),
    hasProfile: Boolean(s.profileJson),
    offlineMode: s.offlineMode,
  };
}

/**
 * Score every labelled card that has no Jev answers yet, then fit thresholds
 * to the user's labels. Cards already scored cost nothing.
 */
async function runFit(onProgress?: (done: number, total: number) => void) {
  const s = await getSettings();
  if (!s.profileJson) throw new Error('No profile yet — parse one in Settings first.');
  if (!s.apiKey) throw new Error('Calibration needs an OpenRouter API key.');

  const [cards, labels, existing] = await Promise.all([
    getCards(), getLabels(), getAnswers(s.jevModel, s.profileVersion),
  ]);
  const labelled = cards.filter((c) => labels[c.jobId]);
  if (!labelled.length) throw new Error('Label some cards first.');

  const todo = labelled.filter((c) => !existing[c.jobId]);
  let done = 0, spent = 0, failed = 0;

  await Promise.all(
    todo.map((c) =>
      queue
        .push(`fit:${c.jobId}`, (signal) =>
          withRetry((sig) => callJev(buildRequest(c, s.profileJson!, s.jevModel), s.apiKey, sig), {
            signal, attempts: 4, baseMs: 800,
            retryable: (e) => e instanceof JevError && e.retryable,
          }))
        .then((res) => {
          existing[c.jobId] = res.answers;
          spent += res.usage?.cost ?? 0;
          void putAnswers(c.jobId, s.jevModel, s.profileVersion, res.answers);
        })
        .catch(() => { failed++; })
        .finally(() => onProgress?.(++done, todo.length)),
    ),
  );

  const set: LabelledCard[] = labelled
    .filter((c) => existing[c.jobId])
    .map((c) => ({ jobId: c.jobId, label: labels[c.jobId] as Label, answers: existing[c.jobId]! }));

  if (!set.length) throw new Error('No cards could be scored — check the API key and your credit.');

  // Fit the free local scorer on the same labels, so the page can say whether
  // Jev is actually earning its cost or whether offline mode would do.
  const baselineSet: LabelledCard[] = set.map((c) => {
    const card = labelled.find((l) => l.jobId === c.jobId)!;
    const h = heuristicScore(card, s.profileJson!);
    return {
      jobId: c.jobId, label: c.label,
      answers: {
        fit: { type: 'score', score: h.fitScore, probabilities: {}, confidence: 0.7 },
        seniority: { type: 'choice', choice: h.seniority, probabilities: {} },
        dealbreaker: { type: 'noul', noul: h.dealbreakerProb },
      },
    };
  });

  void bumpStats({ cost: spent });
  return {
    fit: fitThresholds(set, s.thresholds),
    keywordFit: fitThresholds(baselineSet, s.thresholds),
    scored: set.length, newlyScored: todo.length - failed, failed, spent,
  };
}

// --- the saved-jobs page's data -------------------------------------------

async function getDb() {
  const [jobs, companies, s, stats, applied] = await Promise.all([
    getJobs(), refreshCompanyCounts(), getSettings(), getStats(), getApplied(),
  ]);
  const appliedTo = new Map(applied.filter((a) => a.status !== 'dismissed').map((a) => [a.jobId, a]));
  jobs.sort((a, b) => b.scoredAt - a.scoredAt);
  companies.sort((a, b) => b.jobCount - a.jobCount || a.name.localeCompare(b.name));
  return {
    // Rows saved before links were made absolute still hold relative ones.
    jobs: jobs.map((j) => ({
      ...j, url: naukriUrl(j.url), applied: appliedTo.get(j.jobId) ?? null,
    })),
    companies,
    captureEnabled: s.captureEnabled,
    captureContacts: s.captureContacts,
    hasKey: Boolean(s.apiKey),
    // Jev calls are near-uniform in size, so the running average is a fair
    // estimate of what the next batch will cost.
    avgCallUsd: stats.scored > 0 ? stats.totalCostUsd / stats.scored : 0,
  };
}

/**
 * Re-run company typing over every saved job. Useful after the rules change,
 * or to fill in companies captured while a job's text was thin. Types the user
 * set by hand are left alone.
 */
async function rescanCompanies() {
  const jobs = await getJobs();
  // Oldest first, so the freshest wording is the last to speak.
  for (const j of jobs.sort((a, b) => a.scoredAt - b.scoredAt)) {
    await captureCompany({
      name: j.company,
      postedBy: j.postedBy,
      text: [j.teaser ?? '', j.analysis?.raw ?? ''].join('\n'),
      emails: j.hrEmails,
      phones: j.phones,
    });
  }
  const companies = await refreshCompanyCounts();
  return {
    scanned: jobs.length,
    unknown: companies.filter((c) => c.type === 'unknown').length,
    companies: companies.length,
  };
}

// --- company typing by model ----------------------------------------------

/** Below this, Jev's pick is not worth recording: the row stays as it was. */
const COMPANY_MIN_CONFIDENCE = 0.4;

/**
 * Ask Jev to settle the type of every company the rules could not.
 *
 * Only pending rows are sent — see isPendingAnalysis. A company with nothing
 * saved against it has no evidence to send, so it is skipped rather than
 * paid for. Each call goes through the same queue and backoff as scoring.
 */
async function analyseCompanies(onProgress?: (done: number, total: number) => void) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('Typing companies needs an OpenRouter API key.');

  const [companies, jobs] = await Promise.all([getCompanies(), getJobs()]);
  const jobsFor = new Set(jobs.map((j) => j.companyKey));
  const pending = companies.filter((c) => isPendingAnalysis(c) && jobsFor.has(c.key));
  const noEvidence = companies.filter((c) => isPendingAnalysis(c) && !jobsFor.has(c.key)).length;

  if (!pending.length) {
    return { analysed: 0, settled: 0, unsure: 0, failed: 0, noEvidence, spent: 0 };
  }

  let done = 0, settled = 0, unsure = 0, failed = 0, spent = 0;

  await Promise.all(
    pending.map((c) =>
      queue
        .push(`company:${c.key}`, (signal) =>
          withRetry((sig) => callJev(buildCompanyRequest(companyEvidence(c, jobs), s.jevModel), s.apiKey, sig), {
            signal, attempts: 4, baseMs: 800,
            retryable: (e) => e instanceof JevError && e.retryable,
          }))
        .then(async (res) => {
          spent += res.usage?.cost ?? 0;
          const a = res.answers['company_type'];
          if (!a || a.type !== 'choice') { failed++; return; }

          const confidence = a.confidence ?? null;
          // An unreadable company stays unknown rather than being guessed at.
          if (a.choice === 'unknown' || (confidence !== null && confidence < COMPANY_MIN_CONFIDENCE)) {
            unsure++;
            return;
          }
          const type = a.choice as CompanyType;
          // The row prefixes this with "Jev ·", so the text itself does not.
          const pct = confidence === null ? '' : `, ${Math.round(confidence * 100)}% confident`;
          // Counted from the jobs we actually sent, not the stored jobCount,
          // which refreshCompanyCounts may not have caught up with.
          const n = jobs.filter((j) => j.companyKey === c.key).length || 1;
          await setCompanyType(c.key, {
            type,
            reason: `${COMPANY_TYPE_LABEL[type].toLowerCase()} from ${n} saved ${n === 1 ? 'posting' : 'postings'}${pct}`,
            confidence,
          });
          settled++;
        })
        .catch(() => { failed++; })
        .finally(() => onProgress?.(++done, pending.length)),
    ),
  );

  void bumpStats({ cost: spent });
  return { analysed: pending.length, settled, unsure, failed, noEvidence, spent };
}

// --- message routing ------------------------------------------------------

type Reply = (v: unknown) => void;

chrome.runtime.onMessage.addListener((msg: Msg, _sender, reply: Reply) => {
  switch (msg.type) {
    case 'SCORE':
      score(msg.job).then(reply, (e) => reply(errorVerdict(msg.job.jobId, '', String(e))));
      return true;

    case 'SCORE_CANCEL':
      queue.cancel(msg.jobId);
      return false;

    case 'DEEP':
      deep(msg.job).then(
        (a) => reply({ ok: true, analysis: a }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return true;

    case 'DETAIL_SCRAPED': {
      // Sent by the detail content script in the background tab we opened.
      const waiter = awaitingDetail.get(msg.detail.jobId);
      if (waiter) waiter(msg.detail);
      return false;
    }

    case 'PARSE_PROFILE':
      handleParseProfile(msg.markdown).then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return true;

    case 'GET_SETTINGS':
      getSettings().then(reply);
      return true;

    case 'GET_STATS':
      getStats().then(reply);
      return true;

    case 'RESET_CACHE':
      Promise.all([clearCache(), resetStats()]).then(() => reply({ ok: true }));
      return true;

    case 'GET_CORPUS':
      getCorpus().then(reply);
      return true;

    case 'SET_LABEL':
      setLabel(msg.jobId, msg.label).then(() => reply({ ok: true }));
      return true;

    case 'RUN_FIT':
      runFit((done, total) => {
        // Fire-and-forget progress; the page ignores it if it has moved on.
        void chrome.runtime.sendMessage({ type: 'FIT_PROGRESS', done, total }).catch(() => {});
      }).then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return true;

    case 'APPLY_THRESHOLDS':
      saveSettings({ thresholds: msg.thresholds })
        // Cached verdicts were coloured with the old cut-offs, so they must go.
        .then(() => clearCache())
        .then(() => reply({ ok: true }));
      return true;

    case 'CLEAR_LABELS':
      clearLabels().then(() => reply({ ok: true }));
      return true;

    case 'CLEAR_CORPUS':
      clearCorpus().then(() => reply({ ok: true }));
      return true;

    // --- saved jobs / companies ---

    case 'GET_DB':
      getDb().then(reply);
      return true;

    case 'UPDATE_JOB':
      patchJob(msg.jobId, msg.patch).then(
        (job) => reply({ ok: Boolean(job), job }),
        (e) => reply({ ok: false, error: String(e) }),
      );
      return true;

    case 'DELETE_JOB':
      deleteJob(msg.jobId)
        .then(() => refreshCompanyCounts())
        .then(() => reply({ ok: true }));
      return true;

    case 'APPLIED_SEEN':
      void (async () => {
        if (!(await getSettings()).captureEnabled) return;
        if (await addApplied(msg.records)) announceDbChange();
      })();
      return false;

    case 'SET_APPLIED':
      setApplied({
        jobId: msg.jobId, status: msg.applied ? 'applied' : 'dismissed', via: 'manual', at: Date.now(),
      }).then(
        () => reply({ ok: true }),
        (e) => reply({ ok: false, error: String(e) }),
      );
      return true;

    case 'GET_APPLIED_IDS':
      getApplied().then((rows) => reply(rows.filter((r) => r.status === 'applied').map((r) => r.jobId)));
      return true;

    case 'UPSERT_COMPANY':
      upsertCompany(msg.company).then(
        (company) => reply({ ok: true, company }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return true;

    case 'DELETE_COMPANY':
      deleteCompany(msg.key).then(() => reply({ ok: true }));
      return true;

    case 'CLEAR_DB':
      clearDb(msg.what).then(() => reply({ ok: true }));
      return true;

    case 'ANALYSE_COMPANIES':
      analyseCompanies((done, total) => {
        void chrome.runtime.sendMessage({ type: 'COMPANY_PROGRESS', done, total }).catch(() => {});
      }).then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return true;

    case 'RESCAN_COMPANIES':
      rescanCompanies().then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      return true;

    default:
      return false;
  }
});

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') await chrome.runtime.openOptionsPage();
});
