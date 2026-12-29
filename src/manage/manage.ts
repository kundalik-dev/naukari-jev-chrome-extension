import {
  COMPANY_TYPE_LABEL, companyKey, formatPhone, isPendingAnalysis,
  type CompanyRecord, type CompanyType,
} from '../shared/db.ts';
import type { Colour, DbSnapshot, Settings, Stats } from '../shared/types.ts';
import { onDbChange } from '../shared/live.ts';
import { $, h } from '../ui/dom.ts';
import { mountShell } from '../ui/shell.ts';

// ---------------------------------------------------------------------------
// Saved jobs & companies.
//
// Everything is rendered through createElement/textContent, never innerHTML:
// every string on this page (titles, company names, JD-mined contacts) came
// from naukri.com, and an extension page runs with extension privileges.
// ---------------------------------------------------------------------------

mountShell('manage');

const send = <T,>(msg: unknown) => chrome.runtime.sendMessage(msg) as Promise<T>;

// --- state ----------------------------------------------------------------

let db: DbSnapshot = {
  jobs: [], companies: [], captureEnabled: true, captureContacts: true,
  hasKey: false, avgCallUsd: 0,
};
type JobRow = DbSnapshot['jobs'][number];
/** Company lookup by key, so a job row can show its company's type. */
let byKey = new Map<string, CompanyRecord>();
/** jobIds whose detail panel is open. Survives a re-render. */
const expanded = new Set<string>();
/** Notes typed but not saved yet, so a redraw cannot throw them away. */
const drafts = new Map<string, string>();

// --- pagination -----------------------------------------------------------

const PAGE_SIZES = [10, 25, 50];

/** Where a table is scrolled to: rows per page, and the 0-based page shown. */
type Pager = { size: number; page: number };

/** One pager per table. Both reset to page 1 whenever their filters change. */
const pagers: Record<'jobs' | 'cos', Pager> = {
  jobs: { size: 25, page: 0 },
  cos: { size: 25, page: 0 },
};

/**
 * Clamp the page to what the row count allows — deleting rows or tightening a
 * filter can strand it past the end — and return the slice to render.
 */
function paginate(p: Pager, total: number): { from: number; to: number; pages: number } {
  const pages = Math.max(1, Math.ceil(total / p.size));
  p.page = Math.min(Math.max(p.page, 0), pages - 1);
  const from = p.page * p.size;
  return { from, to: Math.min(from + p.size, total), pages };
}

/** Rows-per-page picker, the range in words, and the page steppers. */
function renderPager(
  host: HTMLElement, p: Pager, total: number, noun: string, redraw: () => void,
): void {
  host.hidden = total === 0;
  if (total === 0) { host.replaceChildren(); return; }

  const { from, to, pages } = paginate(p, total);

  const size = h('select', {});
  for (const n of PAGE_SIZES) {
    const o = h('option', { value: String(n) }, String(n));
    o.selected = n === p.size;
    size.append(o);
  }
  size.addEventListener('change', () => {
    // Stay with the row that was at the top of the page, so changing the size
    // does not throw away your place in a long list.
    const first = p.page * p.size;
    p.size = Number(size.value);
    p.page = Math.floor(first / p.size);
    redraw();
  });

  const step = (glyph: string, title: string, goTo: number, off: boolean): HTMLElement => {
    const b = h('button', { type: 'button', title, 'aria-label': title, disabled: off }, glyph);
    b.addEventListener('click', () => { p.page = goTo; redraw(); });
    return b;
  };
  const atStart = p.page === 0;
  const atEnd = p.page >= pages - 1;

  host.replaceChildren(
    h('label', { class: 'per' }, 'Rows per page', size),
    h('span', { class: 'range' }, `${from + 1}–${to} of ${total} ${noun}`),
    h('div', { class: 'nav' },
      step('«', 'First page', 0, atStart),
      step('‹', 'Previous page', p.page - 1, atStart),
      h('span', { class: 'of' }, `Page ${p.page + 1} of ${pages}`),
      step('›', 'Next page', p.page + 1, atEnd),
      step('»', 'Last page', pages - 1, atEnd)));
}

const COLOUR_WORD: Record<Colour, string> = {
  green: 'Strong match',
  orange: 'Partial match',
  red: 'Poor match',
  grey: 'Not confident',
};

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric',
  });
}

