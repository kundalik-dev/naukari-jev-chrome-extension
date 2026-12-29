import { readHistory } from './extract.ts';

// ---------------------------------------------------------------------------
// Naukri's own "Job application status" page. Whatever it lists as you look
// through it is noted. It only reads what is on screen: it does not scroll,
// page or request anything itself.
// ---------------------------------------------------------------------------

const sent = new Set<string>();
let timer: number | undefined;

function read(): void {
  timer = undefined;
  const fresh = readHistory(document, Date.now()).filter((r) => !sent.has(`${r.jobId}:${r.status}`));
  if (!fresh.length) return;
  for (const r of fresh) sent.add(`${r.jobId}:${r.status}`);
  void chrome.runtime.sendMessage({ type: 'APPLIED_SEEN', records: fresh }).catch(() => {});
}

const soon = (): void => { timer ??= setTimeout(read, 400) as unknown as number; };
new MutationObserver(soon).observe(document.body, { childList: true, subtree: true });
soon();
