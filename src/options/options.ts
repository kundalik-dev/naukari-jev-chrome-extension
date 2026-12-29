import type { Profile, Settings } from '../shared/types.ts';
import { buildBackup, parseBackup, type ImportMode, type ParsedBackup } from '../shared/backup.ts';
import { dumpStores, getStats, importBackup } from '../background/store.ts';
import { $ } from '../ui/dom.ts';
import { mountShell } from '../ui/shell.ts';

mountShell('options');

const els = {
  apiKey: $<HTMLInputElement>('apiKey'),
  jevModel: $<HTMLInputElement>('jevModel'),
  chatModel: $<HTMLInputElement>('chatModel'),
  profileMd: $<HTMLTextAreaElement>('profileMd'),
  parseBtn: $<HTMLButtonElement>('parseBtn'),
  templateBtn: $<HTMLButtonElement>('templateBtn'),
  tokenCount: $<HTMLSpanElement>('tokenCount'),
  parseMsg: $<HTMLDivElement>('parseMsg'),
  jsonBox: $<HTMLDetailsElement>('jsonBox'),
  profileJson: $<HTMLPreElement>('profileJson'),
  profileVer: $<HTMLSpanElement>('profileVer'),
  enabled: $<HTMLInputElement>('enabled'),
  fadeRed: $<HTMLInputElement>('fadeRed'),
  hideRed: $<HTMLInputElement>('hideRed'),
  offlineMode: $<HTMLInputElement>('offlineMode'),
  captureEnabled: $<HTMLInputElement>('captureEnabled'),
  captureContacts: $<HTMLInputElement>('captureContacts'),
  saveBtn: $<HTMLButtonElement>('saveBtn'),
  clearBtn: $<HTMLButtonElement>('clearBtn'),
  saveMsg: $<HTMLDivElement>('saveMsg'),
  saveBar: $<HTMLDivElement>('saveBar'),
  discardBtn: $<HTMLButtonElement>('discardBtn'),
  cacheMsg: $<HTMLDivElement>('cacheMsg'),
};

const sliders = [
  ['thGreen', 'thGreenOut', 'green'],
  ['thOrange', 'thOrangeOut', 'orange'],
  ['thConf', 'thConfOut', 'minConfidence'],
  ['thDeal', 'thDealOut', 'dealbreaker'],
] as const;

const TEMPLATE = `# Your Name
Senior QA Automation Engineer · 7 years · Pune

## Tech I actually use daily
Playwright (TypeScript), TypeScript, Next.js, Python, pytest, Postgres, Docker, GitHub Actions

## Tech I know but am rusty on
Selenium/Java, Jenkins, AWS basics

## Hard constraints
- Pune or fully remote only. No relocation.
- Minimum 28 LPA.
- No pure manual-QA roles. No support or BPO.
- No night shifts.

## Looking for
SDET / QA Architect / Platform QA. Product companies preferred over services.
`;

function msg(el: HTMLElement, text: string, kind: 'ok' | 'err' | 'busy'): void {
  el.textContent = text;
  el.className = `msg ${kind}`;
  el.hidden = false;
}

/** Rough token estimate: ~4 chars per token is close enough to warn on size. */
function updateTokenCount(): void {
  const chars = els.profileMd.value.length;
  const tokens = Math.ceil(chars / 4);
  els.tokenCount.textContent = `~${tokens} tokens of profile`;
  els.tokenCount.classList.toggle('over', tokens > 800);
  els.tokenCount.title = tokens > 800
    ? 'Over ~800 tokens. This is resent on every scoring call, and Jev gets less accurate when the state carries detail that does not bear on fit.'
    : 'Resent on every scoring call. Under ~800 tokens is the target.';
}

function render(s: Settings): void {
  els.apiKey.value = s.apiKey;
  els.jevModel.value = s.jevModel;
  els.chatModel.value = s.chatModel;
  els.profileMd.value = s.profileMarkdown;
  els.enabled.checked = s.enabled;
  els.fadeRed.checked = s.fadeRed;
  els.hideRed.checked = s.hideRed;
  els.offlineMode.checked = s.offlineMode;
  els.captureEnabled.checked = s.captureEnabled;
  els.captureContacts.checked = s.captureContacts;
  syncCaptureUi();

  for (const [input, out, key] of sliders) {
    const i = $<HTMLInputElement>(input);
    i.value = String(s.thresholds[key]);
    $<HTMLOutputElement>(out).textContent = i.value;
  }

  if (s.profileJson) showProfile(s.profileJson, s.profileVersion);
  else els.jsonBox.hidden = true;
  updateTokenCount();
  markSaved();
}

// --- unsaved changes ------------------------------------------------------
//
// The form is spread over several views, so an edit can be out of sight when
// it matters. One bar covers them all, and leaving the page asks first.