async function load(): Promise<void> {
  db = await send<DbSnapshot>({ type: 'GET_DB' });
  byKey = new Map(db.companies.map((c) => [c.key, c]));
  $<HTMLInputElement>('captureEnabled').checked = db.captureEnabled;
  $('captureOff').hidden = db.captureEnabled;
  renderJobs();
  renderCompanies();
  renderAnalyse();
  await renderOverview();
  $('updated').textContent = `Updated ${new Date().toLocaleTimeString()}`;
}

// --- staying current ------------------------------------------------------

/** How often a burst of newly scored cards may redraw the page. */
const LIVE_MS = 1000;
let liveTimer: number | undefined;
let stale = false;

/** Redrawing would close an open list, drop the caret, or change a dialog's row. */
function midEdit(): boolean {
  return $<HTMLDialogElement>('coDlg').open
    || Boolean(document.activeElement?.closest('tbody textarea, tbody select, .pager select'));
}

/**
 * Something changed: redraw soon. Changes during the wait share one redraw. A
 * page being edited tries again each second; a hidden one waits to be shown.
 */
function changed(): void {
  stale = true;
  if (liveTimer !== undefined || document.hidden) return;
  liveTimer = setTimeout(() => {
    liveTimer = undefined;
    if (!stale || document.hidden) return;
    if (midEdit()) { changed(); return; }
    stale = false;
    void load();
  }, LIVE_MS) as unknown as number;
}

onDbChange(changed);
document.addEventListener('visibilitychange', () => { if (stale) changed(); });

$('refreshBtn').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('refreshBtn');
  btn.disabled = true;
  try { await load(); } finally { btn.disabled = false; }
});

// --- overview -------------------------------------------------------------

async function renderOverview(): Promise<void> {
  const [s, stats] = await Promise.all([
    send<Settings>({ type: 'GET_SETTINGS' }), send<Stats>({ type: 'GET_STATS' }),
  ]);

  // Only the next step, so a new user is never looking at a list of chores.
  const step = !s.profileJson
    ? { text: 'Nothing can be scored until you add a profile.', link: 'Add your profile', to: 'profile' }
    : !s.apiKey && !s.offlineMode
      ? { text: 'Scoring needs an OpenRouter key, or offline mode.', link: 'Set up the AI model', to: 'model' }
      : !s.enabled
        ? { text: 'Scoring is paused.', link: 'Turn it back on', to: 'scoring' }
        : null;
  $('setup').hidden = !step;
  if (step) {
    $('setup').replaceChildren(`${step.text} `, h('a', { href: `../options/index.html#${step.to}` }, step.link));
  }

  const count = (c: Colour): number => db.jobs.filter((j) => j.colour === c).length;
  const total = db.jobs.length;
  const starred = db.jobs.filter((j) => j.starred).length;
  const untyped = db.companies.filter((c) => c.type === 'unknown').length;
  const tile = (label: string, value: string, note: string): HTMLElement =>
    h('div', { class: 'card tile' }, h('span', {}, label), h('b', {}, value), h('small', {}, note));
  $('tiles').replaceChildren(
    tile('Saved jobs', total.toLocaleString(), `${starred} starred`),
    tile('Strong matches', count('green').toLocaleString(),
      `${db.jobs.filter((j) => j.colour === 'green' && appliedState(j) === 'yes').length} applied to`),
    tile('Companies', db.companies.length.toLocaleString(), `${untyped} without a type`),
    tile('Spent on AI', `$${stats.totalCostUsd.toFixed(4)}`, `${stats.scored.toLocaleString()} cards scored`));

  $('breakdown').replaceChildren(...(['green', 'orange', 'red', 'grey'] as Colour[]).map((c) => {
    const pct = total ? Math.round((count(c) / total) * 100) : 0;
    const fill = h('i', { class: c });
    fill.style.width = `${pct}%`;
    return h('div', { class: 'share' },
      h('div', {}, h('span', {}, COLOUR_WORD[c]), h('b', {}, String(count(c))), h('small', {}, `${pct}%`)),
      h('div', { class: 'meter' }, fill));
  }));

  const best = db.jobs.filter((j) => j.colour === 'green')
    .sort((a, b) => (b.fitScore ?? 0) - (a.fitScore ?? 0) || b.scoredAt - a.scoredAt)
    .slice(0, 5);
  $('best').replaceChildren(...(best.length
    ? best.map((j) => h('div', { class: 'best-row' },
      h('div', {},
        h('a', { href: j.url || undefined, target: '_blank', rel: 'noreferrer' }, j.title),
        h('small', {}, [j.company, j.locations.join(', ')].filter(Boolean).join(' · '))),
      h('span', { class: 'pill num green' }, j.fitScore === null ? '—' : j.fitScore.toFixed(2))))
    : [h('p', { class: 'empty' }, 'No strong matches saved yet.')]));
}

