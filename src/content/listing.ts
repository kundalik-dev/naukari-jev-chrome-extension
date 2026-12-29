import type { Colour, DeepAnalysis, JobCard, Settings, Verdict } from '../shared/types.ts';
import type { AppliedRecord } from '../shared/applied.ts';
import { ANY_CARD, APPLY_SEL, extractCard } from './extract.ts';

// ---------------------------------------------------------------------------
// Search-results page. Observes cards, asks the worker to score them, paints
// the result. Holds no API key: everything goes over chrome.runtime.
// ---------------------------------------------------------------------------

type State = 'pending' | Verdict;

const states = new Map<string, State>();
let settings: Settings | null = null;
/** Jobs known to be applied to, so their badge can say so. */
let applied = new Set<string>();

const send = <T,>(msg: unknown): Promise<T> => chrome.runtime.sendMessage(msg) as Promise<T>;

// --- painting -------------------------------------------------------------

const COLOUR_CLASSES = ['njv-green', 'njv-orange', 'njv-red', 'njv-grey', 'njv-pending'];

function paint(el: HTMLElement, state: State): void {
  el.classList.remove(...COLOUR_CLASSES);
  el.classList.add('njv-card');

  if (state === 'pending') {
    el.classList.add('njv-pending');
    setBadge(el, '…', 'Scoring…', 'grey');
    return;
  }

  const colour: Colour = state.colour;
  el.classList.add(`njv-${colour}`);
  el.classList.toggle('njv-fade', colour === 'red' && settings?.fadeRed !== false);
  el.classList.toggle('njv-hidden', colour === 'red' && settings?.hideRed === true);

  const label =
    state.fitScore != null
      ? `${state.fitScore.toFixed(1)}${state.seniority ? ` · ${state.seniority}` : ''}`
      : '?';
  const done = applied.has(state.jobId);
  setBadge(el, done ? `${label} · Applied ✓` : label,
    done ? `You have applied to this job.\n${state.reason}` : state.reason, colour);
}

function setBadge(el: HTMLElement, label: string, tooltip: string, colour: Colour): void {
  let badge = el.querySelector<HTMLButtonElement>('.njv-badge');
  if (!badge) {
    badge = document.createElement('button');
    badge.className = 'njv-badge';
    badge.type = 'button';
    badge.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      void openPanel(el);
    });
    el.appendChild(badge);
  }
  badge.dataset.colour = colour;
  badge.textContent = label;
  badge.title = `${tooltip}\n\nClick for a full-description analysis`;
}

// --- Tier 2 panel ---------------------------------------------------------