const fields = [
  els.apiKey, els.jevModel, els.chatModel, els.profileMd, els.enabled, els.fadeRed, els.hideRed,
  els.offlineMode, els.captureEnabled, els.captureContacts,
  ...sliders.map(([input]) => $<HTMLInputElement>(input)),
];
const formState = (): string => JSON.stringify(
  fields.map((f) => (f instanceof HTMLInputElement && f.type === 'checkbox' ? f.checked : f.value)));

let savedState = '';
const isDirty = (): boolean => formState() !== savedState;
const updateSaveBar = (): void => { els.saveBar.hidden = !isDirty(); };
function markSaved(): void {
  savedState = formState();
  updateSaveBar();
}

for (const f of fields) f.addEventListener('input', updateSaveBar);
addEventListener('beforeunload', (e) => { if (isDirty()) e.preventDefault(); });

// Settings can change elsewhere (the popup's switches). Follow along, unless
// that would overwrite what is being typed here.
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c['settings'] && !isDirty()) void getSettings().then(render);
});

function toast(text: string): void {
  els.saveMsg.textContent = text;
  els.saveMsg.hidden = false;
  setTimeout(() => { els.saveMsg.hidden = true; }, 2200);
}

function showProfile(p: Profile, version: string): void {
  els.profileJson.textContent = JSON.stringify(p, null, 2);
  els.profileVer.textContent = version ? `· ${version}` : '';
  els.jsonBox.hidden = false;
}

/** Contact capture is a sub-setting: with capture off there is nothing to add to. */
function syncCaptureUi(): void {
  els.captureContacts.disabled = !els.captureEnabled.checked;
}

const getSettings = (): Promise<Settings> =>
  chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }) as Promise<Settings>;

async function collect(): Promise<Partial<Settings>> {
  const current = await getSettings();
  const thresholds = { ...current.thresholds };
  for (const [input, , key] of sliders) {
    thresholds[key] = Number($<HTMLInputElement>(input).value);
  }
  // A green cutoff below the orange one would make orange unreachable.
  if (thresholds.green < thresholds.orange) thresholds.green = thresholds.orange;

  return {
    apiKey: els.apiKey.value.trim(),
    jevModel: els.jevModel.value.trim() || 'typesafe/jev-1.14',
    chatModel: els.chatModel.value.trim() || 'anthropic/claude-sonnet-5-5',
    profileMarkdown: els.profileMd.value,
    enabled: els.enabled.checked,
    fadeRed: els.fadeRed.checked,
    hideRed: els.hideRed.checked,
    offlineMode: els.offlineMode.checked,
    captureEnabled: els.captureEnabled.checked,
    captureContacts: els.captureContacts.checked && els.captureEnabled.checked,
    thresholds,
  };
}

/** Merge the form into stored settings and persist. Returns what was saved. */
async function saveForm(): Promise<Settings> {
  const next = { ...(await getSettings()), ...(await collect()) };
  await chrome.storage.local.set({ settings: next });
  return next;
}

// --- wiring ---------------------------------------------------------------

for (const [input, out] of sliders) {
  $<HTMLInputElement>(input).addEventListener('input', (e) => {
    $<HTMLOutputElement>(out).textContent = (e.target as HTMLInputElement).value;
  });
}

els.profileMd.addEventListener('input', updateTokenCount);
els.captureEnabled.addEventListener('change', syncCaptureUi);

els.templateBtn.addEventListener('click', () => {
  if (els.profileMd.value.trim() && !confirm('Replace what is in the profile box?')) return;
  els.profileMd.value = TEMPLATE;
  updateTokenCount();
  updateSaveBar();
});

els.parseBtn.addEventListener('click', async () => {
  // Save first: parsing needs the key, and the worker reads it from storage.
  await saveForm();
  markSaved();

  els.parseBtn.disabled = true;
  msg(els.parseMsg, 'Parsing your profile…', 'busy');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'PARSE_PROFILE', markdown: els.profileMd.value,
    }) as { ok: boolean; profile?: Profile; version?: string; error?: string };

    if (!res.ok || !res.profile) throw new Error(res.error ?? 'Parse failed');
    showProfile(res.profile, res.version ?? '');
    msg(els.parseMsg,
      `Parsed. ${res.profile.skillsStrong.length} strong skills, ` +
      `${res.profile.hardConstraints.excludedRoleTypes.length} excluded role types. ` +
      'Cached verdicts scored against an older profile are now ignored.', 'ok');
  } catch (e) {
    msg(els.parseMsg, e instanceof Error ? e.message : String(e), 'err');
  } finally {
    els.parseBtn.disabled = false;
  }
});

els.saveBtn.addEventListener('click', async () => {
  render(await saveForm());
  toast('Settings saved');
});