// --- jobs -----------------------------------------------------------------

function jobType(j: JobRow): CompanyType {
  return byKey.get(j.companyKey)?.type ?? 'unknown';
}

function appliedState(j: JobRow): 'yes' | 'ask' | 'no' {
  return !j.applied ? 'no' : j.applied.status === 'applied' ? 'yes' : 'ask';
}

function filteredJobs(): JobRow[] {
  const q = $<HTMLInputElement>('q').value.trim().toLowerCase();
  const colour = $<HTMLSelectElement>('fColour').value;
  const type = $<HTMLSelectElement>('fType').value;
  const minScore = Number($<HTMLSelectElement>('fScore').value);
  const applied = $<HTMLSelectElement>('fApplied').value;
  const starOnly = $<HTMLInputElement>('fStar').checked;
  const sort = $<HTMLSelectElement>('fSort').value;

  let out = db.jobs.filter((j) => {
    if (colour && j.colour !== colour) return false;
    // A job with no score cannot be said to reach any minimum.
    if (minScore && (j.fitScore === null || j.fitScore < minScore)) return false;
    if (type && jobType(j) !== type) return false;
    if (starOnly && !j.starred) return false;
    if (applied && applied !== appliedState(j)) return false;
    if (!q) return true;
    const hay = [j.title, j.company, j.postedBy ?? '', j.notes, j.locations.join(' '),
      j.skillTags.join(' '), j.hrEmails.join(' '), j.phones.join(' ')].join(' ').toLowerCase();
    return hay.includes(q);
  });

  out = [...out].sort((a, b) => {
    switch (sort) {
      // Unscored (null) fit sorts last rather than winning as 0.
      case 'fitScore': return (b.fitScore ?? -1) - (a.fitScore ?? -1);
      case 'company': return a.company.localeCompare(b.company) || b.scoredAt - a.scoredAt;
      case 'title': return a.title.localeCompare(b.title);
      default: return b.scoredAt - a.scoredAt;
    }
  });
  return out;
}

function contactLine(emails: string[], phones: string[]): HTMLElement | null {
  if (!emails.length && !phones.length) return null;
  const el = h('p', { class: 'jcontact' });
  for (const e of emails) {
    el.append(h('a', { href: `mailto:${e}` }, e), ' ');
  }
  for (const p of phones) {
    el.append(h('a', { href: `tel:+91${p}` }, formatPhone(p)), ' ');
  }
  return el;
}

/**
 * A job as a table row, plus a second row carrying its detail panel when it is
 * expanded. Two rows rather than a nested table, so the columns stay aligned.
 */
