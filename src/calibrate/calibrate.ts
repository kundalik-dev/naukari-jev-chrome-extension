import type { JobCard, Thresholds } from '../shared/types.ts';
import { confidenceNote, type Evaluation, type FitResult, type Label } from '../shared/calibrate.ts';

// ---------------------------------------------------------------------------
// The in-extension calibration page. Three steps: label real cards, fit
// thresholds to those labels, apply them. No terminal, no separate corpus
// file — the cards are the ones the user has already scrolled past.
// ---------------------------------------------------------------------------

type Corpus = {
  cards: (JobCard & { seenAt: number })[];
  labels: Record<string, Label>;
  scoredIds: string[];
  thresholds: Thresholds;
  model: string;
  hasKey: boolean;
  hasProfile: boolean;
  offlineMode: boolean;
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = <T,>(msg: unknown): Promise<T> => chrome.runtime.sendMessage(msg) as Promise<T>;
const esc = (s: string | null | undefined) => {
  const d = document.createElement('div');
  d.textContent = s ?? '';
  return d.innerHTML;
};

let corpus: Corpus;
let cursor = 0;
let lastFit: FitResult | null = null;

/** Roughly what one Jev call costs: ~810 input tokens at $0.042/M, output free. */
const COST_PER_CARD = 810 * 0.042e-6;

// --- tabs -----------------------------------------------------------------

function show(pane: 'label' | 'fit' | 'apply') {
  for (const p of ['label', 'fit', 'apply'] as const) {
    $(`pane${p[0]!.toUpperCase()}${p.slice(1)}`).hidden = p !== pane;
    $(`tab${p[0]!.toUpperCase()}${p.slice(1)}`).classList.toggle('on', p === pane);
  }
  if (pane === 'fit') renderFitIntro();
  if (pane === 'apply') renderApply();
}
for (const t of ['Label', 'Fit', 'Apply'] as const) {
  $(`tab${t}`).addEventListener('click', () => show(t.toLowerCase() as 'label'));
}

// --- 1. labelling ---------------------------------------------------------

const labelCount = () => Object.keys(corpus.labels).length;

function renderLabel() {
  const total = corpus.cards.length;
  const done = labelCount();
  $('prog').textContent = total ? `${done} of ${total} cards labelled` : '';
  $('barfill').style.width = total ? `${(done / total) * 100}%` : '0';

  const stage = $('stage');

  if (!total) {
    stage.innerHTML = `<div class="warn"><b>No cards yet.</b> Open a Naukri search and scroll.
      Every card the extension sees is remembered here — browsing is what builds the set.
      Come back once you have 60 or more.</div>`;
    return;
  }
  if (cursor >= total) {
    const note = confidenceNote(done);
    stage.innerHTML = `<div class="${note.level === 'thin' ? 'warn' : 'ok'}">
        <b>${done} of ${total} labelled.</b> ${esc(note.text)}</div>
      <div class="nav2" style="margin-top:14px">
        <button id="again">Review from the start</button>
        <button id="toFit">Go to step 2 &rarr;</button>
      </div>`;
    $('again').addEventListener('click', () => { cursor = 0; renderLabel(); });
    $('toFit').addEventListener('click', () => show('fit'));
    return;
  }

  const c = corpus.cards[cursor]!;
  const prior = corpus.labels[c.jobId];
  stage.innerHTML = `
    <div class="jobcard">
      <p class="jtitle"><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title)}</a></p>
      <div class="jco">${esc(c.company)}${c.companyRating ? ` · ★ ${c.companyRating}` : ''}${
        c.postedBy ? `<span class="flag">via ${esc(c.postedBy)}</span>` : ''}</div>
      <div class="jmeta">
        <span><b>Exp</b> ${esc(c.experienceText ?? '—')}</span>
        <span><b>Salary</b> ${esc(c.salaryText ?? 'not disclosed')}</span>
        <span><b>Location</b> ${esc([c.workMode, c.locations.join(', ')].filter(Boolean).join(' · ') || '—')}</span>
        <span><b>Posted</b> ${esc(c.postedAgo ?? '—')}</span>
      </div>
      <div class="jtags">${c.skillTags.map((t) => `<span class="jtag">${esc(t)}</span>`).join('')}</div>
      ${c.teaser ? `<p class="jteaser">${esc(c.teaser)}</p>` : ''}
    </div>
    <div class="btns">
      <button class="bg" data-l="green">I'd apply<kbd>1</kbd></button>
      <button class="bo" data-l="orange">Maybe<kbd>2</kbd></button>
      <button class="br" data-l="red">I'd skip<kbd>3</kbd></button>
    </div>
    <div class="nav2">
      <button id="back">&larr; Back<kbd>&larr;</kbd></button>
      <button id="skip">Undecided &rarr;<kbd>&rarr;</kbd></button>
    </div>
    ${prior ? `<p class="hint" style="margin-top:10px">Currently <b>${prior}</b> — press a key to change it.</p>` : ''}`;

  for (const b of stage.querySelectorAll<HTMLButtonElement>('.btns button')) {
    b.addEventListener('click', () => setLabel(b.dataset['l'] as Label));
  }
  $('back').addEventListener('click', () => { if (cursor > 0) { cursor--; renderLabel(); } });
  $('skip').addEventListener('click', () => { cursor++; renderLabel(); });
}

function setLabel(label: Label) {
  const c = corpus.cards[cursor];
  if (!c) return;
  corpus.labels[c.jobId] = label;
  void send({ type: 'SET_LABEL', jobId: c.jobId, label });
  cursor++;
  renderLabel();
}

addEventListener('keydown', (e) => {
  if ($('paneLabel').hidden) return;
  if (e.key === '1') setLabel('green');
  else if (e.key === '2') setLabel('orange');
  else if (e.key === '3') setLabel('red');
  else if (e.key === 'ArrowLeft') { if (cursor > 0) { cursor--; renderLabel(); } }
  else if (e.key === 'ArrowRight') { cursor++; renderLabel(); }
});

$('resetLabels').addEventListener('click', async () => {
  if (!confirm('Clear every label? The cards themselves are kept.')) return;
  await send({ type: 'CLEAR_LABELS' });
  corpus.labels = {};
  cursor = 0;
  renderLabel();
});

// --- 2. fitting -----------------------------------------------------------

function renderFitIntro() {
  const labelled = labelCount();
  const scored = new Set(corpus.scoredIds);
  const unscored = corpus.cards.filter((c) => corpus.labels[c.jobId] && !scored.has(c.jobId)).length;

  $('fLabelled').textContent = String(labelled);
  $('fScored').textContent = String(labelled - unscored);
  $('fCost').textContent = `$${(unscored * COST_PER_CARD).toFixed(4)}`;

  const warn = $('fitWarn');
  const problem = !corpus.hasProfile
    ? 'No parsed profile yet — do that in Settings first.'
    : !corpus.hasKey
      ? 'Calibration needs an OpenRouter API key. Add one in Settings.'
      : labelled < 30
        ? `Only ${labelled} labels. Below about 30 the fitted numbers are mostly noise — keep labelling.`
        : corpus.offlineMode
          ? 'Offline mode is on, so cards are scored by keyword overlap. Calibration still calls Jev, so the fitted cut-offs apply to Jev scoring, not to offline scoring.'
          : null;
  warn.hidden = !problem;
  if (problem) warn.textContent = problem;
  ($('runFit') as HTMLButtonElement).disabled =
    !corpus.hasProfile || !corpus.hasKey || labelled === 0;
}

$('runFit').addEventListener('click', async () => {
  $('fitIntro').hidden = true;
  $('fitBusy').hidden = false;
  $('fitResult').hidden = true;
  $('fitStatus').textContent = 'Scoring your labelled cards…';
  $('fitfill').style.width = '5%';

  const res = await send<{
    ok: boolean; fit?: FitResult; keywordFit?: FitResult;
    scored?: number; failed?: number; spent?: number; error?: string;
  }>({ type: 'RUN_FIT' });

  $('fitBusy').hidden = true;
  const out = $('fitResult');
  out.hidden = false;

  if (!res.ok || !res.fit) {
    out.innerHTML = `<div class="err">${esc(res.error ?? 'Fit failed')}</div>
      <button class="ghost" id="retry">Back</button>`;
    $('retry').addEventListener('click', () => { $('fitIntro').hidden = false; out.hidden = true; renderFitIntro(); });
    return;
  }

  lastFit = res.fit;
  corpus.scoredIds = [...new Set([...corpus.scoredIds, ...Object.keys(corpus.labels)])];
  out.innerHTML = renderFitResult(res.fit, res.keywordFit ?? null, res.scored ?? 0, res.failed ?? 0, res.spent ?? 0);
  $('toApply')?.addEventListener('click', () => show('apply'));
  $('refit')?.addEventListener('click', () => { $('fitIntro').hidden = false; out.hidden = true; renderFitIntro(); });
});

function pct(a: number, b: number) {
  return b ? `${Math.round((a / b) * 100)}%` : '—';
}

function evalBlock(title: string, e: Evaluation, cls: string) {
  return `<div class="${cls}"><h4>${title}</h4>
    <div class="stat"><span>Agrees with you</span><b>${pct(e.exact, e.total)} (${e.exact}/${e.total})</b></div>
    <div class="stat"><span>Mistake cost</span><b>${e.cost}</b></div>
    <div class="stat"><span>Serious misses</span><b>${e.seriousMisses}</b></div></div>`;
}

function confusionTable(e: Evaluation) {
  const cols: Label[] = ['green', 'orange', 'red'];
  const dot = (c: string) => `<span class="dot" style="background:var(--${c})"></span>`;
  const rows = (['green', 'orange', 'red', 'grey'] as const).map((p) => {
    const cells = cols.map((w) => {
      const n = e.confusion[p][w];
      const serious = (p === 'red' && w === 'green') || (p === 'green' && w === 'red');
      const cls = p === w ? 'hit' : n > 0 && serious ? 'bad' : '';
      return `<td class="${cls}">${n}</td>`;
    }).join('');
    return `<tr><td class="rowlab">${dot(p)}${p}</td>${cells}</tr>`;
  }).join('');
  return `<table class="cm">
    <tr><th></th><th colspan="3">you said</th></tr>
    <tr><th>it says</th>${cols.map((c) => `<th>${c}</th>`).join('')}</tr>
    ${rows}</table>`;
}

function renderFitResult(fit: FitResult, keyword: FitResult | null, scored: number, failed: number, spent: number) {
  const note = confidenceNote(scored);
  const better = fit.costSaved > 0;
  return `
    ${failed ? `<div class="warn">${failed} card${failed > 1 ? 's' : ''} could not be scored and ${failed > 1 ? 'were' : 'was'} left out.</div>` : ''}
    <p class="lead">Fitted on <b>${scored}</b> labelled cards${spent ? ` · spent $${spent.toFixed(4)}` : ''}.</p>
    <div class="cmp">
      ${evalBlock('Your current cut-offs', fit.baseline, 'now')}
      ${evalBlock('Fitted cut-offs', fit.tuned, 'next')}
    </div>
    <p class="lead">${better
      ? `<span class="delta">Mistake cost drops by ${fit.costSaved}</span> — the fitted cut-offs match your judgement better.`
      : `<span class="delta bad">No improvement.</span> Your current cut-offs already fit your labels as well as anything else does. Nothing to change.`}</p>
    <h4 style="font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:18px 0 4px">Where it still disagrees</h4>
    ${confusionTable(fit.tuned)}
    <p class="hint">Green cells are agreement. Red cells are the expensive mistakes: a job
      called red that you would have applied to, or called green that you would have skipped.</p>
    ${keyword ? worthItBlock(fit, keyword) : ''}
    <div class="${note.level === 'thin' ? 'warn' : 'ok'}" style="margin:14px 0">${esc(note.text)}</div>
    <div class="nav2" style="margin-top:14px">
      <button id="refit">Back</button>
      <button id="toApply">${better ? 'Review and apply &rarr;' : 'See the numbers &rarr;'}</button>
    </div>`;
}

/**
 * Jev costs money; keyword overlap is free and runs locally. On the user's own
 * labels, say plainly which one tracks their judgement better.
 */
function worthItBlock(fit: FitResult, keyword: FitResult) {
  const d = keyword.tuned.cost - fit.tuned.cost;
  const verdict = d > 0
    ? `<b>Jev is worth it.</b> On your labels it costs ${d} fewer mistake points than free
       keyword matching does.`
    : d === 0
      ? `<b>A tie.</b> Free keyword matching matches your labels just as well here. Offline
         mode would cost you nothing and lose nothing — it is in Settings.`
      : `<b>Keyword matching wins by ${-d} points here.</b> Either the sample is too small to
         separate them, or your profile needs sharpening. Consider offline mode in Settings
         before paying for Jev.`;
  return `<h4 style="font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:18px 0 4px">Is Jev earning its cost?</h4>
    <div class="cmp">
      ${evalBlock('Jev (paid)', fit.tuned, d >= 0 ? 'next' : 'now')}
      ${evalBlock('Free keyword matching', keyword.tuned, d < 0 ? 'next' : 'now')}
    </div>
    <p class="lead">${verdict}</p>`;
}

// --- 3. apply -------------------------------------------------------------

function renderApply() {
  const body = $('applyBody');
  if (!lastFit) {
    body.innerHTML = `<p class="lead">Run the fit first.</p>
      <button class="ghost" id="goFit">Go to step 2</button>`;
    $('goFit').addEventListener('click', () => show('fit'));
    return;
  }
  const t = lastFit.thresholds;
  const c = corpus.thresholds;
  const row = (label: string, now: number, next: number) =>
    `<div><span>${label}</span><b>${next}</b>${now !== next ? ` <span style="font-size:11.5px">was ${now}</span>` : ''}</div>`;

  body.innerHTML = `
    <p class="lead">These replace your current cut-offs. Cached verdicts are cleared, so cards
      are re-coloured with the new lines as you scroll.</p>
    <div class="nums">
      ${row('Green at or above', c.green, t.green)}
      ${row('Orange at or above', c.orange, t.orange)}
      ${row('Grey below confidence', c.minConfidence, t.minConfidence)}
      ${row('Red when dealbreaker above', c.dealbreaker, t.dealbreaker)}
    </div>
    <button class="primary big" id="doApply">Apply these thresholds</button>
    <p class="hint" style="margin-top:12px">You can change them by hand in Settings afterwards,
      and re-run this whenever your profile or your standards shift.</p>`;

  $('doApply').addEventListener('click', async () => {
    const btn = $('doApply') as HTMLButtonElement;
    btn.disabled = true;
    await send({ type: 'APPLY_THRESHOLDS', thresholds: t });
    corpus.thresholds = t;
    body.innerHTML = `<div class="ok"><b>Applied.</b> Your cut-offs are now
      green ≥ ${t.green}, orange ≥ ${t.orange}, grey below ${t.minConfidence} confidence,
      red when a dealbreaker is over ${t.dealbreaker}. Open a Naukri search to see them.</div>`;
  });
}

// --- boot -----------------------------------------------------------------

void (async () => {
  corpus = await send<Corpus>({ type: 'GET_CORPUS' });
  // Start at the first unlabelled card so a second visit resumes.
  cursor = corpus.cards.findIndex((c) => !corpus.labels[c.jobId]);
  if (cursor < 0) cursor = corpus.cards.length;
  show('label');
  renderLabel();
})();