els.discardBtn.addEventListener('click', async () => { render(await getSettings()); });

els.clearBtn.addEventListener('click', async () => {
  if (!confirm('Clear every cached score and analysis, and reset the counters?')) return;
  await chrome.runtime.sendMessage({ type: 'RESET_CACHE' });
  msg(els.cacheMsg, 'Cache cleared.', 'ok');
});

// --- backup ---------------------------------------------------------------

const backup = {
  exportKey: $<HTMLInputElement>('exportKey'),
  exportBtn: $<HTMLButtonElement>('exportAllBtn'),
  importBtn: $<HTMLButtonElement>('importBtn'),
  file: $<HTMLInputElement>('importFile'),
  box: $<HTMLDivElement>('importBox'),
  title: $('importTitle'),
  summary: $('importSummary'),
  mergeBtn: $<HTMLButtonElement>('mergeBtn'),
  replaceBtn: $<HTMLButtonElement>('replaceBtn'),
  cancelBtn: $<HTMLButtonElement>('importCancelBtn'),
  msg: $<HTMLDivElement>('backupMsg'),
};

/** The checked file waiting for the user to choose merge or replace. */
let pending: ParsedBackup | null = null;

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function setBackupBusy(busy: boolean): void {
  for (const b of [backup.exportBtn, backup.importBtn, backup.mergeBtn, backup.replaceBtn, backup.cancelBtn]) {
    b.disabled = busy;
  }
}

function closeImport(): void {
  pending = null;
  backup.box.hidden = true;
}

function describe(p: ParsedBackup): string {
  const s = p.stores;
  const parts = ([
    [s.jobs, 'jobs'], [s.companies, 'companies'], [s.cards, 'seen cards'],
    [s.labels, 'calibration labels'], [s.verdicts, 'cached scores'], [s.analyses, 'deep analyses'],
    [s.applied, 'applications'],
  ] as const).flatMap(([rows, name]) => (rows ? [`${rows.length} ${name}`] : []));
  parts.push(p.settings
    ? `settings ${p.hasApiKey ? 'with an API key' : 'without an API key'}`
    : 'no settings');
  return `Contains ${parts.join(', ')}.`
    + (p.skipped ? ` ${p.skipped} unreadable entries will be skipped.` : '');
}

backup.exportBtn.addEventListener('click', async () => {
  setBackupBusy(true);
  try {
    const [settings, stats, stores] = await Promise.all([getSettings(), getStats(), dumpStores()]);
    const file = buildBackup({ settings, stats, stores }, { includeApiKey: backup.exportKey.checked });
    const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `naukri-fit-backup-${file.exportedAt.slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    msg(backup.msg, `Exported ${stores.jobs.length} jobs, ${stores.companies.length} companies `
      + `and your settings${file.settings.apiKey ? ', including your API key' : ''}.`, 'ok');
  } catch (e) {
    msg(backup.msg, `Export failed: ${errText(e)}`, 'err');
  } finally {
    setBackupBusy(false);
  }
});

backup.importBtn.addEventListener('click', () => backup.file.click());

backup.file.addEventListener('change', async () => {
  const file = backup.file.files?.[0];
  if (!file) return;
  closeImport();
  backup.msg.hidden = true;
  try {
    const parsed = parseBackup(await file.text());
    pending = parsed;
    const when = parsed.exportedAt ? new Date(parsed.exportedAt) : null;
    backup.title.textContent = when && !Number.isNaN(when.getTime())
      ? `Backup from ${when.toLocaleString()}` : file.name;
    backup.summary.textContent = describe(parsed);
    backup.box.hidden = false;
  } catch (e) {
    msg(backup.msg, errText(e), 'err');
  } finally {
    // So choosing the same file again still fires a change event.
    backup.file.value = '';
  }
});

backup.cancelBtn.addEventListener('click', closeImport);

async function runImport(mode: ImportMode): Promise<void> {
  if (!pending) return;
  if (mode === 'replace'
    && !confirm('Replace your data with this backup? What is here now is deleted and cannot be recovered.')) return;
  setBackupBusy(true);
  msg(backup.msg, 'Importing…', 'busy');
  try {
    await importBackup(pending, mode);
    closeImport();
    render(await getSettings());
    msg(backup.msg, mode === 'merge' ? 'Backup merged.' : 'Data replaced from the backup.', 'ok');
  } catch (e) {
    msg(backup.msg, `Import failed: ${errText(e)}`, 'err');
  } finally {
    setBackupBusy(false);
  }
}

backup.mergeBtn.addEventListener('click', () => void runImport('merge'));
backup.replaceBtn.addEventListener('click', () => void runImport('replace'));

void (async () => { render(await getSettings()); })();