function jobRow(j: JobRow): HTMLElement[] {
  const type = jobType(j);
  const score = j.fitScore === null ? '—' : j.fitScore.toFixed(2);
  const open = expanded.has(j.jobId);

  const tog = h('button', {
    type: 'button',
    'aria-expanded': open ? 'true' : 'false',
    'aria-label': `${open ? 'Hide' : 'Show'} details for ${j.title}`,
    title: open ? 'Hide details' : 'Details & notes',
  }, open ? '▾' : '▸');
  tog.addEventListener('click', () => {
    if (open) expanded.delete(j.jobId);
    else expanded.add(j.jobId);
    renderJobs();
  });

  // Experience, pay and the recruiter sit under the title: worth seeing, but
  // not worth a column each.
  const meta = [
    j.experienceText,
    j.salaryText,
    j.postedBy ? `posted by ${j.postedBy}` : '',
  ].filter((x): x is string => Boolean(x));

  const jobCell = h('td', {},
    h('div', { class: 'jtitle' },
      h('a', { href: j.url || undefined, target: '_blank', rel: 'noreferrer' }, j.title)),
    meta.length ? h('div', { class: 'jmeta' }, meta.join(' · ')) : null,
    // Clamped to one line here; the whole of it is in the detail panel.
    j.reason ? h('div', { class: 'jreason', title: j.reason }, j.reason) : null);

  const coCell = h('td', {},
    h('div', { class: 'coname' }, j.company),
    h('div', { class: 'cotype' }, h('span', { class: `pill ${type}` }, COMPANY_TYPE_LABEL[type])));

  const starLabel = `${j.starred ? 'Unstar' : 'Star'} ${j.title}`;
  const starBtn = h('button', { class: 'link star', type: 'button', title: starLabel, 'aria-label': starLabel },
    j.starred ? '★' : '☆');
  starBtn.addEventListener('click', async () => {
    await send({ type: 'UPDATE_JOB', jobId: j.jobId, patch: { starred: !j.starred } });
    await load();
  });

  const delBtn = h('button', { class: 'link danger', type: 'button' }, 'Delete');
  delBtn.addEventListener('click', async () => {
    if (!confirm(`Delete the saved record for "${j.title}" at ${j.company}?`)) return;
    await send({ type: 'DELETE_JOB', jobId: j.jobId });
    expanded.delete(j.jobId);
    await load();
  });

  const answer = (label: string, yes: boolean, name: string): HTMLElement => {
    const b = h('button', { class: 'link', type: 'button', 'aria-label': `${name}: ${j.title}` }, label);
    b.addEventListener('click', async () => {
      await send({ type: 'SET_APPLIED', jobId: j.jobId, applied: yes });
      await load();
    });
    return b;
  };
  const state = appliedState(j);
  if (state === 'yes') {
    jobCell.append(h('div', { class: 'applied' },
      h('span', { class: 'pill green' }, `✓ Applied${j.applied!.at ? ` ${fmtDate(j.applied!.at)}` : ''}`),
      j.applied!.via === 'manual' ? answer('Undo', false, 'Not applied') : null));
  } else if (state === 'ask') {
    // A click is not an application, so ask instead of assuming.
    jobCell.append(h('div', { class: 'applied' },
      h('span', { class: 'pill orange', title: 'You pressed Apply, but Naukri has not confirmed it here.' },
        j.applied!.via === 'company' ? 'Applied on company site?' : 'Did you apply?'),
      answer('Yes', true, 'I applied'), answer('No', false, 'I did not apply')));
  }

  const tr = h('tr', { class: `jrow ${j.colour}` },
    h('td', { class: 'tog' }, tog),
    jobCell,
    coCell,
    h('td', { class: 'loc' }, j.locations.length ? j.locations.join(', ') : '—'),
    h('td', { class: 'num' },
      h('span', { class: `pill num ${j.colour}`, title: COLOUR_WORD[j.colour] }, score)),
    h('td', { class: 'when' },
      fmtDate(j.scoredAt),
      j.model ? h('div', { class: 'muted tiny' }, j.model) : null),
    h('td', { class: 'acts' },
      j.url ? h('a', {
        class: 'btn', href: j.url, target: '_blank', rel: 'noreferrer',
        title: 'Open this job on Naukri', 'aria-label': `Open ${j.title} on Naukri`,
      }, 'Open ↗') : null,
      starBtn, delBtn,
      state === 'no' ? h('div', {}, answer('Mark applied', true, 'Mark applied')) : null));

  if (!open) return [tr];
  return [tr, h('tr', { class: 'jdetail-row' }, h('td', { colspan: '7' }, jobDetail(j)))];
}