function esc(s: string): string {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

const chips = (items: string[]) =>
  items.length ? items.map((s) => `<span class="njv-chip">${esc(s)}</span>`).join('') : '<em>none</em>';

async function openPanel(card: HTMLElement): Promise<void> {
  const existing = card.querySelector('.njv-panel');
  if (existing) {
    existing.remove();
    return; // click again to collapse
  }

  const panel = document.createElement('div');
  panel.className = 'njv-panel';
  panel.innerHTML = '<div class="njv-panel-loading">Opening the job page and reading the full description…</div>';
  card.appendChild(panel);

  let job: JobCard;
  try {
    job = extractCard(card);
  } catch {
    panel.innerHTML = '<div class="njv-panel-error">Could not read this card.</div>';
    return;
  }

  const res = await send<{ ok: boolean; analysis?: DeepAnalysis; error?: string }>({ type: 'DEEP', job });

  if (!res?.ok || !res.analysis) {
    panel.innerHTML = `<div class="njv-panel-error">${esc(res?.error ?? 'Analysis failed')}</div>`;
    return;
  }

  const a = res.analysis;
  panel.innerHTML = `
    <div class="njv-panel-verdict">${esc(a.verdictLine)}</div>
    <div class="njv-panel-grid">
      <div><h4>You have</h4><div class="njv-chips njv-have">${chips(a.matchedSkills)}</div></div>
      <div><h4>You lack</h4><div class="njv-chips njv-lack">${chips(a.missingSkills)}</div></div>
    </div>
    ${a.seniorityRead ? `<p class="njv-panel-note">${esc(a.seniorityRead)}</p>` : ''}
    ${a.emphasise.length ? `<h4>Lead with</h4><ul class="njv-panel-list">${
      a.emphasise.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
    ${a.coverLine ? `<h4>Opening line</h4><blockquote class="njv-panel-quote">${esc(a.coverLine)}</blockquote>` : ''}
    <div class="njv-panel-foot">Full description read · ${
      a.costUsd ? `$${a.costUsd.toFixed(4)}` : 'cached'}</div>`;
}

// --- observation ----------------------------------------------------------

const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const el = e.target as HTMLElement;
      const jobId = el.dataset['jobId'];
      if (!jobId) continue;

      if (!e.isIntersecting) {
        // Still queued and now off screen? Drop it rather than pay for it.
        if (states.get(jobId) === 'pending') {
          void chrome.runtime.sendMessage({ type: 'SCORE_CANCEL', jobId });
          states.delete(jobId);
          el.classList.remove('njv-pending');
        }
        continue;
      }

      const known = states.get(jobId);
      if (known) {
        if (known !== 'pending') paint(el, known);
        continue;
      }

      states.set(jobId, 'pending');
      paint(el, 'pending');

      let job: JobCard;
      try {
        job = extractCard(el);
      } catch {
        states.delete(jobId);
        continue;
      }

      send<Verdict>({ type: 'SCORE', job })
        .then((v) => {
          if (!v) return;
          states.set(jobId, v);
          // The node may have been recycled by Naukri's router meanwhile.
          if (el.dataset['jobId'] === jobId) paint(el, v);
        })
        .catch(() => states.delete(jobId));
    }
  },
  // Score a little before the card is actually on screen, so the colour is
  // already there by the time it arrives.
  { rootMargin: '400px 0px', threshold: 0 },
);

function attachAll(): void {
  for (const el of document.querySelectorAll<HTMLElement>(ANY_CARD)) {
    const jobId = el.dataset['jobId'];
    if (!jobId) continue;
    // Naukri's client-side router recycles card nodes for different jobs, so
    // bind against the job id rather than a plain "seen" flag.
    if (el.dataset['njvFor'] === jobId) continue;
    if (el.dataset['njvFor']) {
      el.classList.remove(...COLOUR_CLASSES, 'njv-fade', 'njv-hidden');
      el.querySelector('.njv-badge')?.remove();
      el.querySelector('.njv-panel')?.remove();
      // observe() on an already-observed node does nothing, so a recycled
      // card that is still on screen would never get a fresh entry and would
      // sit there blank. Drop it first to force one.
      io.unobserve(el);
    }
    el.dataset['njvFor'] = jobId;
    io.observe(el);
  }
}

let rescanTimer: number | undefined;
function scheduleRescan(): void {
  clearTimeout(rescanTimer);
  rescanTimer = setTimeout(attachAll, 150) as unknown as number;
}

function repaint(): void {
  for (const el of document.querySelectorAll<HTMLElement>(ANY_CARD)) {
    const id = el.dataset['jobId'];
    const st = id ? states.get(id) : undefined;
    if (st && st !== 'pending') paint(el, st);
  }
}

async function loadApplied(): Promise<void> {
  const ids = await send<string[]>({ type: 'GET_APPLIED_IDS' }).catch(() => null);
  if (!ids || (ids.length === applied.size && ids.every((id) => applied.has(id)))) return;
  applied = new Set(ids);
  repaint();
}

// Applying happens in another tab, so look again on coming back to this one.
document.addEventListener('visibilitychange', () => { if (!document.hidden) void loadApplied(); });

// Recommended jobs can be applied to in bulk without opening any of them.
document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target : null;
  if (!e.isTrusted || !el?.closest(APPLY_SEL.bulkButton)) return;
  const records: AppliedRecord[] = [];
  for (const card of document.querySelectorAll<HTMLElement>(ANY_CARD)) {
    const jobId = card.dataset['jobId'];
    if (jobId && card.querySelector(APPLY_SEL.bulkTick)) {
      records.push({ jobId, status: 'clicked', via: 'naukri', at: Date.now() });
    }
  }
  if (records.length) void send({ type: 'APPLIED_SEEN', records }).catch(() => {});
}, true);

async function boot(): Promise<void> {
  settings = await send<Settings>({ type: 'GET_SETTINGS' }).catch(() => null);
  if (settings && !settings.enabled) return;

  void loadApplied();
  attachAll();
  new MutationObserver(scheduleRescan).observe(document.body, { childList: true, subtree: true });

  // Re-read settings when they change, so toggling from the popup is live.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['settings']) return;
    settings = changes['settings'].newValue as Settings;
    repaint();
  });
}

void boot();
