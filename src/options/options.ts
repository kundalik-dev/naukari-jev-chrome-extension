import type { Profile, Settings } from '../shared/types.ts';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el as T;
};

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
  saveMsg: $<HTMLSpanElement>('saveMsg'),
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
  el.className = `msg ${kind}${el.classList.contains('inline') ? ' inline' : ''}`;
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
  updateTokenCount();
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

// The manage page frames this one with ?embed=1; in that case it supplies the
// heading and the link back to saved jobs itself.
if (new URLSearchParams(location.search).get('embed') === '1') {
  document.body.classList.add('embed');
}

els.profileMd.addEventListener('input', updateTokenCount);
els.captureEnabled.addEventListener('change', syncCaptureUi);

$<HTMLButtonElement>('manageBtn').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('manage/index.html') });
});

els.templateBtn.addEventListener('click', () => {
  if (els.profileMd.value.trim() && !confirm('Replace what is in the profile box?')) return;
  els.profileMd.value = TEMPLATE;
  updateTokenCount();
});

els.parseBtn.addEventListener('click', async () => {
  // Save first: parsing needs the key, and the worker reads it from storage.
  await saveForm();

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
  msg(els.saveMsg, 'Saved', 'ok');
  setTimeout(() => { els.saveMsg.hidden = true; }, 2200);
});

$<HTMLButtonElement>('calibrateBtn').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('calibrate/index.html') });
});

els.clearBtn.addEventListener('click', async () => {
  if (!confirm('Clear every cached verdict and reset the counters?')) return;
  await chrome.runtime.sendMessage({ type: 'RESET_CACHE' });
  msg(els.saveMsg, 'Cache cleared', 'ok');
  setTimeout(() => { els.saveMsg.hidden = true; }, 2200);
});

void (async () => { render(await getSettings()); })();