function jobDetail(j: JobRow): HTMLElement {
  const box = h('div', { class: 'jdetail' });

  // The row clamps the reason to one line, so this is where it is read in full.
  if (j.reason) box.append(h('h4', {}, 'Why this score'), h('p', {}, j.reason));

  const contacts = contactLine(j.hrEmails, j.phones);
  if (contacts) box.append(h('h4', {}, 'Contacts from the posting'), contacts);

  if (j.skillTags.length) {
    const tags = h('div', {});
    for (const t of j.skillTags) tags.append(h('span', { class: 'tag' }, t));
    box.append(h('h4', {}, 'Skills on the card'), tags);
  }

  if (j.teaser) box.append(h('h4', {}, 'Card teaser'), h('p', {}, j.teaser));

  const a = j.analysis;
  if (a) {
    box.append(h('h4', {}, 'Deep analysis'), h('p', {}, a.verdictLine));
    const pair = (label: string, items: string[]) => {
      if (!items.length) return;
      box.append(h('h4', {}, label));
      const ul = h('ul', {});
      for (const i of items) ul.append(h('li', {}, i));
      box.append(ul);
    };
    pair('Matched skills', a.matchedSkills);
    pair('Missing skills', a.missingSkills);
    pair('Emphasise', a.emphasise);
    if (a.seniorityRead) box.append(h('h4', {}, 'Seniority'), h('p', {}, a.seniorityRead));
    if (a.coverLine) box.append(h('h4', {}, 'Cover line'), h('p', {}, a.coverLine));
  } else {
    box.append(h('p', { class: 'muted' },
      'No deep analysis saved. Click the badge on the card in Naukri to run one — it reads the full description.'));
  }

  box.append(h('h4', {}, 'Your notes'));
  const ta = h('textarea', { rows: '3', placeholder: 'Applied on…, recruiter said…, follow up on…' });
  ta.value = drafts.get(j.jobId) ?? j.notes;
  ta.addEventListener('input', () => drafts.set(j.jobId, ta.value));
  const saveNotes = h('button', { class: 'primary', type: 'button' }, 'Save notes');
  const saved = h('span', { class: 'muted', style: 'margin-left:9px' });
  saveNotes.addEventListener('click', async () => {
    await send({ type: 'UPDATE_JOB', jobId: j.jobId, patch: { notes: ta.value } });
    drafts.delete(j.jobId);
    // Keep the panel open and the caret where it was: a full reload here
    // would throw away what the user is in the middle of typing elsewhere.
    const row = db.jobs.find((x) => x.jobId === j.jobId);
    if (row) row.notes = ta.value;
    saved.textContent = 'Saved';
    setTimeout(() => { saved.textContent = ''; }, 2000);
  });
  box.append(ta, h('div', {}, saveNotes, saved));

  return box;
}

function renderJobs(): void {
  const list = $('jobList');
  const rows = filteredJobs();
  const { from, to } = paginate(pagers.jobs, rows.length);
  list.replaceChildren(...rows.slice(from, to).flatMap(jobRow));
  renderPager($('jobsPager'), pagers.jobs, rows.length, 'jobs', renderJobs);
  $('jobsTable').hidden = rows.length === 0;

  const empty = $('jobsEmpty');
  empty.hidden = rows.length > 0;
  empty.textContent = db.jobs.length === 0
    ? db.captureEnabled
      ? 'Nothing saved yet. Scroll a Naukri listing with scoring on and jobs will land here as they are scored.'
      : 'Nothing saved, and capturing is off. Turn on “Save new jobs” to start recording scored jobs.'
    : 'No saved job matches these filters.';

  $('jobCount').textContent = rows.length === db.jobs.length
    ? `${db.jobs.length} saved ${db.jobs.length === 1 ? 'job' : 'jobs'}`
    : `${rows.length} of ${db.jobs.length} saved jobs`;
}

// --- companies ------------------------------------------------------------

function filteredCompanies(): CompanyRecord[] {
  const q = $<HTMLInputElement>('cq').value.trim().toLowerCase();
  const type = $<HTMLSelectElement>('cType').value;
  return db.companies.filter((c) => {
    if (type && c.type !== type) return false;
    if (!q) return true;
    return [c.name, c.notes, c.hrEmails.join(' '), c.phones.join(' '), c.postedBy.join(' ')]
      .join(' ').toLowerCase().includes(q);
  });
}

