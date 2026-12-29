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
2. Under **AI model**, paste an **OpenRouter API key** and save. Use a *dedicated key with a spend limit* — see Security below.
3. Under **Profile**, write your profile in Markdown (there's an **Insert template** button) and click
   **Save and parse**. It converts to JSON once and caches it; it is not re-parsed per job.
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

The default thresholds are a starting guess. Until you fit them to your own judgement, the
colours are the model's taste rather than yours.

Calibration is built into the extension. Open the popup and hit **Calibrate**, or
choose **Calibrate** in the sidebar. Three steps on one page.

**1. Label.** Every card the extension sees while you scroll is remembered, so the set builds
itself as you browse — you do not have to capture anything. Triage them: **1** apply,
**2** maybe, **3** skip, arrows to move back and forth. Labels save as you go and the page
resumes where you left off. Label as *you* would triage, not as you think the model should.

Aim for 60 or more before the numbers mean much; 100+ is better. Below about 30 the page says
so rather than pretending.

**2. Fit.** Scores your labelled cards with Jev, then searches every combination of cut-offs
for the one that best reproduces your labels. It shows your current cut-offs beside the fitted
ones — agreement, mistake cost, serious misses — and a confusion matrix of where it still
disagrees. Roughly **$0.0000339 a card**, so 100 cards is about a third of a cent. Cards
already scored while browsing are reused free.

The fit does not optimise plain accuracy, because the mistakes do not cost the same. Calling a
good job red means you never see it, so that is weighted heaviest; calling a bad job green
costs you an application. Being one step off is cheap. Grey is charged as an honest
abstention, never as a full miss.

It also fits the **free local keyword scorer** on the same labels and tells you which won. If
keyword overlap tracks your judgement as well as Jev does, you should know that rather than
keep paying — switch on Offline mode instead.

If the fit cannot beat your current cut-offs it says so and recommends changing nothing.

**3. Apply.** One button writes the numbers into Settings and clears the verdict cache, so
cards are re-coloured with the new lines as you scroll. You can still adjust them by hand
afterwards.

Do it once. Re-run it when your profile changes, or when the colours start feeling wrong.

### Working on the calibration page itself

```bash
npm run preview:calibrate
```

Serves the real page at http://127.0.0.1:8788 (only this one, so the other sidebar links lead nowhere) with the `chrome.*` APIs stubbed and a corpus of
109 real captured cards behind them, so you can iterate on it without reloading the extension.
It uses the genuine fitter and the genuine card renderer — only the transport is faked.

## Saved jobs & companies

Every job it scores can be kept, so the browsing itself leaves you a record instead of a blur.
Open it from the popup (**Open dashboard**), then **Jobs** or **Companies** in the sidebar.

**Jobs.** One row per scored job: the score and the colour, the reasoning behind it, the card's
own facts, and the deep analysis if you ran one. Filter by colour, by minimum score, by company type, by starred,
or search across titles, skills, notes and contacts. Each row takes your own notes and a star,
and neither is ever overwritten by a re-score.

The dashboard updates by itself as cards are scored, and **Refresh** on Overview re-reads it on demand.
**Open ↗** on a row opens the job on Naukri; a job the employer has closed may no longer be there.

**Applied.** Each job shows whether you applied, and so does its badge on Naukri. It is worked out
from what Naukri shows you; the extension never presses Apply.

| What happened | What is recorded |
| --- | --- |
| Naukri shows **Applied** on the job page | Applied |
| The job is on your **Job application status** page | Applied, for the entries you look through |
| You pressed Apply, one job or in bulk | *Did you apply?* until Naukri confirms it or you answer |
| You went to the company's own site | *Applied on company site?* Only you know, so it asks |
| You press **Mark applied** | Applied |

**Companies.** One row per company, unique by name — `Infosys`, `Infosys Ltd` and
`INFOSYS PRIVATE LIMITED` are one row, not three. Each carries:

| Field | Where it comes from |
| --- | --- |
| Type | Guessed from the posting's wording: **product**, **service / consultancy**, **C2H**, or **unknown** |
| HR email | Mined from the posting's own text |
| Phone | Same, normalised so `+91-98765-43210` and `98765 43210` are one entry |
| Notes, job count | Yours, and counted from the saved jobs |

The type is a **guess, and it says why** ("known IT-services firm", "listed by X, not the
employer"). Change it on the row and your call is pinned — nothing overwrites it again.
`unknown` is deliberately not a synonym for product: guessing product is the expensive mistake of
the three.

### Settling the type

Three ways, cheapest first — and a company only ever moves up this list, never back down:

1. **Keyword rules**, free and instant, run on every capture. Some fire decisively (a named
   services firm, a staffing listing, explicit contract wording); the rest are loose keyword
   counts, and the page marks those as unsettled. **Re-type from jobs** re-runs this pass over
   everything saved, which costs nothing — do it before paying for anything.
2. **Analyse N** sends what the rules could not call to **Jev**, one company at a time. It gets
   that company's whole history — every posting, title, skill set and any full-description read
   already paid for — which is strictly more than any single card showed. Jev returns the type
   *and how sure it is*: below 40%, or if it picks `unknown` itself, the row is left alone rather
   than guessed at. The button shows the count and an estimate from what calls have actually cost
   you, and the result line says what it spent.
3. **You.** Editing a row pins it, and the analyse pass skips it from then on.

Only unsettled companies are ever sent, so clicking **Analyse** twice costs nothing the second
time — there is nothing left to ask about. Rows Jev decided are marked `Jev ·` with its
confidence.

**Why Jev and not a chat model.** This is a closed four-way classification over a small state,
which is what a decision model is built for: it returns a probability distribution and a
confidence instead of prose, so there is almost no output to pay for, no JSON to parse, and no
risk of a batched answer landing on the wrong company. The confidence is the real reason — it is
what lets an unreadable company stay `unknown` instead of being guessed at.

Capture is a setting, not a given:

- **Capture scored jobs and companies** — off means nothing new is written. What is already saved
  stays, and stays editable. Toggle it under **Saved data**, or on the Jobs page.
- **Also capture HR email and phone** — the part that collects personal contact details, so it can
  be declined on its own.

Contacts are only ever read out of what the posting itself publishes, and nothing is looked up
anywhere else. A card carries ~150 characters, so in practice most contacts appear only after a
deep dive, which reads the full description. Everything stays in this browser profile; the export
buttons are the only way any of it leaves.

## Finding your way around

Every page shares one sidebar: **Overview, Jobs, Companies, Calibrate**, then the settings:
**Profile, AI model, Scoring, Saved data, Backup**. Your name at the bottom comes from the first
`# heading` of your profile. The button at the top right switches light and dark; until you use
it, the pages follow your system. The shared layout and colours live in [`src/ui`](src/ui).

## Backup and restore

**Backup** in the sidebar exports everything to one JSON file: settings, profile, counters, saved jobs,
companies, calibration cards and labels, and cached scores. The file is not encrypted. The API key
is left out unless you tick **Include my OpenRouter API key**.

Importing checks the file first and shows what it holds, then offers:

- **Merge** — adds to what is here. The newest score wins, notes and stars from both sides are
  kept, and a company type set by hand beats a guessed one. Your settings stay, unless this
  browser has no profile yet.
- **Replace** — each section in the file overwrites the one here. An API key already saved is kept
  if the file has none.

The database changes all at once or not at all, so a failed write leaves it as it was. The
smaller **Export JSON** file from the Saved jobs page (jobs and companies only) can be imported too.

## Commands

```bash
npm run check
```

| Command | What it does |
| --- | --- |
| `npm run build` | Build to `dist/` |
| `npm run dev` | Build and watch |
| `npm test` | Unit tests, run straight off the TypeScript source |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | Typecheck then test |
| `npm run verify:build` | Build the selector health check (see below) |
| `npm run preview:calibrate` | The calibration page outside Chrome, against the real corpus |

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

- The saved jobs and companies live in this browser profile's IndexedDB and are sent nowhere.
  Capture is off-switchable, and contact capture separately so, under **Saved data**.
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
│  └─ store.ts        IndexedDB: cache, settings, stats, cards, labels, saved jobs
├─ shared/
│  ├─ types.ts
│  ├─ calibrate.ts    the fitter. Shared by the page, the CLI and the tests
│  ├─ heuristic.ts    free local scorer, used by offline mode and as a baseline
│  ├─ db.ts          ★ company identity, contact mining, company typing. Pure
│  └─ verdict.ts    ★ score -> colour. Pure, and heavily tested
├─ calibrate/         label, fit, apply — the in-extension calibration page
├─ manage/            saved jobs & companies: view, edit, delete
├─ options/           settings UI
├─ popup/             stats, pause, legend
└─ dev/
   ├─ verify-selectors.ts
   └─ preview-calibrate.ts
```
