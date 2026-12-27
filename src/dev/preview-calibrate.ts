// ---------------------------------------------------------------------------
// Renders the real calibration page outside Chrome, against the real captured
// corpus, by standing in for the chrome.* APIs it talks to.
//
// It uses the genuine fitter and the genuine heuristic scorer, so what you see
// is the real page behaving on real data — only the transport is faked.
//
//   npm run preview:calibrate   then open http://127.0.0.1:8788
// ---------------------------------------------------------------------------
import { fitThresholds, type Label, type LabelledCard } from '../shared/calibrate.ts';
import { heuristicScore } from '../shared/heuristic.ts';
import { DEFAULT_SETTINGS, DEFAULT_THRESHOLDS, type JobCard, type Profile, type Thresholds } from '../shared/types.ts';
import { parseExperience, parseSalaryLpa, parseLocation, cleanTeaser } from '../content/extract.ts';

type Raw = Record<string, Record<string, unknown>>;

const [rawRes, profileRes] = await Promise.all([fetch('/corpus/raw.json'), fetch('/corpus/profile.json')]);
const raw = (await rawRes.json()) as Raw;
const profile = (await profileRes.json()) as Profile;

const toCard = (r: Record<string, any>): JobCard & { seenAt: number } => {
  const { workMode, locations } = parseLocation(r['locationText']);
  return {
    jobId: r['jobId'], title: r['title'], url: r['url'], company: r['company'],
    postedBy: r['postedBy'] ? String(r['postedBy']).replace(/^posted by\s*/i, '') : null,
    companyRating: r['companyRating'] ?? null, reviewCount: r['reviewCount'] ?? null,
    experienceText: r['experienceText'], experienceYears: parseExperience(r['experienceText']),
    salaryText: r['salaryText'], salaryLpa: parseSalaryLpa(r['salaryText']),
    workMode, locations, skillTags: r['skillTags'] ?? [],
    teaser: cleanTeaser(r['teaser']), postedAgo: r['postedAgo'], seenAt: Date.now(),
  };
};

const cards = Object.values(raw).map(toCard);
const labels: Record<string, Label> = JSON.parse(localStorage.getItem('previewLabels') ?? '{}');
let thresholds: Thresholds = { ...DEFAULT_THRESHOLDS };

/** Stand-in Jev answers, from the local heuristic. Shape-identical to the real thing. */
const answersFor = (c: JobCard) => {
  const h = heuristicScore(c, profile);
  return {
    fit: { type: 'score' as const, score: h.fitScore, probabilities: {}, confidence: 0.7 },
    seniority: { type: 'choice' as const, choice: h.seniority, probabilities: {} },
    dealbreaker: { type: 'noul' as const, noul: h.dealbreakerProb },
  };
};

(globalThis as any).chrome = {
  runtime: {
    getURL: (p: string) => `/${p}`,
    sendMessage: async (msg: any) => {
      switch (msg.type) {
        case 'GET_SETTINGS':
          return { ...DEFAULT_SETTINGS, profileMarkdown: '# Preview User', profileJson: profile };
        case 'GET_CORPUS':
          return { cards, labels, scoredIds: [], thresholds, model: 'preview/heuristic',
                   hasKey: true, hasProfile: true, offlineMode: false };
        case 'SET_LABEL':
          if (msg.label) labels[msg.jobId] = msg.label; else delete labels[msg.jobId];
          localStorage.setItem('previewLabels', JSON.stringify(labels));
          return { ok: true };
        case 'CLEAR_LABELS':
          for (const k of Object.keys(labels)) delete labels[k];
          localStorage.setItem('previewLabels', '{}');
          return { ok: true };
        case 'RUN_FIT': {
          const set: LabelledCard[] = cards
            .filter((c) => labels[c.jobId])
            .map((c) => ({ jobId: c.jobId, label: labels[c.jobId]!, answers: answersFor(c) }));
          if (!set.length) return { ok: false, error: 'Label some cards first.' };
          await new Promise((r) => setTimeout(r, 400)); // make the busy state visible
          // Stand in for the paid/free split: perturb one so they differ visibly.
          const weaker: LabelledCard[] = set.map((c) => ({
            ...c,
            answers: { ...c.answers, fit: { ...c.answers.fit, score: Math.max(0, (c.answers.fit as any).score - 1) } as any },
          }));
          return {
            ok: true,
            fit: fitThresholds(set, thresholds),
            keywordFit: fitThresholds(weaker, thresholds),
            scored: set.length, failed: 0, spent: 0,
          };
        }
        case 'APPLY_THRESHOLDS':
          thresholds = msg.thresholds;
          return { ok: true };
        default:
          return {};
      }
    },
  },
  tabs: { create: ({ url }: { url: string }) => window.open(url, '_blank') },
  storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
};

await import('../calibrate/calibrate.ts');