function companyRow(c: CompanyRecord): HTMLElement {
  const name = h('td', {},
    h('div', { class: 'coname' }, c.name),
    c.postedBy.length ? h('div', { class: 'conote' }, `via ${c.postedBy.join(', ')}`) : null,
    c.notes ? h('div', { class: 'conote' }, c.notes) : null);

  // The type is the one field worth changing without opening a dialog.
  const sel = h('select', { 'aria-label': `Type for ${c.name}` });
  for (const t of ['product', 'service', 'c2h', 'unknown'] as CompanyType[]) {
    const o = h('option', { value: t }, COMPANY_TYPE_LABEL[t]);
    if (t === c.type) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', async () => {
    await send({ type: 'UPSERT_COMPANY', company: { ...c, type: sel.value as CompanyType } });
    await load();
  });
  const typeCell = h('td', {}, sel, h('div',
    { class: c.typeSource === 'model' ? 'reason model' : 'reason' },
    c.typeSource === 'user' ? 'set by you' : c.typeReason || 'not yet typed'));

  const emails = h('td', {});
  if (c.hrEmails.length) {
    for (const e of c.hrEmails) emails.append(h('a', { href: `mailto:${e}` }, e), h('br', {}));
  } else emails.append(h('span', { class: 'muted' }, '—'));

  const phones = h('td', {});
  if (c.phones.length) {
    for (const p of c.phones) phones.append(h('a', { href: `tel:+91${p}` }, formatPhone(p)), h('br', {}));
  } else phones.append(h('span', { class: 'muted' }, '—'));

  const edit = h('button', { class: 'link', type: 'button' }, 'Edit');
  edit.addEventListener('click', () => openDialog(c));
  const del = h('button', { class: 'link danger', type: 'button' }, 'Delete');
  del.addEventListener('click', async () => {
    if (!confirm(`Delete ${c.name}? Its saved jobs stay — only the company row goes.`)) return;
    await send({ type: 'DELETE_COMPANY', key: c.key });
    await load();
  });

  return h('tr', {}, name, typeCell, emails, phones,
    h('td', { class: 'num' }, String(c.jobCount)),
    h('td', { class: 'acts' }, edit, del));
}

function renderCompanies(): void {
  const rows = filteredCompanies();
  const { from, to } = paginate(pagers.cos, rows.length);
  $('coList').replaceChildren(...rows.slice(from, to).map(companyRow));
  renderPager($('cosPager'), pagers.cos, rows.length, 'companies', renderCompanies);
  $('cosTable').hidden = rows.length === 0;

  const empty = $('cosEmpty');
  empty.hidden = rows.length > 0;
  empty.textContent = db.companies.length === 0
    ? 'No companies yet. They are added as jobs get scored, or add one by hand.'
    : 'No company matches these filters.';

  $('coCount').textContent = rows.length === db.companies.length
    ? `${db.companies.length} ${db.companies.length === 1 ? 'company' : 'companies'}`
    : `${rows.length} of ${db.companies.length} companies`;
}

// --- model typing ---------------------------------------------------------

/** Companies the model could still settle, and that have evidence to send. */
function pendingCompanies(): CompanyRecord[] {
  const withJobs = new Set(db.jobs.map((j) => j.companyKey));
  return db.companies.filter((c) => isPendingAnalysis(c) && withJobs.has(c.key));
}

function renderAnalyse(): void {
  const pending = pendingCompanies();
  const btn = $<HTMLButtonElement>('analyseBtn');
  const panel = $('analyse');
  const blurb = $('analyseBlurb');
  const plural = pending.length === 1 ? 'company' : 'companies';

  panel.classList.toggle('done', pending.length === 0);

  if (!db.companies.length) {
    btn.disabled = true;
    btn.textContent = 'Analyse';
    blurb.textContent = 'Nothing saved yet to analyse.';
    return;
  }
  if (!pending.length) {
    btn.disabled = true;
    btn.textContent = 'All settled';
    blurb.textContent =
      'Every saved company has a type the rules called outright, the model settled, or you set '
      + 'yourself. Change one on its row and your answer is kept.';
    return;
  }
  if (!db.hasKey) {
    btn.disabled = true;
    btn.textContent = 'Needs an API key';
    blurb.textContent =
      pending.length + ' ' + plural + ' still unsettled, but typing them calls Jev. '
      + 'Add your OpenRouter key in Settings first.';
    return;
  }

  btn.disabled = false;
  btn.textContent = 'Analyse ' + pending.length;
  // The estimate comes from what Jev calls have actually cost here, not a guess.
  const est = db.avgCallUsd > 0
    ? ' About $' + (db.avgCallUsd * pending.length).toFixed(4)
      + ', going by what calls have cost so far.'
    : '';
  blurb.textContent =
    pending.length + ' ' + plural + ' the rules could not call. Sends everything saved about '
    + 'each one — its postings, titles, skills and any full-description read — to Jev, which '
    + 'picks the type and says how sure it is. Ones you have settled, or the rules called '
    + 'outright, are left out.' + est;
}

