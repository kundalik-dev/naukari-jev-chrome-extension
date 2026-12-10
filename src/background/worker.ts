import type { DeepAnalysis, JobCard, JobDetail, Msg, Verdict } from '../shared/types.ts';
import { buildRequest, callJev, JevError } from './jev.ts';
import { analyseDeep, parseProfile } from './chat.ts';
import { Queue, delay, withRetry } from './queue.ts';
import { errorVerdict, toVerdict } from '../shared/verdict.ts';
import { heuristicScore } from '../shared/heuristic.ts';
import { decideColour } from '../shared/verdict.ts';
import {
  bumpStats, clearCache, getCachedAnalysis, getCachedVerdict, getSettings, getStats,
  hashProfile, putAnalysis, putVerdict, resetStats, saveSettings,
} from './store.ts';

// ---------------------------------------------------------------------------
// The service worker is the only place the API key is ever read. Content
// scripts share an execution origin with naukri.com's own page scripts, so
// they must never hold it; they ask for verdicts over chrome.runtime instead.
// ---------------------------------------------------------------------------

const queue = new Queue(4);

// --- Tier 1: score one card ----------------------------------------------

async function score(job: JobCard): Promise<Verdict> {
  const s = await getSettings();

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
    return v;
  }

  if (!s.apiKey) return errorVerdict(job.jobId, s.profileVersion, 'No OpenRouter API key - open Settings');

  const cached = await getCachedVerdict(job.jobId, s.profileVersion);
  if (cached) {
    void bumpStats({ cacheHits: 1 });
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
    void bumpStats({ scored: 1, cost: res.usage?.cost ?? 0, colour: verdict.colour });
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

    const tab = await chrome.tabs.create({ url: job.url, active: false });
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

    default:
      return false;
  }
});

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') await chrome.runtime.openOptionsPage();
});
