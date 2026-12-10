# Naukri × Jev — Job Fit Scorer (Chrome Extension)

Paint a **red / orange / green** border on every Naukri job card as you scroll, based on
how well the job matches your resume and tech stack.

- **Verdict engine:** [Jev](https://openrouter.ai/docs/guides/community/jev) (`typesafe/jev-1.14`), TypeSafe AI's
  decision model, via OpenRouter's Decisions API. It returns *typed probabilities*, not prose —
  exactly what a border colour needs.
- **Heavy reasoning:** OpenRouter chat models (Claude / GPT class) for resume parsing and
  on-demand deep analysis.
- **Architecture:** extension-only. No backend, no server to run.

---

## 1. Reconnaissance findings (verified live on naukri.com, 2026-12-10)

These are measured, not assumed. They dictate the whole design.

### 1.1 Listing page — the card DOM is clean and stable

On `naukri.com/<query>-jobs` there are **40 cards per page**, each:

```
div.srp-jobtuple-wrapper[data-job-id="291026010663"]
└─ div.cust-job-tuple
   ├─ .row1  h2 > a.title           → job title + href (canonical detail URL, has jobId suffix)
   │          img.logoImage          → company logo
   ├─ .row2  a.comp-name             → company name
   │          a.rating > .main-2     → AmbitionBox rating (e.g. "3.6")
   │          a.review               → review count
   ├─ .row3  .exp-wrap .expwdth      → "7-12 Yrs"       (title attr has full text)
   │          .loc-wrap .locWdth     → "Hybrid - Hyderabad, Pune, Bengaluru"
   │          .sal-wrap              → salary, when disclosed
   ├─ .row4  span.job-desc           → ~150-char JD teaser (truncated with "…")
   ├─ .row5  ul.tags-gt > li.tag-li  → up to 8 skill tags  ★ highest-signal field
   └─ .row6  .job-post-day           → "1 day ago"
```

`data-job-id` is the **stable cache key**. Use it for dedupe, caching and verdict anchoring.

### 1.2 Naukri's internal API is bot-protected — do not replay it

| Call | Result |
| --- | --- |
| Page's own `GET /jobapi/v3/search?...&seoKey=…` | `200` ✅ (page JS supplies the token) |
| Same URL replayed from my own `fetch()` | `406 {"message":"recaptcha required"}` ❌ |
| `GET /jobapi/v4/job/{jobId}` with `appid`/`systemid` headers | `406 {"message":"recaptcha required"}` ❌ |
| Same, without those headers | `400 "Please provide the valid App Id and SystemId in Header."` |

**Decision: the extension never calls `jobapi` itself.** Defeating a CAPTCHA is both off-limits
and fragile — it would break on Naukri's next deploy. We read what the user's own browser has
already rendered. That is the one approach that is both legitimate and durable.

### 1.3 The job detail page is a client-rendered SPA

`fetch()`-ing a detail URL returns a **39 KB empty shell** — no JSON-LD, no
`window.__INITIAL_STATE__`. The JD arrives via the captcha-gated API after hydration.

But in a **real, rendered tab** the full content is present:

```
jdLen: 7867 chars                                  ← full job description
[class*="dang-inner-html"]   → JD body (styles_JDC__dang-inner-html__h0K4t)
[class*="jd-header-title"]   → title
[class*="comp-name"]         → company
[class*="jhc__exp"]          → "7 - 12 years"
[class*="jhc__salary"]       → "Not Disclosed"
[class*="jhc__location"]     → "Hyderabad, Pune, Bengaluru"
[class*="other-details"]     → Role / Industry / Department / Employment Type / Role Category
[class*="key-skill"] a       → canonical skill chips
```

⚠️ Class names are **CSS-module hashed** (`styles_JDC__dang-inner-html__h0K4t`). The hash suffix
changes on Naukri rebuilds. **Always use `[class*="stable-middle-part"]` prefix matching**,
never the full class. Verified working above.

**Consequence:** full-JD analysis requires a *rendered* page, so it is a Tier-2, on-demand
feature — not something to do for all 40 cards on scroll.

---

## 2. Two-tier analysis model

| | **Tier 1 — Screen** | **Tier 2 — Deep dive** |
| --- | --- | --- |
| Trigger | Card scrolls into view | User clicks the badge |
| Input | Card DOM (~250 tokens) | Full rendered JD (~2.5k tokens) |
| Engine | **Jev** decisions | OpenRouter chat model |
| Latency | p50 ~0.2 s | 3–8 s |
| Output | Border colour + score | Written analysis, gaps, resume tailoring tips |
| Cost | ~$0.00005 / job | ~$0.01 / job |

Tier 1 is the product. Tier 2 is the "tell me more".

---

## 3. Why Jev fits Tier 1

Jev is **not** a chat model — it takes a `state` plus typed `questions` and returns
probability distributions with no prose. Per the docs: p50 **0.194 s**, p95 **0.633 s**,
**$0.042 / M input tokens, output free**.

All questions in one request are answered **in parallel and cannot see each other's answers** —
so ask them as independent judgements, and combine them in our own code.

### 3.1 Request shape

`POST https://openrouter.ai/api/alpha/decisions`
Headers: `Authorization: Bearer $OPENROUTER_KEY`, `Content-Type: application/json`

```jsonc
{
  "model": "typesafe/jev-1.14",
  "state": {
    "candidate": { /* profile JSON — see §5 */ },
    "job": {
      "title": "Python Developer",
      "company": "Deloitte US-India Offices",
      "experience_required": "7-12 Yrs",
      "locations": ["Hyderabad", "Pune", "Bengaluru"],
      "work_mode": "Hybrid",
      "salary": "Not Disclosed",
      "skill_tags": ["Python", "Django", "Django Rest API", "REST", "Framework"],
      "teaser": "Artificial Intelligence & Engineering…",
      "posted": "1 day ago",
      "company_rating": 3.6
    }
  },
  "questions": {
    "fit": {
      "type": "score",
      "instructions": "How well does this candidate match this job? Weigh the overlap between the candidate's actual hands-on tech stack and the job's required skills most heavily.",
      "criteria": [
        "Poor match. Core required skills are absent from the candidate's stack, or the domain is unrelated to their experience.",
        "Weak match. Some adjacent skills, but major required technologies are missing and would need to be learned on the job.",
        "Good match. Most required skills are present; any gaps are minor or learnable quickly.",
        "Strong match. The candidate's stack and domain experience map directly onto this role's requirements."
      ]
    },
    "seniority": {
      "type": "choice",
      "instructions": "How does the candidate's years of experience compare to the experience range this job asks for?",
      "criteria": {
        "under":  "Candidate has clearly less experience than the job's minimum.",
        "match":  "Candidate's experience falls inside, or just at the edge of, the job's stated range.",
        "over":   "Candidate is clearly more senior than this role targets; likely a step down."
      }
    },
    "dealbreaker": {
      "type": "noul",
      "instructions": "Does this job violate at least one of the candidate's stated hard constraints (location, work mode, minimum salary, or excluded role types)?",
      "criteria": {
        "true":  "At least one hard constraint is clearly violated.",
        "false": "No hard constraint is violated, or there is not enough information to say one is."
      }
    }
  }
}
```

### 3.2 Response shape

```jsonc
{
  "answers": {
    "fit":         { "type":"score",  "score": 2.41,
                     "probabilities": {"0":0.03,"1":0.12,"2":0.42,"3":0.43},
                     "legend": {...}, "confidence": 0.78 },
    "seniority":   { "type":"choice", "choice":"match",
                     "probabilities": {"under":0.08,"match":0.79,"over":0.13},
                     "confidence": 0.79 },
    "dealbreaker": { "type":"noul",   "noul": 0.04, "confidence": 0.91 }
  },
  "usage": { "input_tokens": 1180, "output_tokens": 0, "cost": 0.0000496 }
}
```

- `score` is a probability-weighted position on the **0-indexed level scale** → here `0 … 3`.
- An answer may come back as `{"type":"refusal"}`. Treat it as "unknown", not as a bad score.

### 3.3 Colour mapping

```ts
function colour({fit, seniority, dealbreaker}) {
  if (fit.type === 'refusal') return 'grey';
  if (dealbreaker.noul > 0.6)             return 'red';    // hard constraint → always red
  if (fit.confidence != null &&
      fit.confidence < 0.45)              return 'grey';   // don't fake certainty
  const s = fit.score;                                     // 0 … 3
  if (s >= 2.20 && seniority.choice !== 'under') return 'green';
  if (s >= 1.20)                                 return 'orange';
  return 'red';
}
```

Expose all four thresholds in Settings — you will want to tune them after your first 200 cards.
**Grey is a real state**: a low-confidence guess painted green costs you more than an honest
"not sure".

---

## 4. Extension structure (Manifest V3)

```
naukri-jev/
├─ manifest.json
├─ src/
│  ├─ content/
│  │  ├─ listing.ts        # SRP: observe cards, extract, paint
│  │  ├─ detail.ts         # /job-listings-*: scrape full rendered JD
│  │  ├─ extract.ts        # all DOM selectors, in ONE file
│  │  └─ overlay.css       # borders, badges, panel
│  ├─ background/
│  │  ├─ worker.ts         # message router
│  │  ├─ queue.ts          # concurrency + throttle
│  │  ├─ jev.ts            # Decisions API client
│  │  ├─ chat.ts           # OpenRouter chat client (Tier 2 + resume parse)
│  │  └─ store.ts          # IndexedDB cache
│  ├─ options/             # settings UI (Markdown profile editor)
│  └─ popup/              # session stats, pause, legend
└─ tests/fixtures/*.html   # saved real Naukri HTML for selector regression tests
```

### manifest.json

```jsonc
{
  "manifest_version": 3,
  "name": "Naukri Job Fit (Jev)",
  "version": "0.1.0",
  "permissions": ["storage", "unlimitedStorage", "tabs", "scripting"],
  "host_permissions": [
    "https://www.naukri.com/*",
    "https://openrouter.ai/*"
  ],
  "background": { "service_worker": "background/worker.js", "type": "module" },
  "content_scripts": [
    { "matches": ["https://www.naukri.com/*-jobs*", "https://www.naukri.com/jobs-in-*"],
      "js": ["content/listing.js"], "css": ["content/overlay.css"], "run_at": "document_idle" },
    { "matches": ["https://www.naukri.com/job-listings-*"],
      "js": ["content/detail.js"], "run_at": "document_idle" }
  ],
  "options_page": "options/index.html",
  "action": { "default_popup": "popup/index.html" }
}
```

> The API key lives **only** in the service worker. Content scripts share an origin with
> naukri.com page scripts — never let a key touch them. All LLM calls go through
> `chrome.runtime.sendMessage`.

---

## 5. Settings: Markdown in, JSON out

You write Markdown. The extension converts it **once** with an OpenRouter chat model and caches
the JSON. No re-parsing per job.

`options/` provides a textarea plus a "Parse profile" button.

**Your input** (`profile.md`):

```markdown
# Kundalik Jadhav
Senior QA Automation Engineer · 7 years · Pune

## Tech I actually use daily
Playwright (TS), TypeScript, Next.js, Python, pytest, Postgres, Docker, GitHub Actions

## Tech I know but rusty
Selenium/Java, Jenkins, AWS basics

## Hard constraints
- Pune or fully remote only. No relocation.
- Minimum 28 LPA.
- No pure-manual-QA roles. No support/BPO.
- No night shifts.

## Looking for
SDET / QA Architect / Platform QA. Product companies preferred over services.
```

**Parsed to** (`profile.json`, the `state.candidate` payload):

```jsonc
{
  "years_experience": 7,
  "current_title": "Senior QA Automation Engineer",
  "base_location": "Pune",
  "skills_strong":  ["Playwright", "TypeScript", "Next.js", "Python", "pytest", "Postgres", "Docker", "GitHub Actions"],
  "skills_rusty":   ["Selenium", "Java", "Jenkins", "AWS"],
  "hard_constraints": {
    "locations_allowed": ["Pune", "Remote"],
    "relocation": false,
    "min_salary_lpa": 28,
    "excluded_role_types": ["manual QA", "support", "BPO"],
    "no_night_shift": true
  },
  "target_roles": ["SDET", "QA Architect", "Platform QA"],
  "company_preference": "product over services"
}
```

Keep `profile.json` **compact** — it is resent on every Jev call, and the docs warn that accuracy
degrades with irrelevant detail. Aim for under ~800 tokens. Show the live token count in Settings.

Store `profileVersion = sha256(profile.json)` and include it in every cache key, so editing your
profile invalidates every cached verdict automatically.

Settings also holds: OpenRouter API key, Jev model id, Tier-2 chat model, the four colour
thresholds, and an on/off switch.

---

## 6. Scroll pipeline

Naukri's SRP replaces card DOM on filter/page changes, so observation must be resilient.

```ts
// listing.ts
const seen = new Map<string, Verdict | 'pending'>();

const io = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const el = e.target as HTMLElement;
    const id = el.dataset.jobId!;
    if (seen.has(id)) { paint(el, seen.get(id)!); continue; }
    seen.set(id, 'pending');
    paint(el, 'pending');                        // grey pulsing border
    chrome.runtime.sendMessage({ type: 'SCORE', job: extractCard(el) })
      .then(v => { seen.set(id, v); paint(el, v); });
  }
}, { rootMargin: '400px 0px' });                 // score just before it's on screen

// cards are re-rendered on filter change → re-scan
new MutationObserver(() => attachAll())
  .observe(document.body, { childList: true, subtree: true });

function attachAll() {
  for (const el of document.querySelectorAll<HTMLElement>('.srp-jobtuple-wrapper[data-job-id]')) {
    if (el.dataset.njvBound) continue;
    el.dataset.njvBound = '1';
    io.observe(el);
  }
}
```

**Service-worker queue:** max **4 concurrent** Jev calls, FIFO, newest-visible first.
Drop requests for cards scrolled past while still queued — you scroll faster than you read.
Retry `429`/`502` with exponential backoff + jitter; `502` is not billed.

**Cache:** IndexedDB `verdicts` store, key `${jobId}:${profileVersion}`, 14-day TTL.
Revisiting a search costs nothing.

---

## 7. Visual design

```css
.njv-green  { box-shadow: inset 4px 0 0 #16a34a, 0 0 0 1px #16a34a33 !important; }
.njv-orange { box-shadow: inset 4px 0 0 #ea580c, 0 0 0 1px #ea580c33 !important; }
.njv-red    { box-shadow: inset 4px 0 0 #dc2626, 0 0 0 1px #dc262633 !important; opacity: .62; }
.njv-grey   { box-shadow: inset 4px 0 0 #9ca3af !important; }
```

A left **inset bar** rather than a full `border`, because adding a border shifts Naukri's grid
layout. Red cards additionally fade to ~62% opacity so your eye skips them.

Badge pinned top-right of each card: `● 2.4 · match` — click to open the Tier-2 panel.
Optional popup toggles: *hide red cards entirely*, *pause scoring*.

---

## 8. Tier 2 — deep dive, without touching the CAPTCHA

On badge click:

1. Worker opens the card's `href` in a **background tab** (`chrome.tabs.create({active:false})`).
2. Naukri's own JS hydrates the page and fetches the JD **with its own captcha token** — we add
   nothing and bypass nothing.
3. `detail.ts` reads the rendered DOM (§1.3 selectors), posts the full JD back, tab closes.
4. Worker sends JD + profile to an OpenRouter chat model and renders a panel:
   **verdict · matched skills · missing skills · seniority read · what to emphasise in your resume · suggested cover-line.**
5. Cache the result under the same `jobId:profileVersion` key.

Throttle to **one background tab at a time, ≥2 s apart**, and only ever on an explicit click.
This keeps request volume indistinguishable from you browsing normally — which is the point.

---

## 9. Cost

Profile ~800 tok + card ~250 tok ≈ **1,050 input tokens/job**, output free.

| Volume | Jev cost |
| --- | --- |
| 40 cards (one page) | $0.0018 |
| 1,000 jobs | **$0.044** |
| 10,000 jobs | $0.44 |

Tier 2 at ~$0.01/call dominates — so keep it click-only. Surface cumulative
`usage.cost` in the popup, and set a **spend limit on a dedicated OpenRouter key**.

---

## 10. Build order

| # | Milestone | Done when |
| --- | --- | --- |
| 1 | Scaffold + `extract.ts` against saved HTML fixtures | Card → JSON for all 40, unit-tested |
| 2 | Paint static fake verdicts on scroll | Borders track scroll with no jank |
| 3 | Settings: Markdown → JSON + key storage | Profile round-trips, token count shown |
| 4 | Jev client + colour mapping | Real verdicts on a live SRP |
| 5 | Queue, IndexedDB cache, backoff | Second visit to a search is instant |
| 6 | Tier-2 panel | Full-JD analysis from a click |
| 7 | Tuning pass | Thresholds calibrated on ~200 hand-labelled cards |

**Step 7 is not optional.** Hand-label 200 cards green/orange/red yourself, then fit the
thresholds to your labels. Until then the colours are the model's opinion, not yours.

---

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| **CSS-module hashes change on Naukri deploys** | `[class*="…"]` prefix matching only; HTML fixtures in `tests/`; a visible "selectors broken" badge rather than silent grey |
| **`jobapi` is captcha-gated** | Never called. DOM-only. Already designed around it |
| **API key in `chrome.storage.local`** | Service-worker-only; never in a content script. It is readable by anyone with access to your Chrome profile or devtools — use a **dedicated OpenRouter key with a hard spend limit**, not your main one |
| Jev `refusal` / low confidence | Explicit grey state; never coerce to a colour |
| Jev version drift (1.13 / 1.14, context-limit docs conflict) | Model id configurable in Settings; log `response.model` snapshot |
| Over-trusting the border | Tier-1 reads a 150-char teaser, not the JD. Label it "screen, not verdict" in the UI. Never auto-apply or auto-dismiss — the extension only ever **recommends** |
| Naukri ToS / rate | Read-only, no API replay, no captcha bypass, no automated applying, Tier-2 click-gated. Keep it that way |

---

## 12. Open questions

1. **Resume file?** Plan assumes you type Markdown. Want PDF upload + parse instead?
2. **Also cover Naukri's recommended-jobs and saved-jobs pages**, or SRP only to start?
3. **Pre-score ahead of scroll** (score all 40 on page load, ~$0.002) for instant colour, or
   stay lazy and save calls?
