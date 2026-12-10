import { extractDetail } from './extract.ts';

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

void run();