/** Progress ticks arrive from the worker while a batch runs. */
chrome.runtime.onMessage.addListener((m: { type?: string; done?: number; total?: number }) => {
  if (m?.type !== 'COMPANY_PROGRESS') return;
  const done = m.done ?? 0;
  const total = Math.max(m.total ?? 1, 1);
  $('analyseFill').style.width = Math.round((done / total) * 100) + '%';
  $('analyseMsg').textContent = 'Typing companies… ' + done + ' of ' + total;
});

$('analyseBtn').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('analyseBtn');
  const total = pendingCompanies().length;
  btn.disabled = true;
  btn.textContent = 'Analysing…';
  $('analyseResult').hidden = true;
  $('analyseProg').hidden = false;
  $('analyseFill').style.width = '0%';
  $('analyseMsg').textContent = 'Typing companies… 0 of ' + total;

  type Res = {
    ok: boolean; error?: string;
    analysed?: number; settled?: number; unsure?: number; failed?: number;
    noEvidence?: number; spent?: number;
  };
  const r = await send<Res>({ type: 'ANALYSE_COMPANIES' });
  $('analyseProg').hidden = true;

  const out = $('analyseResult');
  if (!r.ok) {
    out.className = 'msg err flush';
    out.textContent = r.error ?? 'Could not type the companies.';
  } else {
    const bits = ['Typed ' + r.settled + ' of ' + r.analysed + '.'];
    // An honest 'unsure' is a result, not a failure — say so plainly.
    if (r.unsure) bits.push(r.unsure + ' left unknown: Jev could not tell from what is saved.');
    if (r.failed) bits.push(r.failed + ' failed.');
    if (r.noEvidence) bits.push(r.noEvidence + ' skipped — no saved postings to judge from.');
    bits.push('Spent $' + (r.spent ?? 0).toFixed(4) + '.');
    out.className = 'msg ok flush';
    out.textContent = bits.join(' ');
  }
  out.hidden = false;
  await load();
});

// --- company dialog -------------------------------------------------------

const dlg = $<HTMLDialogElement>('coDlg');
const dEls = {
  title: $('dlgTitle'),
  name: $<HTMLInputElement>('dName'),
  key: $('dKey'),
  type: $<HTMLSelectElement>('dType'),
  emails: $<HTMLTextAreaElement>('dEmails'),
  phones: $<HTMLTextAreaElement>('dPhones'),
  notes: $<HTMLTextAreaElement>('dNotes'),
  err: $('dErr'),
};
/** The row being edited, or null when adding. */
let editing: CompanyRecord | null = null;

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function openDialog(c: CompanyRecord | null): void {
  editing = c;
  dEls.title.textContent = c ? 'Edit company' : 'Add company';
  dEls.name.value = c?.name ?? '';
  dEls.type.value = c?.type ?? 'unknown';
  dEls.emails.value = (c?.hrEmails ?? []).join('\n');
  dEls.phones.value = (c?.phones ?? []).map(formatPhone).join('\n');
  dEls.notes.value = c?.notes ?? '';
  dEls.err.hidden = true;
  showKey();
  dlg.showModal();
}

/** Show the key a name collapses to, so a duplicate is visible before saving. */
function showKey(): void {
  const name = dEls.name.value.trim();
  if (!name) { dEls.key.textContent = ''; return; }
  const key = companyKey(name);
  const clash = db.companies.find((c) => c.key === key && c.key !== editing?.key);
  dEls.key.textContent = clash
    ? `Matches the existing row "${clash.name}" — saving merges into it.`
    : `Stored as: ${key}`;
}

dEls.name.addEventListener('input', showKey);

// Cancel is a plain button, not a submit: the name box is `required`, so a
// submit from an empty form is swallowed by validation and the dialog stays
// stuck open. Closing it by hand always works.
$('dCancel').addEventListener('click', () => dlg.close('cancel'));

