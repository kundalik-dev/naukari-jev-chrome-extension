import { ANY_CARD, extractCard, layoutOf, REC_SEL, SEL } from '../content/extract.ts';
import type { JobCard } from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Selector health check. Build it with `npm run verify:build`, then paste
// dist-dev/verify-selectors.js into the devtools console on any Naukri
// listing page - search results or /mnjuser/recommendedjobs. It reports how
// many cards parsed, in which layout, and which fields came back empty.
//
// Run this first whenever colours stop appearing: Naukri changing its markup
// is far and away the most likely cause.
// ---------------------------------------------------------------------------

type Report = {
  layout: { srp: number; recommended: number };
  cardsFound: number;
  parsed: number;
  failed: number;
  emptyFieldCounts: Record<string, number>;
  sample: JobCard | null;
  verdict: string;
};

function run(): Report {
  const cards = [...document.querySelectorAll<HTMLElement>(ANY_CARD)];
  const layout = {
    srp: cards.filter((e) => layoutOf(e) === 'srp').length,
    recommended: cards.filter((e) => layoutOf(e) === 'recommended').length,
  };
  const jobs: JobCard[] = [];
  let failed = 0;

  for (const el of cards) {
    try {
      jobs.push(extractCard(el));
    } catch {
      failed++;
    }
  }

  // Which fields are empty across the whole page? One empty salary is normal;
  // forty empty titles means a selector broke.
  const empty: Record<string, number> = {};
  const check: [string, (j: JobCard) => boolean][] = [
    ['title', (j) => !j.title],
    ['url', (j) => !j.url],
    ['company', (j) => !j.company],
    ['experienceText', (j) => !j.experienceText],
    ['locations', (j) => j.locations.length === 0],
    ['skillTags', (j) => j.skillTags.length === 0],
    ['teaser', (j) => !j.teaser],
    ['postedAgo', (j) => !j.postedAgo],
    ['companyRating', (j) => j.companyRating === null],
    ['salaryText', (j) => j.salaryText === null],
  ];
  for (const [name, isEmpty] of check) {
    const n = jobs.filter(isEmpty).length;
    if (n > 0) empty[name] = n;
  }

  // Fields that must be present on essentially every card. Rating and salary
  // are legitimately absent on many listings, so they are not in this list.
  const required = ['title', 'url', 'company', 'experienceText', 'locations', 'skillTags'];
  const broken = required.filter((f) => (empty[f] ?? 0) > jobs.length / 2);

  const verdict =
    cards.length === 0
      ? `BROKEN: no cards matched "${SEL.card}" or "${REC_SEL.card}" - the card selector needs updating`
      : broken.length
        ? `BROKEN: these selectors return nothing on most cards: ${broken.join(', ')}`
        : failed > 0
          ? `PARTIAL: ${failed} of ${cards.length} cards would not parse`
          : `OK: all ${jobs.length} cards parsed`;

  const report: Report = {
    layout,
    cardsFound: cards.length,
    parsed: jobs.length,
    failed,
    emptyFieldCounts: empty,
    sample: jobs[0] ?? null,
    verdict,
  };

  console.log(`[naukri-jev] ${verdict} (srp ${layout.srp}, recommended ${layout.recommended})`);
  console.table(
    jobs.slice(0, 10).map((j) => ({
      id: j.jobId, title: j.title.slice(0, 34), company: j.company.slice(0, 20),
      exp: j.experienceText, mode: j.workMode, loc: j.locations.join('/'),
      tags: j.skillTags.length, salary: j.salaryText ?? '-',
    })),
  );
  return report;
}

(globalThis as unknown as { naukriJevVerify: () => Report }).naukriJevVerify = run;
export default run();
