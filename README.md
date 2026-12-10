# Naukri Job Fit (Jev)

A Chrome extension that paints a **red / orange / green** bar on each Naukri job card as you
scroll, scored against your own resume and tech stack.

Scoring uses [**Jev**](https://openrouter.ai/docs/guides/community/jev) (`typesafe/jev-1.14`),
TypeSafe AI's decision model, via OpenRouter's Decisions API. Jev returns typed probability
distributions rather than prose — which is exactly what a border colour needs, at roughly
**$0.04 per 1,000 jobs scored**.

See [PLAN.md](PLAN.md) for the architecture and the reconnaissance it is based on.

---

## Install

```bash
npm install
```

```bash
npm run build
```

Then in Chrome: **chrome://extensions** → enable *Developer mode* → **Load unpacked** → pick the
`dist/` folder.

For development with rebuild-on-save:

```bash
npm run dev
```

## Set up

1. Click the extension icon → **Settings** (it also opens on first install).
2. Paste an **OpenRouter API key**. Use a *dedicated key with a spend limit* — see Security below.
3. Write your profile in Markdown (there's an **Insert template** button) and click
   **Parse profile**. It converts to JSON once and caches it; it is not re-parsed per job.
4. Open any Naukri search, e.g. `naukri.com/sdet-jobs`, and scroll.

## Reading the colours

| | Meaning |
| --- | --- |
| 🟢 **Green** | Strong skill overlap, experience in range, no constraint violated |
| 🟠 **Orange** | Partial match, or strong skills but you're under the experience bar |
| 🔴 **Red** | Poor skill overlap, **or** a hard constraint is violated |
| ⚪ **Grey** | The model wasn't confident enough to call it — read it yourself |

**Grey is a real answer, not a failure.** A confident-looking green the model was unsure about
costs you a wasted application; an honest grey costs nothing.

A violated hard constraint forces red regardless of fit: a perfect job in a city you won't move
to is still not a job.

Click any badge for a **full-description analysis**: matched and missing skills, a seniority
read, what to lead with in your resume, and a usable opening line.

## Two tiers

| | Tier 1 — screen | Tier 2 — deep dive |
| --- | --- | --- |
| Trigger | Card scrolls into view | You click the badge |
| Input | Card DOM (~250 tokens) | Full rendered JD (~2.5k tokens) |
| Engine | Jev decisions | Your chosen chat model |
| Cost | ~$0.00005 | ~$0.01 |

Tier 1 reads only the ~150-character excerpt Naukri puts on the card. That is why it is a
**screening aid, not a verdict** — and why Tier 2 exists.

## Calibrate before you trust it

The default thresholds are a starting guess, not a calibration. Hand-label ~200 cards
green/orange/red yourself, then move the sliders in Settings until the extension agrees with
you. Until you've done that, the colours are the model's taste rather than yours.

## Commands

```bash
npm run check
```

| Command | What it does |
| --- | --- |
| `npm run build` | Build to `dist/` |
| `npm run dev` | Build and watch |
| `npm test` | 47 unit tests, run straight off the TypeScript source |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | Typecheck then test |
| `npm run verify:build` | Build the selector health check (see below) |

## When colours stop appearing

Naukri changing its markup is by far the most likely cause. Check it directly:

```bash
npm run verify:build
```

Paste `dist-dev/verify-selectors.js` into the devtools console on any Naukri search page. It
reports how many cards parsed and which fields came back empty, and prints a table of the first
ten. Verified against a live page at build time: 20/20 cards parsed.

All Naukri selectors live in one file, [`src/content/extract.ts`](src/content/extract.ts), so
that is the only place a fix should be needed. Detail-page classes are CSS-module names with a
build hash (`styles_JDC__dang-inner-html__h0K4t`) — match the stable middle segment with
`[class*="…"]`, never the full class.

## Security

- The API key is read **only** in the service worker. Content scripts share an execution origin
  with naukri.com's own page scripts, so they never hold it.
- It is stored in `chrome.storage.local`: readable by anyone with access to this Chrome profile
  or its devtools. **Use a dedicated OpenRouter key with a hard spend limit.**
- Running cost is shown in the popup.

## What this does not do

- It does **not** call Naukri's `jobapi` endpoints. Those are reCAPTCHA-gated; replaying them is
  both off-limits and would break on Naukri's next deploy. Everything is read from the DOM your
  browser has already rendered in your own session.
- It does **not** bypass or solve any CAPTCHA. For Tier 2 it opens the job page in a background
  tab and lets Naukri's own scripts fetch and render the description exactly as they would for a
  human reader, then reads the finished DOM — one tab at a time, at least 2 s apart, and only
  when you click.
- It does **not** apply to jobs, save them, dismiss them, or change anything in your Naukri
  account. It only ever recommends.

## Layout

```
src/
├─ content/
│  ├─ extract.ts    ★ every Naukri selector lives here
│  ├─ listing.ts      search page: observe, score, paint
│  ├─ detail.ts       detail page: read the rendered JD
│  └─ overlay.css
├─ background/
│  ├─ worker.ts       message router; the only reader of the API key
│  ├─ jev.ts          Decisions API client + question construction
│  ├─ chat.ts         profile parsing + deep analysis
│  ├─ queue.ts        LIFO queue, concurrency cap, backoff
│  └─ store.ts        IndexedDB cache, settings, stats
├─ shared/
│  ├─ types.ts
│  └─ verdict.ts    ★ score -> colour. Pure, and heavily tested
├─ options/           settings UI
├─ popup/             stats, pause, legend
└─ dev/
   └─ verify-selectors.ts
```