// However the dialog closed — Cancel, Escape, or saving — let go of the row
// so the next open starts clean and no stale error is showing.
dlg.addEventListener('close', () => {
  editing = null;
  dEls.err.hidden = true;
});

$('dSave').addEventListener('click', (e) => {
  // Saving closes the dialog, which clears `editing`; hold on to the row here
  // so the work below still knows what was being edited.
  const prev = editing;
  const name = dEls.name.value.trim();
  if (!name) {
    e.preventDefault();
    dEls.err.textContent = 'A company needs a name.';
    dEls.err.hidden = false;
    return;
  }
  // Phones are stored as bare digits so the same number written two ways is
  // one entry; anything that is not a 10-digit Indian mobile is kept verbatim.
  const phones = lines(dEls.phones.value).map((p) => {
    const d = p.replace(/\D/g, '');
    return d.length === 10 ? d : d.length === 12 && d.startsWith('91') ? d.slice(2) : p;
  });

  void (async () => {
    await send({
      type: 'UPSERT_COMPANY',
      company: {
        // An edited name that collapses to the same key updates that row; a
        // different key moves it, which is what renaming should do.
        key: prev && companyKey(name) === prev.key ? prev.key : companyKey(name),
        name,
        type: dEls.type.value as CompanyType,
        hrEmails: lines(dEls.emails.value).map((x) => x.toLowerCase()),
        phones,
        notes: dEls.notes.value.trim(),
        postedBy: prev?.postedBy ?? [],
      },
    });
    // Renaming into a different key leaves the old row behind; drop it.
    if (prev && companyKey(name) !== prev.key) {
      await send({ type: 'DELETE_COMPANY', key: prev.key });
    }
    await load();
  })();
});

$('addCoBtn').addEventListener('click', () => openDialog(null));

// --- toolbar --------------------------------------------------------------

// A changed filter or sort means a different set of rows, so page 1 is the
// only page that is certain to exist — and the only one worth looking at.
for (const id of ['q', 'fColour', 'fScore', 'fType', 'fApplied', 'fSort', 'fStar']) {
  $(id).addEventListener('input', () => { pagers.jobs.page = 0; renderJobs(); });
}
for (const id of ['cq', 'cType']) {
  $(id).addEventListener('input', () => { pagers.cos.page = 0; renderCompanies(); });
}

$<HTMLInputElement>('captureEnabled').addEventListener('change', async (e) => {
  const on = (e.target as HTMLInputElement).checked;
  const settings = await send<Record<string, unknown>>({ type: 'GET_SETTINGS' });
  await chrome.storage.local.set({ settings: { ...settings, captureEnabled: on } });
  await load();
});

$('clearJobs').addEventListener('click', async () => {
  if (!db.jobs.length) return;
  if (!confirm(`Delete all ${db.jobs.length} saved jobs? Your notes, stars and applied marks go with them. Companies stay.`)) return;
  await send({ type: 'CLEAR_DB', what: 'jobs' });
  expanded.clear();
  await load();
});

$('clearCos').addEventListener('click', async () => {
  if (!db.companies.length) return;
  if (!confirm(`Delete all ${db.companies.length} companies, including the types and contacts you set? Saved jobs stay.`)) return;
  await send({ type: 'CLEAR_DB', what: 'companies' });
  await load();
});

$('rescanBtn').addEventListener('click', async (e) => {
  const btn = e.target as HTMLButtonElement;
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Re-typing…';
  try {
    const r = await send<{ ok: boolean; scanned?: number; unknown?: number; error?: string }>(
      { type: 'RESCAN_COMPANIES' });
    await load();
    alert(r.ok
      ? 'Re-read ' + r.scanned + ' saved jobs with the free keyword rules. '
        + r.unknown + ' companies still have no clear type — analyse or set those.'
      : 'Could not re-type: ' + r.error);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

$('exportBtn').addEventListener('click', () => {
  const blob = new Blob(
    [JSON.stringify({ exportedAt: new Date().toISOString(), jobs: db.jobs, companies: db.companies }, null, 2)],
    { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `naukri-fit-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// Settings are edited on another page, and a backup imported there changes the
// rows too, so an open copy of this page has to follow along.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes['settings'] || changes['importedAt']) void load();
  // Counters move on every scored card, even with saving switched off.
  else if (changes['stats']) changed();
});

void load();
