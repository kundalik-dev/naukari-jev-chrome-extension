import type { AppliedRecord } from '../shared/applied.ts';
import { APPLY_SEL, extractDetail, jobIdFromUrl } from './extract.ts';

// ---------------------------------------------------------------------------
// Job detail page. Runs in the background tab the worker opened, waits for
// Naukri's own scripts to render the description, reads it, and reports back.
//
// We do not call Naukri's job API and we do not touch its reCAPTCHA: the page
// fetches its own description exactly as it would for a human reader, and we
// only read the finished DOM.
// ---------------------------------------------------------------------------

const POLL_MS = 250;
const GIVE_UP_MS = 20_000;

async function run(): Promise<void> {
  const started = Date.now();

  while (Date.now() - started < GIVE_UP_MS) {
    const detail = extractDetail(document, location.href);
    if (detail) {
      await chrome.runtime.sendMessage({ type: 'DETAIL_SCRAPED', detail }).catch(() => {});
      return;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  // Timing out silently is fine: the worker has its own timeout and will
  // surface the failure in the panel.
}

// --- applied tracking -----------------------------------------------------
//
// Watches only; it never presses anything. The click is heard in the capture
// phase because applying can navigate the page away at once.

function watchApplied(): void {
  const report = (r: Omit<AppliedRecord, 'jobId'>): void => {
    const jobId = jobIdFromUrl(location.href);
    if (!jobId) return;
    void chrome.runtime.sendMessage({ type: 'APPLIED_SEEN', records: [{ jobId, ...r }] }).catch(() => {});
  };

  document.addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!e.isTrusted || !el) return;
    if (el.closest(APPLY_SEL.onNaukri)) report({ status: 'clicked', via: 'naukri', at: Date.now() });
    else if (el.closest(APPLY_SEL.onCompanySite)) report({ status: 'clicked', via: 'company', at: Date.now() });
  }, true);

  // Present on load for a job applied to earlier, or appears after applying.
  const seen = (): boolean => {
    if (!document.querySelector(APPLY_SEL.applied)) return false;
    report({ status: 'applied', via: 'naukri', at: 0 });
    return true;
  };
  if (seen()) return;
  const mo = new MutationObserver(() => { if (seen()) mo.disconnect(); });
  mo.observe(document.body, { childList: true, subtree: true });
}

watchApplied();
void run();
