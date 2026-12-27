import type { Settings, Stats } from '../shared/types.ts';
import { $, themeButton } from '../ui/dom.ts';

themeButton($<HTMLButtonElement>('themeBtn'));

async function refresh(): Promise<void> {
  const [s, stats] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }) as Promise<Settings>,
    chrome.runtime.sendMessage({ type: 'GET_STATS' }) as Promise<Stats>,
  ]);

  $<HTMLInputElement>('enabled').checked = s.enabled;
  $<HTMLInputElement>('hideRed').checked = s.hideRed;

  const warn = $<HTMLDivElement>('warn');
  const problem = !s.profileJson
    ? 'No parsed profile yet — open Settings.'
    : s.offlineMode
      ? 'Offline mode: scoring locally with keyword overlap, not Jev.'
      : !s.apiKey
        ? 'No API key yet — open Settings.'
        : null;
  warn.hidden = problem === null;
  if (problem) warn.textContent = problem;

  $('cGreen').textContent = String(stats.byColour.green);
  $('cOrange').textContent = String(stats.byColour.orange);
  $('cRed').textContent = String(stats.byColour.red);
  $('cGrey').textContent = String(stats.byColour.grey);

  $('sScored').textContent = String(stats.scored);
  $('sCache').textContent = String(stats.cacheHits);
  $('sErrors').textContent = String(stats.errors);
  $('sCost').textContent = `$${stats.totalCostUsd.toFixed(4)}`;
}

async function patch(patchObj: Partial<Settings>): Promise<void> {
  const current = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }) as Settings;
  await chrome.storage.local.set({ settings: { ...current, ...patchObj } });
}

$<HTMLInputElement>('enabled').addEventListener('change', (e) =>
  patch({ enabled: (e.target as HTMLInputElement).checked }));

$<HTMLInputElement>('hideRed').addEventListener('change', (e) =>
  patch({ hideRed: (e.target as HTMLInputElement).checked }));

$('optionsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());

$('manageBtn').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('manage/index.html') });
});

$('calibrateBtn').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('calibrate/index.html') });
});

$('resetBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'RESET_CACHE' });
  await refresh();
});

void refresh();
