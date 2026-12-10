// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/shared/verdict.ts
var FIT_LEVELS = 4;
var FIT_MAX = FIT_LEVELS - 1;
function asScore(a) {
  return a && a.type === "score" ? a : null;
}
function asChoice(a) {
  return a && a.type === "choice" ? a : null;
}
function asNoul(a) {
  return a && a.type === "noul" ? a : null;
}
function decideColour(answers, t) {
  const fit = asScore(answers["fit"]);
  const seniority = asChoice(answers["seniority"]);
  const deal = asNoul(answers["dealbreaker"]);
  if (deal && deal.noul > t.dealbreaker) {
    return { colour: "red", reason: `Hard constraint violated (${Math.round(deal.noul * 100)}% likely)` };
  }
  if (!fit) {
    return { colour: "grey", reason: "Model gave no fit score" };
  }
  if (fit.confidence != null && fit.confidence < t.minConfidence) {
    return { colour: "grey", reason: `Low confidence (${Math.round(fit.confidence * 100)}%) - read it yourself` };
  }
  const s = fit.score;
  const pct = `fit ${s.toFixed(2)}/${FIT_MAX}`;
  if (s >= t.green) {
    if (seniority?.choice === "under") {
      return { colour: "orange", reason: `Strong skills (${pct}) but you are under the experience bar` };
    }
    return { colour: "green", reason: `Strong match (${pct})` };
  }
  if (s >= t.orange) {
    const tail = seniority?.choice === "over" ? ", and likely a step down" : "";
    return { colour: "orange", reason: `Partial match (${pct})${tail}` };
  }
  return { colour: "red", reason: `Poor match (${pct})` };
}
function toVerdict(jobId, res, t, profileVersion) {
  const { colour, reason } = decideColour(res.answers, t);
  const fit = asScore(res.answers["fit"]);
  const seniority = asChoice(res.answers["seniority"]);
  const deal = asNoul(res.answers["dealbreaker"]);
  return {
    jobId,
    colour,
    fitScore: fit ? fit.score : null,
    confidence: fit?.confidence ?? null,
    seniority: seniority?.choice ?? null,
    dealbreakerProb: deal ? deal.noul : null,
    reason,
    scoredAt: Date.now(),
    profileVersion,
    model: res.model,
    costUsd: res.usage?.cost
  };
}
function errorVerdict(jobId, profileVersion, reason) {
  return {
    jobId,
    colour: "grey",
    fitScore: null,
    confidence: null,
    seniority: null,
    dealbreakerProb: null,
    reason,
    scoredAt: Date.now(),
    profileVersion
  };
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/background/jev.ts
var DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions";
function jobState(job) {
  return {
    title: job.title,
    company: job.company,
    posted_by_staffing_firm: job.postedBy ?? void 0,
    experience_required: job.experienceText ?? "not stated",
    locations: job.locations,
    work_mode: job.workMode ?? "not stated",
    salary: job.salaryText ?? "not disclosed",
    skill_tags: job.skillTags,
    description_excerpt: job.teaser ?? void 0,
    company_rating: job.companyRating ?? void 0,
    posted: job.postedAgo ?? void 0
  };
}
function buildRequest(job, profile, model) {
  const c = profile.hardConstraints;
  return {
    model,
    state: {
      candidate: profile,
      job: jobState(job),
      note: "The job description is only a short excerpt from the listing card, not the full posting. Judge on the skill tags and title above all."
    },
    questions: {
      fit: {
        type: "score",
        instructions: "How well does this candidate match this job? Weigh the overlap between the candidate's hands-on skills and the job's required skills most heavily. Skills the candidate listed as rusty count for less than their strong skills.",
        criteria: [
          "Poor match. The core required skills are absent from the candidate's stack, or the role is in an unrelated domain or discipline.",
          "Weak match. Some adjacent or transferable skills, but major required technologies are missing and would have to be learned on the job.",
          "Good match. Most required skills are present; the remaining gaps are minor or quickly learnable.",
          "Strong match. The candidate's skills and domain experience map directly onto what this role requires."
        ]
      },
      seniority: {
        type: "choice",
        instructions: "Compare the candidate's years of experience with the experience range this job asks for.",
        criteria: {
          under: "The candidate has clearly less experience than the job's stated minimum.",
          match: "The candidate's experience falls within, or just at the edge of, the stated range.",
          over: "The candidate is clearly more senior than this role targets; it would be a step down."
        }
      },
      dealbreaker: {
        type: "noul",
        instructions: `Does this job violate at least one of the candidate's hard constraints? The constraints are: work only in ${c.locationsAllowed.join(" or ") || "any location"}; relocation ${c.relocation ? "acceptable" : "NOT acceptable"}; ` + (c.minSalaryLpa ? `minimum salary ${c.minSalaryLpa} LPA; ` : "") + (c.excludedRoleTypes.length ? `will not take these role types: ${c.excludedRoleTypes.join(", ")}; ` : "") + (c.noNightShift ? "no night shifts." : ""),
        criteria: {
          true: "At least one hard constraint is clearly violated by this job.",
          false: "No hard constraint is clearly violated, OR the listing does not say enough to establish a violation. Undisclosed salary is NOT a violation."
        }
      }
    }
  };
}
var JevError = class extends Error {
  status;
  retryable;
  constructor(message, status, retryable) {
    super(message);
    this.name = "JevError";
    this.status = status;
    this.retryable = retryable;
  }
};
var RETRYABLE = /* @__PURE__ */ new Set([429, 500, 502, 503, 524, 529]);
async function callJev(req, apiKey, signal) {
  const res = await fetch(DECISIONS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://github.com/local/naukri-jev-fit",
      "X-Title": "Naukri Job Fit"
    },
    body: JSON.stringify(req),
    signal
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body2 = await res.json();
      msg = body2.error?.message ?? body2.message ?? msg;
    } catch {
    }
    throw new JevError(msg, res.status, RETRYABLE.has(res.status));
  }
  const body = await res.json();
  if (!body || typeof body !== "object" || !body.answers) {
    throw new JevError("Malformed Decisions response: no answers", 200, false);
  }
  return body;
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/background/chat.ts
var CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
async function chat(apiKey, model, system, user, signal) {
  const res = await fetch(CHAT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://github.com/local/naukri-jev-fit",
      "X-Title": "Naukri Job Fit"
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ],
      response_format: { type: "json_object" },
      temperature: 0,
      usage: { include: true }
    }),
    signal
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  const text = body.choices?.[0]?.message?.content;
  if (!text) throw new Error("Empty response from chat model");
  return { text, cost: body.usage?.cost ?? 0 };
}
function parseJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first > -1 && last > first) return JSON.parse(cleaned.slice(first, last + 1));
    throw new Error("Model did not return valid JSON");
  }
}
var PROFILE_SYSTEM = `You convert a job-seeker's Markdown profile into strict JSON.

Return ONLY a JSON object with exactly these keys:
{
  "yearsExperience": number|null,
  "currentTitle": string|null,
  "baseLocation": string|null,
  "skillsStrong": string[],
  "skillsRusty": string[],
  "hardConstraints": {
    "locationsAllowed": string[],
    "relocation": boolean,
    "minSalaryLpa": number|null,
    "excludedRoleTypes": string[],
    "noNightShift": boolean
  },
  "targetRoles": string[],
  "companyPreference": string|null
}

Rules:
- Extract only what the Markdown states. Never invent a skill, a salary floor or a location.
- skillsStrong: technologies used hands-on and currently. skillsRusty: known but dated or secondary.
- A skill belongs in exactly one of the two lists, never both.
- Normalise technology names to their common form ("TS" -> "TypeScript", "k8s" -> "Kubernetes").
- locationsAllowed: include "Remote" as a literal entry if remote work is acceptable.
- relocation: true only if the profile says relocation is acceptable. Default false.
- minSalaryLpa: a number in lakhs per annum, or null if unstated.
- excludedRoleTypes: short lowercase phrases, e.g. ["manual QA","support","BPO"].
- Keep every array tight. This JSON is resent on every scoring call, so brevity matters.`;
async function parseProfile(markdown, apiKey, model, signal) {
  if (!markdown.trim()) throw new Error("Profile is empty");
  const { text, cost } = await chat(apiKey, model, PROFILE_SYSTEM, markdown, signal);
  const raw = parseJson(text);
  const arr = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim() !== "") : [];
  const hc = raw.hardConstraints ?? {};
  const profile = {
    yearsExperience: typeof raw.yearsExperience === "number" ? raw.yearsExperience : null,
    currentTitle: typeof raw.currentTitle === "string" ? raw.currentTitle : null,
    baseLocation: typeof raw.baseLocation === "string" ? raw.baseLocation : null,
    skillsStrong: arr(raw.skillsStrong),
    skillsRusty: arr(raw.skillsRusty),
    hardConstraints: {
      locationsAllowed: arr(hc.locationsAllowed),
      relocation: hc.relocation === true,
      minSalaryLpa: typeof hc.minSalaryLpa === "number" ? hc.minSalaryLpa : null,
      excludedRoleTypes: arr(hc.excludedRoleTypes),
      noNightShift: hc.noNightShift === true
    },
    targetRoles: arr(raw.targetRoles),
    companyPreference: typeof raw.companyPreference === "string" ? raw.companyPreference : null
  };
  if (!profile.skillsStrong.length) {
    throw new Error("No skills found in your profile - add a section listing the tech you use");
  }
  const strong = new Set(profile.skillsStrong.map((s) => s.toLowerCase()));
  profile.skillsRusty = profile.skillsRusty.filter((s) => !strong.has(s.toLowerCase()));
  return { profile, cost };
}
var ANALYSIS_SYSTEM = `You advise a job seeker on a single job, comparing their profile with the full job description.

Return ONLY a JSON object with exactly these keys:
{
  "verdictLine": string,      // one sentence: apply, apply with caveats, or skip, and why
  "matchedSkills": string[],  // required skills the candidate genuinely has
  "missingSkills": string[],  // required skills they lack or are rusty on
  "seniorityRead": string,    // one sentence on experience fit
  "emphasise": string[],      // 2-4 things to foreground in their resume for THIS job
  "coverLine": string         // one or two sentences they could open a cover note with
}

Rules:
- Judge against the job description, not the job title.
- Only list a skill under matchedSkills if the description actually asks for it.
- Be blunt. If this is a poor use of their time, the verdictLine should say so plainly.
- Never invent experience the candidate does not claim. The coverLine must be true for them.
- No markdown, no prose outside the JSON.`;
var MAX_JD_CHARS = 14e3;
async function analyseDeep(job, detail, profile, profileVersion, apiKey, model, signal) {
  const jd = detail.description.length > MAX_JD_CHARS ? `${detail.description.slice(0, MAX_JD_CHARS)}
\u2026[truncated]` : detail.description;
  const user = [
    "## Candidate",
    JSON.stringify(profile, null, 1),
    "",
    "## Job",
    `Title: ${detail.title ?? job.title}`,
    `Company: ${detail.company ?? job.company}`,
    job.postedBy ? `Listed by staffing firm: ${job.postedBy}` : "",
    `Experience asked: ${detail.experienceText ?? job.experienceText ?? "not stated"}`,
    `Salary: ${detail.salaryText ?? job.salaryText ?? "not disclosed"}`,
    `Location: ${detail.locationText ?? job.locations.join(", ")}`,
    job.workMode ? `Work mode: ${job.workMode}` : "",
    detail.keySkills.length ? `Key skills: ${detail.keySkills.join(", ")}` : "",
    Object.entries(detail.meta).map(([k, v]) => `${k}: ${v}`).join("\n"),
    "",
    "### Full description",
    jd
  ].filter(Boolean).join("\n");
  const { text, cost } = await chat(apiKey, model, ANALYSIS_SYSTEM, user, signal);
  const raw = parseJson(text);
  const arr = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  return {
    jobId: job.jobId,
    verdictLine: typeof raw.verdictLine === "string" ? raw.verdictLine : "No verdict returned.",
    matchedSkills: arr(raw.matchedSkills),
    missingSkills: arr(raw.missingSkills),
    seniorityRead: typeof raw.seniorityRead === "string" ? raw.seniorityRead : "",
    emphasise: arr(raw.emphasise),
    coverLine: typeof raw.coverLine === "string" ? raw.coverLine : "",
    analysedAt: Date.now(),
    profileVersion,
    costUsd: cost
  };
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/background/queue.ts
var Queue = class {
  limit;
  pending = [];
  active = /* @__PURE__ */ new Map();
  constructor(limit = 4) {
    this.limit = limit;
  }
  /** Enqueue, or join an identical in-flight task rather than paying twice. */
  push(key, run) {
    const existing = this.pending.find((t) => t.key === key);
    if (existing) return new Promise((res, rej) => {
      const original = existing.resolve, originalRej = existing.reject;
      existing.resolve = (v) => {
        original(v);
        res(v);
      };
      existing.reject = (e) => {
        originalRej(e);
        rej(e);
      };
    });
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      this.pending.push({ key, run, resolve, reject, controller });
      this.drain();
    });
  }
  /** Drop a queued task. In-flight tasks are aborted too. */
  cancel(key) {
    const i = this.pending.findIndex((t) => t.key === key);
    if (i > -1) {
      const [t] = this.pending.splice(i, 1);
      t?.reject(new DOMException("cancelled", "AbortError"));
    }
    const live = this.active.get(key);
    if (live) live.controller.abort();
  }
  cancelAll() {
    for (const t of this.pending.splice(0)) t.reject(new DOMException("cancelled", "AbortError"));
    for (const t of this.active.values()) t.controller.abort();
  }
  get size() {
    return this.pending.length + this.active.size;
  }
  drain() {
    while (this.active.size < this.limit && this.pending.length) {
      const task = this.pending.pop();
      if (!task) break;
      this.active.set(task.key, task);
      task.run(task.controller.signal).then(task.resolve, task.reject).finally(() => {
        this.active.delete(task.key);
        this.drain();
      });
    }
  }
};
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
    const id = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(id);
      reject(new DOMException("aborted", "AbortError"));
    }, { once: true });
  });
}
async function withRetry(fn, opts) {
  const attempts = opts.attempts ?? 3;
  const base = opts.baseMs ?? 600;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(opts.signal);
    } catch (e) {
      lastErr = e;
      if (e instanceof DOMException && e.name === "AbortError") throw e;
      if (!opts.retryable(e) || i === attempts - 1) throw e;
      const wait = base * 2 ** i + Math.random() * base;
      await delay(wait, opts.signal);
    }
  }
  throw lastErr;
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/shared/heuristic.ts
function tokens(s) {
  return s.toLowerCase().replace(/[^a-z0-9+#.\s-]/g, " ").split(/[\s\-/]+/).map((t) => t.replace(/^\.+|\.+$/g, "")).filter((t) => t.length > 1 && !STOP.has(t));
}
var STOP = /* @__PURE__ */ new Set([
  "and",
  "the",
  "for",
  "with",
  "development",
  "developer",
  "engineer",
  "engineering",
  "senior",
  "junior",
  "lead",
  "years",
  "experience",
  "skills",
  "framework",
  "frameworks",
  "tools",
  "basics",
  "testing",
  "software"
]);
var ALIAS = {
  js: "javascript",
  ts: "typescript",
  node: "nodejs",
  py: "python",
  postgres: "postgresql",
  k8s: "kubernetes",
  gha: "actions",
  rest: "api",
  restful: "api",
  pytest: "python",
  cicd: "ci"
};
function normalise(list) {
  const out = /* @__PURE__ */ new Set();
  for (const item of list) {
    for (const t of tokens(item)) out.add(ALIAS[t] ?? t);
  }
  return out;
}
function heuristicScore(job, profile) {
  const strong = normalise(profile.skillsStrong);
  const rusty = normalise(profile.skillsRusty);
  const required = job.skillTags.length ? job.skillTags : (
    // No tags on the card: fall back to the title, which is weak but better than nothing.
    [job.title]
  );
  let credit = 0;
  const matched = [];
  const missing = [];
  for (const tag of required) {
    const tagTokens = normalise([tag]);
    if (tagTokens.size === 0) continue;
    const hitsStrong = [...tagTokens].some((t) => strong.has(t));
    const hitsRusty = [...tagTokens].some((t) => rusty.has(t));
    if (hitsStrong) {
      credit += 1;
      matched.push(tag);
    } else if (hitsRusty) {
      credit += 0.5;
      matched.push(`${tag} (rusty)`);
    } else missing.push(tag);
  }
  const denom = matched.length + missing.length;
  const ratio = denom > 0 ? credit / denom : 0;
  let seniority = "match";
  const years = profile.yearsExperience;
  const req = job.experienceYears;
  if (years != null && req) {
    if (req.min != null && years < req.min) seniority = "under";
    else if (req.max != null && years > req.max + 3) seniority = "over";
  }
  const c = profile.hardConstraints;
  let dealbreakerProb = 0;
  if (c.locationsAllowed.length && job.locations.length) {
    const allowed = c.locationsAllowed.map((l) => l.toLowerCase());
    const remoteOk = allowed.includes("remote");
    const locOk = remoteOk && job.workMode === "Remote" || job.locations.some((l) => allowed.some((a) => l.toLowerCase().includes(a) || a.includes(l.toLowerCase())));
    if (!locOk && !c.relocation) dealbreakerProb = Math.max(dealbreakerProb, 0.9);
  }
  if (c.minSalaryLpa != null && job.salaryLpa?.max != null && job.salaryLpa.max < c.minSalaryLpa) {
    dealbreakerProb = Math.max(dealbreakerProb, 0.85);
  }
  if (c.excludedRoleTypes.length) {
    const haystack = `${job.title} ${job.skillTags.join(" ")} ${job.teaser ?? ""}`.toLowerCase();
    if (c.excludedRoleTypes.some((r) => haystack.includes(r.toLowerCase()))) {
      dealbreakerProb = Math.max(dealbreakerProb, 0.7);
    }
  }
  return {
    fitScore: Math.round(ratio * FIT_MAX * 100) / 100,
    dealbreakerProb,
    seniority,
    matched,
    missing
  };
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/shared/types.ts
var DEFAULT_THRESHOLDS = {
  green: 2.2,
  orange: 1.2,
  minConfidence: 0.45,
  dealbreaker: 0.6
};
var DEFAULT_SETTINGS = {
  apiKey: "",
  jevModel: "typesafe/jev-1.14",
  chatModel: "anthropic/claude-sonnet-5-5",
  profileMarkdown: "",
  profileJson: { "yearsExperience": 7, "currentTitle": "Senior QA Automation Engineer", "baseLocation": "Pune", "skillsStrong": ["Playwright", "TypeScript", "Next.js", "Python", "pytest", "PostgreSQL", "Docker", "GitHub Actions"], "skillsRusty": ["Selenium", "Java", "Jenkins", "AWS"], "hardConstraints": { "locationsAllowed": ["Pune", "Remote"], "relocation": false, "minSalaryLpa": 28, "excludedRoleTypes": ["manual qa", "support", "bpo"], "noNightShift": true }, "targetRoles": ["SDET", "QA Architect", "Platform QA"], "companyPreference": "product over services" },
  profileVersion: "smoke",
  thresholds: DEFAULT_THRESHOLDS,
  enabled: true,
  fadeRed: true,
  hideRed: false,
  offlineMode: true
};

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/background/store.ts
var DB_NAME = "naukri-jev";
var DB_VERSION = 2;
var VERDICTS = "verdicts";
var ANALYSES = "analyses";
var CARDS = "cards";
var ANSWERS = "answers";
var LABELS = "labels";
var TTL_MS = 14 * 24 * 60 * 60 * 1e3;
var dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VERDICTS)) {
        db.createObjectStore(VERDICTS, { keyPath: "key" }).createIndex("scoredAt", "scoredAt");
      }
      if (!db.objectStoreNames.contains(ANALYSES)) {
        db.createObjectStore(ANALYSES, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(CARDS)) {
        db.createObjectStore(CARDS, { keyPath: "jobId" }).createIndex("seenAt", "seenAt");
      }
      if (!db.objectStoreNames.contains(ANSWERS)) {
        db.createObjectStore(ANSWERS, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(LABELS)) {
        db.createObjectStore(LABELS, { keyPath: "jobId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
function tx(store, mode, fn) {
  return openDb().then(
    (db) => new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    })
  );
}
var cacheKey = (jobId, profileVersion) => `${jobId}:${profileVersion}`;
async function getCachedVerdict(jobId, profileVersion) {
  try {
    const row = await tx(
      VERDICTS,
      "readonly",
      (s) => s.get(cacheKey(jobId, profileVersion))
    );
    if (!row) return null;
    if (Date.now() - row.scoredAt > TTL_MS) return null;
    if (row.verdict.colour === "grey" && row.verdict.fitScore === null) return null;
    return row.verdict;
  } catch {
    return null;
  }
}
async function putVerdict(v) {
  try {
    await tx(VERDICTS, "readwrite", (s) => s.put({ key: cacheKey(v.jobId, v.profileVersion), verdict: v, scoredAt: v.scoredAt }));
  } catch {
  }
}
async function getCachedAnalysis(jobId, profileVersion) {
  try {
    const row = await tx(
      ANALYSES,
      "readonly",
      (s) => s.get(cacheKey(jobId, profileVersion))
    );
    return row?.analysis ?? null;
  } catch {
    return null;
  }
}
async function putAnalysis(a) {
  try {
    await tx(ANALYSES, "readwrite", (s) => s.put({ key: cacheKey(a.jobId, a.profileVersion), analysis: a }));
  } catch {
  }
}
async function clearCache() {
  for (const store of [VERDICTS, ANALYSES]) {
    await tx(store, "readwrite", (s) => s.clear()).catch(() => {
    });
  }
}
function all(store) {
  return tx(store, "readonly", (s) => s.getAll()).catch(() => []);
}
async function rememberCard(card) {
  try {
    await tx(CARDS, "readwrite", (s) => s.put({ ...card, seenAt: Date.now() }));
  } catch {
  }
}
var getCards = () => all(CARDS);
async function getLabels() {
  const rows = await all(LABELS);
  return Object.fromEntries(rows.map((r) => [r.jobId, r.label]));
}
async function setLabel(jobId, label) {
  if (label === null) {
    await tx(LABELS, "readwrite", (s) => s.delete(jobId)).catch(() => {
    });
    return;
  }
  await tx(LABELS, "readwrite", (s) => s.put({ jobId, label })).catch(() => {
  });
}
async function clearLabels() {
  await tx(LABELS, "readwrite", (s) => s.clear()).catch(() => {
  });
}
var answerKey = (jobId, model, profileVersion) => `${jobId}:${model}:${profileVersion}`;
async function getAnswers(model, profileVersion) {
  const rows = await all(ANSWERS);
  const out = {};
  for (const r of rows) {
    if (r.model === model && r.profileVersion === profileVersion) out[r.jobId] = r.answers;
  }
  return out;
}
async function putAnswers(jobId, model, profileVersion, answers) {
  await tx(
    ANSWERS,
    "readwrite",
    (s) => s.put({ key: answerKey(jobId, model, profileVersion), jobId, model, profileVersion, answers })
  ).catch(() => {
  });
}
async function clearCorpus() {
  for (const store of [CARDS, ANSWERS, LABELS]) {
    await tx(store, "readwrite", (s) => s.clear()).catch(() => {
    });
  }
}
async function getSettings() {
  const raw = await chrome.storage.local.get("settings");
  const stored = raw["settings"] ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    thresholds: { ...DEFAULT_SETTINGS.thresholds, ...stored.thresholds ?? {} }
  };
}
async function saveSettings(patch) {
  const next = { ...await getSettings(), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
async function hashProfile(profile) {
  const canonical = JSON.stringify(
    profile,
    (_k, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v
  );
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}
var ZERO = {
  scored: 0,
  cacheHits: 0,
  errors: 0,
  totalCostUsd: 0,
  byColour: { green: 0, orange: 0, red: 0, grey: 0 }
};
async function getStats() {
  const raw = await chrome.storage.local.get("stats");
  const s = raw["stats"] ?? {};
  return { ...ZERO, ...s, byColour: { ...ZERO.byColour, ...s.byColour ?? {} } };
}
async function bumpStats(patch) {
  const s = await getStats();
  s.scored += patch.scored ?? 0;
  s.cacheHits += patch.cacheHits ?? 0;
  s.errors += patch.errors ?? 0;
  s.totalCostUsd += patch.cost ?? 0;
  if (patch.colour) s.byColour[patch.colour] += 1;
  await chrome.storage.local.set({ stats: s });
}
async function resetStats() {
  await chrome.storage.local.set({ stats: ZERO });
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/shared/calibrate.ts
var MISTAKE_COST = {
  "green:green": 0,
  "orange:orange": 0,
  "red:red": 0,
  "green:orange": 1,
  "orange:green": 1,
  "orange:red": 1,
  "red:orange": 1,
  "red:green": 5,
  // predicted red, user would apply -> opportunity missed
  "green:red": 3
  // predicted green, user would skip -> time wasted
};
var GREY_COST = 1;
var emptyConfusion = () => ({
  green: { green: 0, orange: 0, red: 0 },
  orange: { green: 0, orange: 0, red: 0 },
  red: { green: 0, orange: 0, red: 0 },
  grey: { green: 0, orange: 0, red: 0 }
});
function evaluate(cards, t) {
  const confusion = emptyConfusion();
  let cost = 0, exact = 0, seriousMisses = 0;
  for (const c of cards) {
    const { colour } = decideColour(c.answers, t);
    const key = `${colour}:${c.label}`;
    const mistake = MISTAKE_COST[key] ?? 0;
    cost += colour === "grey" ? GREY_COST : mistake;
    if (colour === c.label) exact++;
    if (colour !== "grey" && mistake >= 3) seriousMisses++;
    confusion[colour][c.label]++;
  }
  return { cost, exact, seriousMisses, total: cards.length, confusion };
}
var CONFIDENCE_STEPS = [0, 0.3, 0.4, 0.5, 0.6];
var DEALBREAKER_STEPS = [0.5, 0.6, 0.7, 0.8];
function fitThresholds(cards, startFrom) {
  const baseline = evaluate(cards, startFrom);
  let best = null;
  for (let g = 0.6; g <= 3.0001; g += 0.05) {
    for (let o = 0.1; o <= g + 1e-4; o += 0.05) {
      for (const minConfidence of CONFIDENCE_STEPS) {
        for (const dealbreaker of DEALBREAKER_STEPS) {
          const thresholds = {
            green: Math.round(g * 100) / 100,
            orange: Math.round(o * 100) / 100,
            minConfidence,
            dealbreaker
          };
          const tuned = evaluate(cards, thresholds);
          if (!best || tuned.cost < best.tuned.cost || tuned.cost === best.tuned.cost && tuned.exact > best.tuned.exact) {
            best = { thresholds, tuned };
          }
        }
      }
    }
  }
  if (!best) return { thresholds: startFrom, tuned: baseline, baseline, costSaved: 0 };
  return { ...best, baseline, costSaved: baseline.cost - best.tuned.cost };
}

// ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/background/worker.ts
var queue = new Queue(4);
async function score(job) {
  const s = await getSettings();
  void rememberCard(job);
  if (!s.enabled) return errorVerdict(job.jobId, s.profileVersion, "Scoring is paused");
  if (!s.profileJson) return errorVerdict(job.jobId, s.profileVersion, "No profile yet - open Settings");
  if (s.offlineMode) {
    const h = heuristicScore(job, s.profileJson);
    const { colour, reason } = decideColour(
      {
        fit: { type: "score", score: h.fitScore, probabilities: {} },
        seniority: { type: "choice", choice: h.seniority, probabilities: {} },
        dealbreaker: { type: "noul", noul: h.dealbreakerProb }
      },
      s.thresholds
    );
    const v = {
      jobId: job.jobId,
      colour,
      fitScore: h.fitScore,
      confidence: null,
      seniority: h.seniority,
      dealbreakerProb: h.dealbreakerProb,
      reason: `OFFLINE estimate - ${reason}. Matched: ${h.matched.slice(0, 5).join(", ") || "none"}`,
      scoredAt: Date.now(),
      profileVersion: `offline:${s.profileVersion}`,
      costUsd: 0
    };
    void bumpStats({ scored: 1, colour });
    return v;
  }
  if (!s.apiKey) return errorVerdict(job.jobId, s.profileVersion, "No OpenRouter API key - open Settings");
  const cached = await getCachedVerdict(job.jobId, s.profileVersion);
  if (cached) {
    void bumpStats({ cacheHits: 1 });
    return cached;
  }
  const req = buildRequest(job, s.profileJson, s.jevModel);
  try {
    const res = await queue.push(
      job.jobId,
      (signal) => withRetry((sig) => callJev(req, s.apiKey, sig), {
        signal,
        attempts: 3,
        retryable: (e) => e instanceof JevError && e.retryable
      })
    );
    const verdict = toVerdict(job.jobId, res, s.thresholds, s.profileVersion);
    void putVerdict(verdict);
    void putAnswers(job.jobId, s.jevModel, s.profileVersion, res.answers);
    void bumpStats({ scored: 1, cost: res.usage?.cost ?? 0, colour: verdict.colour });
    return verdict;
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return errorVerdict(job.jobId, s.profileVersion, "Skipped - scrolled past");
    }
    const msg = e instanceof Error ? e.message : String(e);
    void bumpStats({ errors: 1 });
    return errorVerdict(job.jobId, s.profileVersion, msg);
  }
}
var HYDRATE_TIMEOUT_MS = 25e3;
var TAB_COOLDOWN_MS = 2e3;
var awaitingDetail = /* @__PURE__ */ new Map();
var lastTabAt = 0;
var tabChain = Promise.resolve();
function scrapeInTab(job) {
  const run = async () => {
    const since = Date.now() - lastTabAt;
    if (since < TAB_COOLDOWN_MS) await delay(TAB_COOLDOWN_MS - since);
    lastTabAt = Date.now();
    const tab = await chrome.tabs.create({ url: job.url, active: false });
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          awaitingDetail.delete(job.jobId);
          reject(new Error("Job page did not finish loading in time"));
        }, HYDRATE_TIMEOUT_MS);
        awaitingDetail.set(job.jobId, (d) => {
          clearTimeout(timer);
          awaitingDetail.delete(job.jobId);
          resolve(d);
        });
      });
    } finally {
      if (tab.id != null) await chrome.tabs.remove(tab.id).catch(() => {
      });
    }
  };
  const next = tabChain.then(run, run);
  tabChain = next.catch(() => {
  });
  return next;
}
async function deep(job) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error("No OpenRouter API key - open Settings");
  if (!s.profileJson) throw new Error("No profile yet - open Settings");
  const cached = await getCachedAnalysis(job.jobId, s.profileVersion);
  if (cached) return cached;
  const detail = await scrapeInTab(job);
  const analysis = await analyseDeep(
    job,
    detail,
    s.profileJson,
    s.profileVersion,
    s.apiKey,
    s.chatModel
  );
  void putAnalysis(analysis);
  void bumpStats({ cost: analysis.costUsd ?? 0 });
  return analysis;
}
async function handleParseProfile(markdown) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error("Add your OpenRouter API key first");
  const { profile, cost } = await parseProfile(markdown, s.apiKey, s.chatModel);
  const version = await hashProfile(profile);
  await saveSettings({ profileMarkdown: markdown, profileJson: profile, profileVersion: version });
  void bumpStats({ cost });
  return { profile, version };
}
async function getCorpus() {
  const s = await getSettings();
  const [cards, labels, answers] = await Promise.all([
    getCards(),
    getLabels(),
    getAnswers(s.jevModel, s.profileVersion)
  ]);
  cards.sort((a, b) => b.seenAt - a.seenAt);
  return {
    cards,
    labels,
    scoredIds: Object.keys(answers),
    thresholds: s.thresholds,
    model: s.jevModel,
    hasKey: Boolean(s.apiKey),
    hasProfile: Boolean(s.profileJson),
    offlineMode: s.offlineMode
  };
}
async function runFit(onProgress) {
  const s = await getSettings();
  if (!s.profileJson) throw new Error("No profile yet \u2014 parse one in Settings first.");
  if (!s.apiKey) throw new Error("Calibration needs an OpenRouter API key.");
  const [cards, labels, existing] = await Promise.all([
    getCards(),
    getLabels(),
    getAnswers(s.jevModel, s.profileVersion)
  ]);
  const labelled = cards.filter((c) => labels[c.jobId]);
  if (!labelled.length) throw new Error("Label some cards first.");
  const todo = labelled.filter((c) => !existing[c.jobId]);
  let done = 0, spent = 0, failed = 0;
  await Promise.all(
    todo.map(
      (c) => queue.push(`fit:${c.jobId}`, (signal) => withRetry((sig) => callJev(buildRequest(c, s.profileJson, s.jevModel), s.apiKey, sig), {
        signal,
        attempts: 4,
        baseMs: 800,
        retryable: (e) => e instanceof JevError && e.retryable
      })).then((res) => {
        existing[c.jobId] = res.answers;
        spent += res.usage?.cost ?? 0;
        void putAnswers(c.jobId, s.jevModel, s.profileVersion, res.answers);
      }).catch(() => {
        failed++;
      }).finally(() => onProgress?.(++done, todo.length))
    )
  );
  const set = labelled.filter((c) => existing[c.jobId]).map((c) => ({ jobId: c.jobId, label: labels[c.jobId], answers: existing[c.jobId] }));
  if (!set.length) throw new Error("No cards could be scored \u2014 check the API key and your credit.");
  void bumpStats({ cost: spent });
  return { fit: fitThresholds(set, s.thresholds), scored: set.length, newlyScored: todo.length - failed, failed, spent };
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  switch (msg.type) {
    case "SCORE":
      score(msg.job).then(reply, (e) => reply(errorVerdict(msg.job.jobId, "", String(e))));
      return true;
    case "SCORE_CANCEL":
      queue.cancel(msg.jobId);
      return false;
    case "DEEP":
      deep(msg.job).then(
        (a) => reply({ ok: true, analysis: a }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) })
      );
      return true;
    case "DETAIL_SCRAPED": {
      const waiter = awaitingDetail.get(msg.detail.jobId);
      if (waiter) waiter(msg.detail);
      return false;
    }
    case "PARSE_PROFILE":
      handleParseProfile(msg.markdown).then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) })
      );
      return true;
    case "GET_SETTINGS":
      getSettings().then(reply);
      return true;
    case "GET_STATS":
      getStats().then(reply);
      return true;
    case "RESET_CACHE":
      Promise.all([clearCache(), resetStats()]).then(() => reply({ ok: true }));
      return true;
    case "GET_CORPUS":
      getCorpus().then(reply);
      return true;
    case "SET_LABEL":
      setLabel(msg.jobId, msg.label).then(() => reply({ ok: true }));
      return true;
    case "RUN_FIT":
      runFit((done, total) => {
        void chrome.runtime.sendMessage({ type: "FIT_PROGRESS", done, total }).catch(() => {
        });
      }).then(
        (r) => reply({ ok: true, ...r }),
        (e) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) })
      );
      return true;
    case "APPLY_THRESHOLDS":
      saveSettings({ thresholds: msg.thresholds }).then(() => clearCache()).then(() => reply({ ok: true }));
      return true;
    case "CLEAR_LABELS":
      clearLabels().then(() => reply({ ok: true }));
      return true;
    case "CLEAR_CORPUS":
      clearCorpus().then(() => reply({ ok: true }));
      return true;
    default:
      return false;
  }
});
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") await chrome.runtime.openOptionsPage();
});
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vLi4vLi4vLi4vLi4vLi4vLi4vcHJpdmF0ZS92YXIvZm9sZGVycy85ai94NDE4N2wwNTA4ejV6ZjkxY2JyZ3BncXIwMDAwZ24vVC9uanYtc21va2Utc3JjL3NoYXJlZC92ZXJkaWN0LnRzIiwgIi4uLy4uLy4uLy4uLy4uLy4uLy4uL3ByaXZhdGUvdmFyL2ZvbGRlcnMvOWoveDQxODdsMDUwOHo1emY5MWNicmdwZ3FyMDAwMGduL1Qvbmp2LXNtb2tlLXNyYy9iYWNrZ3JvdW5kL2pldi50cyIsICIuLi8uLi8uLi8uLi8uLi8uLi8uLi9wcml2YXRlL3Zhci9mb2xkZXJzLzlqL3g0MTg3bDA1MDh6NXpmOTFjYnJncGdxcjAwMDBnbi9UL25qdi1zbW9rZS1zcmMvYmFja2dyb3VuZC9jaGF0LnRzIiwgIi4uLy4uLy4uLy4uLy4uLy4uLy4uL3ByaXZhdGUvdmFyL2ZvbGRlcnMvOWoveDQxODdsMDUwOHo1emY5MWNicmdwZ3FyMDAwMGduL1Qvbmp2LXNtb2tlLXNyYy9iYWNrZ3JvdW5kL3F1ZXVlLnRzIiwgIi4uLy4uLy4uLy4uLy4uLy4uLy4uL3ByaXZhdGUvdmFyL2ZvbGRlcnMvOWoveDQxODdsMDUwOHo1emY5MWNicmdwZ3FyMDAwMGduL1Qvbmp2LXNtb2tlLXNyYy9zaGFyZWQvaGV1cmlzdGljLnRzIiwgIi4uLy4uLy4uLy4uLy4uLy4uLy4uL3ByaXZhdGUvdmFyL2ZvbGRlcnMvOWoveDQxODdsMDUwOHo1emY5MWNicmdwZ3FyMDAwMGduL1Qvbmp2LXNtb2tlLXNyYy9zaGFyZWQvdHlwZXMudHMiLCAiLi4vLi4vLi4vLi4vLi4vLi4vLi4vcHJpdmF0ZS92YXIvZm9sZGVycy85ai94NDE4N2wwNTA4ejV6ZjkxY2JyZ3BncXIwMDAwZ24vVC9uanYtc21va2Utc3JjL2JhY2tncm91bmQvc3RvcmUudHMiLCAiLi4vLi4vLi4vLi4vLi4vLi4vLi4vcHJpdmF0ZS92YXIvZm9sZGVycy85ai94NDE4N2wwNTA4ejV6ZjkxY2JyZ3BncXIwMDAwZ24vVC9uanYtc21va2Utc3JjL3NoYXJlZC9jYWxpYnJhdGUudHMiLCAiLi4vLi4vLi4vLi4vLi4vLi4vLi4vcHJpdmF0ZS92YXIvZm9sZGVycy85ai94NDE4N2wwNTA4ejV6ZjkxY2JyZ3BncXIwMDAwZ24vVC9uanYtc21va2Utc3JjL2JhY2tncm91bmQvd29ya2VyLnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgdHlwZSB7IENvbG91ciwgSmV2QW5zd2VyLCBKZXZSZXNwb25zZSwgVGhyZXNob2xkcywgVmVyZGljdCB9IGZyb20gJy4vdHlwZXMudHMnO1xuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIFB1cmUgdmVyZGljdCBsb2dpYy4gTm8gbmV0d29yaywgbm8gY2hyb21lIEFQSXMgLSBzbyBpdCBpcyBkaXJlY3RseSB0ZXN0YWJsZSxcbi8vIHdoaWNoIG1hdHRlcnMgYmVjYXVzZSB0aGVzZSB0aHJlc2hvbGRzIGFyZSB0aGUgd2hvbGUgcHJvZHVjdC5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG4vKiogTnVtYmVyIG9mIGxldmVscyBpbiB0aGUgYGZpdGAgc2NvcmUgcXVlc3Rpb24uIEpldiBpbmRleGVzIHRoZW0gZnJvbSAwLiAqL1xuZXhwb3J0IGNvbnN0IEZJVF9MRVZFTFMgPSA0O1xuZXhwb3J0IGNvbnN0IEZJVF9NQVggPSBGSVRfTEVWRUxTIC0gMTsgLy8gM1xuXG5mdW5jdGlvbiBhc1Njb3JlKGE6IEpldkFuc3dlciB8IHVuZGVmaW5lZCkge1xuICByZXR1cm4gYSAmJiBhLnR5cGUgPT09ICdzY29yZScgPyBhIDogbnVsbDtcbn1cbmZ1bmN0aW9uIGFzQ2hvaWNlKGE6IEpldkFuc3dlciB8IHVuZGVmaW5lZCkge1xuICByZXR1cm4gYSAmJiBhLnR5cGUgPT09ICdjaG9pY2UnID8gYSA6IG51bGw7XG59XG5mdW5jdGlvbiBhc05vdWwoYTogSmV2QW5zd2VyIHwgdW5kZWZpbmVkKSB7XG4gIHJldHVybiBhICYmIGEudHlwZSA9PT0gJ25vdWwnID8gYSA6IG51bGw7XG59XG5cbi8qKlxuICogTWFwIEpldidzIHRocmVlIGFuc3dlcnMgb250byBhIGJvcmRlciBjb2xvdXIuXG4gKlxuICogT3JkZXIgbWF0dGVyczpcbiAqICAgMS4gQSB2aW9sYXRlZCBoYXJkIGNvbnN0cmFpbnQgaXMgcmVkIHJlZ2FyZGxlc3Mgb2YgaG93IGdvb2QgdGhlIGZpdCBpcyAtXG4gKiAgICAgIGEgcGVyZmVjdCBqb2IgaW4gYSBjaXR5IHlvdSB3aWxsIG5vdCBtb3ZlIHRvIGlzIHN0aWxsIG5vdCBhIGpvYi5cbiAqICAgMi4gTG93IGNvbmZpZGVuY2UgaXMgR1JFWSwgbmV2ZXIgYSBjb2xvdXIuIEEgY29uZmlkZW50LWxvb2tpbmcgZ3JlZW4gdGhhdFxuICogICAgICB0aGUgbW9kZWwgd2FzIHVuc3VyZSBhYm91dCBjb3N0cyBhIHdhc3RlZCBhcHBsaWNhdGlvbjsgYW4gaG9uZXN0IGdyZXlcbiAqICAgICAgY29zdHMgbm90aGluZy4gSmV2IGFsc28gcmV0dXJucyB7dHlwZToncmVmdXNhbCd9LCB0cmVhdGVkIHRoZSBzYW1lIHdheS5cbiAqICAgMy4gT3RoZXJ3aXNlIHRoZSBmaXQgc2NvcmUgZGVjaWRlcywgd2l0aCBhIGZsb29yOiBuZXZlciBncmVlbiB3aGlsZSB0aGVcbiAqICAgICAgY2FuZGlkYXRlIGlzIHVuZGVyLWV4cGVyaWVuY2VkIGZvciB0aGUgcm9sZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGRlY2lkZUNvbG91cihcbiAgYW5zd2VyczogUmVjb3JkPHN0cmluZywgSmV2QW5zd2VyPixcbiAgdDogVGhyZXNob2xkcyxcbik6IHsgY29sb3VyOiBDb2xvdXI7IHJlYXNvbjogc3RyaW5nIH0ge1xuICBjb25zdCBmaXQgPSBhc1Njb3JlKGFuc3dlcnNbJ2ZpdCddKTtcbiAgY29uc3Qgc2VuaW9yaXR5ID0gYXNDaG9pY2UoYW5zd2Vyc1snc2VuaW9yaXR5J10pO1xuICBjb25zdCBkZWFsID0gYXNOb3VsKGFuc3dlcnNbJ2RlYWxicmVha2VyJ10pO1xuXG4gIGlmIChkZWFsICYmIGRlYWwubm91bCA+IHQuZGVhbGJyZWFrZXIpIHtcbiAgICByZXR1cm4geyBjb2xvdXI6ICdyZWQnLCByZWFzb246IGBIYXJkIGNvbnN0cmFpbnQgdmlvbGF0ZWQgKCR7TWF0aC5yb3VuZChkZWFsLm5vdWwgKiAxMDApfSUgbGlrZWx5KWAgfTtcbiAgfVxuICBpZiAoIWZpdCkge1xuICAgIHJldHVybiB7IGNvbG91cjogJ2dyZXknLCByZWFzb246ICdNb2RlbCBnYXZlIG5vIGZpdCBzY29yZScgfTtcbiAgfVxuICBpZiAoZml0LmNvbmZpZGVuY2UgIT0gbnVsbCAmJiBmaXQuY29uZmlkZW5jZSA8IHQubWluQ29uZmlkZW5jZSkge1xuICAgIHJldHVybiB7IGNvbG91cjogJ2dyZXknLCByZWFzb246IGBMb3cgY29uZmlkZW5jZSAoJHtNYXRoLnJvdW5kKGZpdC5jb25maWRlbmNlICogMTAwKX0lKSAtIHJlYWQgaXQgeW91cnNlbGZgIH07XG4gIH1cblxuICBjb25zdCBzID0gZml0LnNjb3JlO1xuICBjb25zdCBwY3QgPSBgZml0ICR7cy50b0ZpeGVkKDIpfS8ke0ZJVF9NQVh9YDtcblxuICBpZiAocyA+PSB0LmdyZWVuKSB7XG4gICAgaWYgKHNlbmlvcml0eT8uY2hvaWNlID09PSAndW5kZXInKSB7XG4gICAgICByZXR1cm4geyBjb2xvdXI6ICdvcmFuZ2UnLCByZWFzb246IGBTdHJvbmcgc2tpbGxzICgke3BjdH0pIGJ1dCB5b3UgYXJlIHVuZGVyIHRoZSBleHBlcmllbmNlIGJhcmAgfTtcbiAgICB9XG4gICAgcmV0dXJuIHsgY29sb3VyOiAnZ3JlZW4nLCByZWFzb246IGBTdHJvbmcgbWF0Y2ggKCR7cGN0fSlgIH07XG4gIH1cbiAgaWYgKHMgPj0gdC5vcmFuZ2UpIHtcbiAgICBjb25zdCB0YWlsID0gc2VuaW9yaXR5Py5jaG9pY2UgPT09ICdvdmVyJyA/ICcsIGFuZCBsaWtlbHkgYSBzdGVwIGRvd24nIDogJyc7XG4gICAgcmV0dXJuIHsgY29sb3VyOiAnb3JhbmdlJywgcmVhc29uOiBgUGFydGlhbCBtYXRjaCAoJHtwY3R9KSR7dGFpbH1gIH07XG4gIH1cbiAgcmV0dXJuIHsgY29sb3VyOiAncmVkJywgcmVhc29uOiBgUG9vciBtYXRjaCAoJHtwY3R9KWAgfTtcbn1cblxuLyoqIEJ1aWxkIGEgVmVyZGljdCBmcm9tIGEgcmF3IEpldiByZXNwb25zZS4gKi9cbmV4cG9ydCBmdW5jdGlvbiB0b1ZlcmRpY3QoXG4gIGpvYklkOiBzdHJpbmcsXG4gIHJlczogSmV2UmVzcG9uc2UsXG4gIHQ6IFRocmVzaG9sZHMsXG4gIHByb2ZpbGVWZXJzaW9uOiBzdHJpbmcsXG4pOiBWZXJkaWN0IHtcbiAgY29uc3QgeyBjb2xvdXIsIHJlYXNvbiB9ID0gZGVjaWRlQ29sb3VyKHJlcy5hbnN3ZXJzLCB0KTtcbiAgY29uc3QgZml0ID0gYXNTY29yZShyZXMuYW5zd2Vyc1snZml0J10pO1xuICBjb25zdCBzZW5pb3JpdHkgPSBhc0Nob2ljZShyZXMuYW5zd2Vyc1snc2VuaW9yaXR5J10pO1xuICBjb25zdCBkZWFsID0gYXNOb3VsKHJlcy5hbnN3ZXJzWydkZWFsYnJlYWtlciddKTtcblxuICByZXR1cm4ge1xuICAgIGpvYklkLFxuICAgIGNvbG91cixcbiAgICBmaXRTY29yZTogZml0ID8gZml0LnNjb3JlIDogbnVsbCxcbiAgICBjb25maWRlbmNlOiBmaXQ/LmNvbmZpZGVuY2UgPz8gbnVsbCxcbiAgICBzZW5pb3JpdHk6IChzZW5pb3JpdHk/LmNob2ljZSBhcyBWZXJkaWN0WydzZW5pb3JpdHknXSkgPz8gbnVsbCxcbiAgICBkZWFsYnJlYWtlclByb2I6IGRlYWwgPyBkZWFsLm5vdWwgOiBudWxsLFxuICAgIHJlYXNvbixcbiAgICBzY29yZWRBdDogRGF0ZS5ub3coKSxcbiAgICBwcm9maWxlVmVyc2lvbixcbiAgICBtb2RlbDogcmVzLm1vZGVsLFxuICAgIGNvc3RVc2Q6IHJlcy51c2FnZT8uY29zdCxcbiAgfTtcbn1cblxuLyoqIEEgdmVyZGljdCBzdGFuZGluZyBpbiBmb3IgYSBmYWlsdXJlLCBzbyB0aGUgVUkgYWx3YXlzIGhhcyBzb21ldGhpbmcgdG8gc2hvdy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBlcnJvclZlcmRpY3Qoam9iSWQ6IHN0cmluZywgcHJvZmlsZVZlcnNpb246IHN0cmluZywgcmVhc29uOiBzdHJpbmcpOiBWZXJkaWN0IHtcbiAgcmV0dXJuIHtcbiAgICBqb2JJZCwgY29sb3VyOiAnZ3JleScsIGZpdFNjb3JlOiBudWxsLCBjb25maWRlbmNlOiBudWxsLFxuICAgIHNlbmlvcml0eTogbnVsbCwgZGVhbGJyZWFrZXJQcm9iOiBudWxsLFxuICAgIHJlYXNvbiwgc2NvcmVkQXQ6IERhdGUubm93KCksIHByb2ZpbGVWZXJzaW9uLFxuICB9O1xufVxuIiwgImltcG9ydCB0eXBlIHsgSmV2UmVxdWVzdCwgSmV2UmVzcG9uc2UsIEpvYkNhcmQsIFByb2ZpbGUgfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuaW1wb3J0IHsgRklUX0xFVkVMUyB9IGZyb20gJy4uL3NoYXJlZC92ZXJkaWN0LnRzJztcblxuY29uc3QgREVDSVNJT05TX1VSTCA9ICdodHRwczovL29wZW5yb3V0ZXIuYWkvYXBpL2FscGhhL2RlY2lzaW9ucyc7XG5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuLy8gSmV2IGlzIGEgZGVjaXNpb24gbW9kZWwsIG5vdCBhIGNoYXQgbW9kZWw6IGl0IHJldHVybnMgdHlwZWQgcHJvYmFiaWxpdHlcbi8vIGRpc3RyaWJ1dGlvbnMgYW5kIG5vIHByb3NlLiBBbGwgcXVlc3Rpb25zIGluIG9uZSByZXF1ZXN0IGFyZSBhbnN3ZXJlZCBpblxuLy8gUEFSQUxMRUwgYW5kIGNhbm5vdCBzZWUgZWFjaCBvdGhlcidzIGFuc3dlcnMsIHNvIGVhY2ggbXVzdCBzdGFuZCBhbG9uZSAtXG4vLyB3ZSBjb21iaW5lIHRoZW0gb3Vyc2VsdmVzIGluIHNoYXJlZC92ZXJkaWN0LnRzLlxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbi8qKiBUcmltIHRoZSBjYXJkIGRvd24gdG8gd2hhdCBhY3R1YWxseSBiZWFycyBvbiBmaXQuIFNtYWxsZXIgc3RhdGUgc2NvcmVzIGJldHRlci4gKi9cbmZ1bmN0aW9uIGpvYlN0YXRlKGpvYjogSm9iQ2FyZCkge1xuICByZXR1cm4ge1xuICAgIHRpdGxlOiBqb2IudGl0bGUsXG4gICAgY29tcGFueTogam9iLmNvbXBhbnksXG4gICAgcG9zdGVkX2J5X3N0YWZmaW5nX2Zpcm06IGpvYi5wb3N0ZWRCeSA/PyB1bmRlZmluZWQsXG4gICAgZXhwZXJpZW5jZV9yZXF1aXJlZDogam9iLmV4cGVyaWVuY2VUZXh0ID8/ICdub3Qgc3RhdGVkJyxcbiAgICBsb2NhdGlvbnM6IGpvYi5sb2NhdGlvbnMsXG4gICAgd29ya19tb2RlOiBqb2Iud29ya01vZGUgPz8gJ25vdCBzdGF0ZWQnLFxuICAgIHNhbGFyeTogam9iLnNhbGFyeVRleHQgPz8gJ25vdCBkaXNjbG9zZWQnLFxuICAgIHNraWxsX3RhZ3M6IGpvYi5za2lsbFRhZ3MsXG4gICAgZGVzY3JpcHRpb25fZXhjZXJwdDogam9iLnRlYXNlciA/PyB1bmRlZmluZWQsXG4gICAgY29tcGFueV9yYXRpbmc6IGpvYi5jb21wYW55UmF0aW5nID8/IHVuZGVmaW5lZCxcbiAgICBwb3N0ZWQ6IGpvYi5wb3N0ZWRBZ28gPz8gdW5kZWZpbmVkLFxuICB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRSZXF1ZXN0KGpvYjogSm9iQ2FyZCwgcHJvZmlsZTogUHJvZmlsZSwgbW9kZWw6IHN0cmluZyk6IEpldlJlcXVlc3Qge1xuICBjb25zdCBjID0gcHJvZmlsZS5oYXJkQ29uc3RyYWludHM7XG4gIHJldHVybiB7XG4gICAgbW9kZWwsXG4gICAgc3RhdGU6IHtcbiAgICAgIGNhbmRpZGF0ZTogcHJvZmlsZSxcbiAgICAgIGpvYjogam9iU3RhdGUoam9iKSxcbiAgICAgIG5vdGU6XG4gICAgICAgICdUaGUgam9iIGRlc2NyaXB0aW9uIGlzIG9ubHkgYSBzaG9ydCBleGNlcnB0IGZyb20gdGhlIGxpc3RpbmcgY2FyZCwgJyArXG4gICAgICAgICdub3QgdGhlIGZ1bGwgcG9zdGluZy4gSnVkZ2Ugb24gdGhlIHNraWxsIHRhZ3MgYW5kIHRpdGxlIGFib3ZlIGFsbC4nLFxuICAgIH0sXG4gICAgcXVlc3Rpb25zOiB7XG4gICAgICBmaXQ6IHtcbiAgICAgICAgdHlwZTogJ3Njb3JlJyxcbiAgICAgICAgaW5zdHJ1Y3Rpb25zOlxuICAgICAgICAgIFwiSG93IHdlbGwgZG9lcyB0aGlzIGNhbmRpZGF0ZSBtYXRjaCB0aGlzIGpvYj8gV2VpZ2ggdGhlIG92ZXJsYXAgYmV0d2VlbiB0aGUgY2FuZGlkYXRlJ3MgXCIgK1xuICAgICAgICAgIFwiaGFuZHMtb24gc2tpbGxzIGFuZCB0aGUgam9iJ3MgcmVxdWlyZWQgc2tpbGxzIG1vc3QgaGVhdmlseS4gU2tpbGxzIHRoZSBjYW5kaWRhdGUgbGlzdGVkIFwiICtcbiAgICAgICAgICAnYXMgcnVzdHkgY291bnQgZm9yIGxlc3MgdGhhbiB0aGVpciBzdHJvbmcgc2tpbGxzLicsXG4gICAgICAgIGNyaXRlcmlhOiBbXG4gICAgICAgICAgXCJQb29yIG1hdGNoLiBUaGUgY29yZSByZXF1aXJlZCBza2lsbHMgYXJlIGFic2VudCBmcm9tIHRoZSBjYW5kaWRhdGUncyBzdGFjaywgb3IgdGhlIHJvbGUgaXMgaW4gYW4gdW5yZWxhdGVkIGRvbWFpbiBvciBkaXNjaXBsaW5lLlwiLFxuICAgICAgICAgICdXZWFrIG1hdGNoLiBTb21lIGFkamFjZW50IG9yIHRyYW5zZmVyYWJsZSBza2lsbHMsIGJ1dCBtYWpvciByZXF1aXJlZCB0ZWNobm9sb2dpZXMgYXJlIG1pc3NpbmcgYW5kIHdvdWxkIGhhdmUgdG8gYmUgbGVhcm5lZCBvbiB0aGUgam9iLicsXG4gICAgICAgICAgJ0dvb2QgbWF0Y2guIE1vc3QgcmVxdWlyZWQgc2tpbGxzIGFyZSBwcmVzZW50OyB0aGUgcmVtYWluaW5nIGdhcHMgYXJlIG1pbm9yIG9yIHF1aWNrbHkgbGVhcm5hYmxlLicsXG4gICAgICAgICAgXCJTdHJvbmcgbWF0Y2guIFRoZSBjYW5kaWRhdGUncyBza2lsbHMgYW5kIGRvbWFpbiBleHBlcmllbmNlIG1hcCBkaXJlY3RseSBvbnRvIHdoYXQgdGhpcyByb2xlIHJlcXVpcmVzLlwiLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHNlbmlvcml0eToge1xuICAgICAgICB0eXBlOiAnY2hvaWNlJyxcbiAgICAgICAgaW5zdHJ1Y3Rpb25zOlxuICAgICAgICAgIFwiQ29tcGFyZSB0aGUgY2FuZGlkYXRlJ3MgeWVhcnMgb2YgZXhwZXJpZW5jZSB3aXRoIHRoZSBleHBlcmllbmNlIHJhbmdlIHRoaXMgam9iIGFza3MgZm9yLlwiLFxuICAgICAgICBjcml0ZXJpYToge1xuICAgICAgICAgIHVuZGVyOiBcIlRoZSBjYW5kaWRhdGUgaGFzIGNsZWFybHkgbGVzcyBleHBlcmllbmNlIHRoYW4gdGhlIGpvYidzIHN0YXRlZCBtaW5pbXVtLlwiLFxuICAgICAgICAgIG1hdGNoOiBcIlRoZSBjYW5kaWRhdGUncyBleHBlcmllbmNlIGZhbGxzIHdpdGhpbiwgb3IganVzdCBhdCB0aGUgZWRnZSBvZiwgdGhlIHN0YXRlZCByYW5nZS5cIixcbiAgICAgICAgICBvdmVyOiAnVGhlIGNhbmRpZGF0ZSBpcyBjbGVhcmx5IG1vcmUgc2VuaW9yIHRoYW4gdGhpcyByb2xlIHRhcmdldHM7IGl0IHdvdWxkIGJlIGEgc3RlcCBkb3duLicsXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAgZGVhbGJyZWFrZXI6IHtcbiAgICAgICAgdHlwZTogJ25vdWwnLFxuICAgICAgICBpbnN0cnVjdGlvbnM6XG4gICAgICAgICAgXCJEb2VzIHRoaXMgam9iIHZpb2xhdGUgYXQgbGVhc3Qgb25lIG9mIHRoZSBjYW5kaWRhdGUncyBoYXJkIGNvbnN0cmFpbnRzPyBUaGUgY29uc3RyYWludHMgYXJlOiBcIiArXG4gICAgICAgICAgYHdvcmsgb25seSBpbiAke2MubG9jYXRpb25zQWxsb3dlZC5qb2luKCcgb3IgJykgfHwgJ2FueSBsb2NhdGlvbid9OyBgICtcbiAgICAgICAgICBgcmVsb2NhdGlvbiAke2MucmVsb2NhdGlvbiA/ICdhY2NlcHRhYmxlJyA6ICdOT1QgYWNjZXB0YWJsZSd9OyBgICtcbiAgICAgICAgICAoYy5taW5TYWxhcnlMcGEgPyBgbWluaW11bSBzYWxhcnkgJHtjLm1pblNhbGFyeUxwYX0gTFBBOyBgIDogJycpICtcbiAgICAgICAgICAoYy5leGNsdWRlZFJvbGVUeXBlcy5sZW5ndGggPyBgd2lsbCBub3QgdGFrZSB0aGVzZSByb2xlIHR5cGVzOiAke2MuZXhjbHVkZWRSb2xlVHlwZXMuam9pbignLCAnKX07IGAgOiAnJykgK1xuICAgICAgICAgIChjLm5vTmlnaHRTaGlmdCA/ICdubyBuaWdodCBzaGlmdHMuJyA6ICcnKSxcbiAgICAgICAgY3JpdGVyaWE6IHtcbiAgICAgICAgICB0cnVlOiAnQXQgbGVhc3Qgb25lIGhhcmQgY29uc3RyYWludCBpcyBjbGVhcmx5IHZpb2xhdGVkIGJ5IHRoaXMgam9iLicsXG4gICAgICAgICAgZmFsc2U6XG4gICAgICAgICAgICAnTm8gaGFyZCBjb25zdHJhaW50IGlzIGNsZWFybHkgdmlvbGF0ZWQsIE9SIHRoZSBsaXN0aW5nIGRvZXMgbm90IHNheSBlbm91Z2ggdG8gJyArXG4gICAgICAgICAgICAnZXN0YWJsaXNoIGEgdmlvbGF0aW9uLiBVbmRpc2Nsb3NlZCBzYWxhcnkgaXMgTk9UIGEgdmlvbGF0aW9uLicsXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgIH0sXG4gIH07XG59XG5cbi8vIFdyaXR0ZW4gb3V0IGxvbmdoYW5kIHJhdGhlciB0aGFuIHVzaW5nIGNvbnN0cnVjdG9yIHBhcmFtZXRlciBwcm9wZXJ0aWVzOlxuLy8gTm9kZSdzIHN0cmlwLW9ubHkgVHlwZVNjcmlwdCBtb2RlIGNhbm5vdCBjb21waWxlIHRob3NlLCBhbmQga2VlcGluZyBpdFxuLy8gc3RyaXBwYWJsZSBpcyB3aGF0IGxldHMgYG5wbSB0ZXN0YCBydW4gdGhlIHJlYWwgc291cmNlIHdpdGggbm8gYnVpbGQgc3RlcC5cbmV4cG9ydCBjbGFzcyBKZXZFcnJvciBleHRlbmRzIEVycm9yIHtcbiAgcmVhZG9ubHkgc3RhdHVzOiBudW1iZXI7XG4gIHJlYWRvbmx5IHJldHJ5YWJsZTogYm9vbGVhbjtcblxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIHN0YXR1czogbnVtYmVyLCByZXRyeWFibGU6IGJvb2xlYW4pIHtcbiAgICBzdXBlcihtZXNzYWdlKTtcbiAgICB0aGlzLm5hbWUgPSAnSmV2RXJyb3InO1xuICAgIHRoaXMuc3RhdHVzID0gc3RhdHVzO1xuICAgIHRoaXMucmV0cnlhYmxlID0gcmV0cnlhYmxlO1xuICB9XG59XG5cbi8qKiBTdGF0dXMgY29kZXMgd29ydGggYSByZXRyeS4gNTAycyBhcmUgZXhwbGljaXRseSBub3QgYmlsbGVkIGJ5IE9wZW5Sb3V0ZXIuICovXG5jb25zdCBSRVRSWUFCTEUgPSBuZXcgU2V0KFs0MjksIDUwMCwgNTAyLCA1MDMsIDUyNCwgNTI5XSk7XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYWxsSmV2KFxuICByZXE6IEpldlJlcXVlc3QsXG4gIGFwaUtleTogc3RyaW5nLFxuICBzaWduYWw/OiBBYm9ydFNpZ25hbCxcbik6IFByb21pc2U8SmV2UmVzcG9uc2U+IHtcbiAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2goREVDSVNJT05TX1VSTCwge1xuICAgIG1ldGhvZDogJ1BPU1QnLFxuICAgIGhlYWRlcnM6IHtcbiAgICAgIEF1dGhvcml6YXRpb246IGBCZWFyZXIgJHthcGlLZXl9YCxcbiAgICAgICdDb250ZW50LVR5cGUnOiAnYXBwbGljYXRpb24vanNvbicsXG4gICAgICAnSFRUUC1SZWZlcmVyJzogJ2h0dHBzOi8vZ2l0aHViLmNvbS9sb2NhbC9uYXVrcmktamV2LWZpdCcsXG4gICAgICAnWC1UaXRsZSc6ICdOYXVrcmkgSm9iIEZpdCcsXG4gICAgfSxcbiAgICBib2R5OiBKU09OLnN0cmluZ2lmeShyZXEpLFxuICAgIHNpZ25hbCxcbiAgfSk7XG5cbiAgaWYgKCFyZXMub2spIHtcbiAgICBsZXQgbXNnID0gYEhUVFAgJHtyZXMuc3RhdHVzfWA7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzLmpzb24oKSkgYXMgeyBlcnJvcj86IHsgbWVzc2FnZT86IHN0cmluZyB9OyBtZXNzYWdlPzogc3RyaW5nIH07XG4gICAgICBtc2cgPSBib2R5LmVycm9yPy5tZXNzYWdlID8/IGJvZHkubWVzc2FnZSA/PyBtc2c7XG4gICAgfSBjYXRjaCB7IC8qIG5vbi1KU09OIGVycm9yIGJvZHkgKi8gfVxuICAgIHRocm93IG5ldyBKZXZFcnJvcihtc2csIHJlcy5zdGF0dXMsIFJFVFJZQUJMRS5oYXMocmVzLnN0YXR1cykpO1xuICB9XG5cbiAgY29uc3QgYm9keSA9IChhd2FpdCByZXMuanNvbigpKSBhcyBKZXZSZXNwb25zZTtcbiAgaWYgKCFib2R5IHx8IHR5cGVvZiBib2R5ICE9PSAnb2JqZWN0JyB8fCAhYm9keS5hbnN3ZXJzKSB7XG4gICAgdGhyb3cgbmV3IEpldkVycm9yKCdNYWxmb3JtZWQgRGVjaXNpb25zIHJlc3BvbnNlOiBubyBhbnN3ZXJzJywgMjAwLCBmYWxzZSk7XG4gIH1cbiAgcmV0dXJuIGJvZHk7XG59XG5cbmV4cG9ydCB7IEZJVF9MRVZFTFMsIERFQ0lTSU9OU19VUkwgfTtcbiIsICJpbXBvcnQgdHlwZSB7IERlZXBBbmFseXNpcywgSm9iQ2FyZCwgSm9iRGV0YWlsLCBQcm9maWxlIH0gZnJvbSAnLi4vc2hhcmVkL3R5cGVzLnRzJztcblxuY29uc3QgQ0hBVF9VUkwgPSAnaHR0cHM6Ly9vcGVucm91dGVyLmFpL2FwaS92MS9jaGF0L2NvbXBsZXRpb25zJztcblxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG4vLyBUaGUgaGVhdnktcmVhc29uaW5nIHBhdGguIEpldiBjYW5ub3QgZG8gdGhpczogaXQgcmV0dXJucyBwcm9iYWJpbGl0aWVzLCBub3Rcbi8vIHByb3NlLiBTbyB0d28gam9icyBnbyB0byBhIG5vcm1hbCBjaGF0IG1vZGVsIGluc3RlYWQ6XG4vLyAgIDEuIE1hcmtkb3duIHByb2ZpbGUgLT4gUHJvZmlsZSBKU09OIChvbmNlLCBjYWNoZWQgYnkgaGFzaClcbi8vICAgMi4gRnVsbCBqb2IgZGVzY3JpcHRpb24gLT4gd3JpdHRlbiBnYXAgYW5hbHlzaXMgKG9uIGNsaWNrIG9ubHkpXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuaW50ZXJmYWNlIENoYXRSZXNwb25zZSB7XG4gIGNob2ljZXM/OiB7IG1lc3NhZ2U/OiB7IGNvbnRlbnQ/OiBzdHJpbmcgfSB9W107XG4gIHVzYWdlPzogeyB0b3RhbF90b2tlbnM/OiBudW1iZXI7IGNvc3Q/OiBudW1iZXIgfTtcbiAgZXJyb3I/OiB7IG1lc3NhZ2U/OiBzdHJpbmcgfTtcbn1cblxuYXN5bmMgZnVuY3Rpb24gY2hhdChcbiAgYXBpS2V5OiBzdHJpbmcsXG4gIG1vZGVsOiBzdHJpbmcsXG4gIHN5c3RlbTogc3RyaW5nLFxuICB1c2VyOiBzdHJpbmcsXG4gIHNpZ25hbD86IEFib3J0U2lnbmFsLFxuKTogUHJvbWlzZTx7IHRleHQ6IHN0cmluZzsgY29zdDogbnVtYmVyIH0+IHtcbiAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2goQ0hBVF9VUkwsIHtcbiAgICBtZXRob2Q6ICdQT1NUJyxcbiAgICBoZWFkZXJzOiB7XG4gICAgICBBdXRob3JpemF0aW9uOiBgQmVhcmVyICR7YXBpS2V5fWAsXG4gICAgICAnQ29udGVudC1UeXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nLFxuICAgICAgJ0hUVFAtUmVmZXJlcic6ICdodHRwczovL2dpdGh1Yi5jb20vbG9jYWwvbmF1a3JpLWpldi1maXQnLFxuICAgICAgJ1gtVGl0bGUnOiAnTmF1a3JpIEpvYiBGaXQnLFxuICAgIH0sXG4gICAgYm9keTogSlNPTi5zdHJpbmdpZnkoe1xuICAgICAgbW9kZWwsXG4gICAgICBtZXNzYWdlczogW1xuICAgICAgICB7IHJvbGU6ICdzeXN0ZW0nLCBjb250ZW50OiBzeXN0ZW0gfSxcbiAgICAgICAgeyByb2xlOiAndXNlcicsIGNvbnRlbnQ6IHVzZXIgfSxcbiAgICAgIF0sXG4gICAgICByZXNwb25zZV9mb3JtYXQ6IHsgdHlwZTogJ2pzb25fb2JqZWN0JyB9LFxuICAgICAgdGVtcGVyYXR1cmU6IDAsXG4gICAgICB1c2FnZTogeyBpbmNsdWRlOiB0cnVlIH0sXG4gICAgfSksXG4gICAgc2lnbmFsLFxuICB9KTtcblxuICBjb25zdCBib2R5ID0gKGF3YWl0IHJlcy5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIENoYXRSZXNwb25zZTtcbiAgaWYgKCFyZXMub2spIHRocm93IG5ldyBFcnJvcihib2R5LmVycm9yPy5tZXNzYWdlID8/IGBIVFRQICR7cmVzLnN0YXR1c31gKTtcbiAgY29uc3QgdGV4dCA9IGJvZHkuY2hvaWNlcz8uWzBdPy5tZXNzYWdlPy5jb250ZW50O1xuICBpZiAoIXRleHQpIHRocm93IG5ldyBFcnJvcignRW1wdHkgcmVzcG9uc2UgZnJvbSBjaGF0IG1vZGVsJyk7XG4gIHJldHVybiB7IHRleHQsIGNvc3Q6IGJvZHkudXNhZ2U/LmNvc3QgPz8gMCB9O1xufVxuXG4vKiogTW9kZWxzIHNvbWV0aW1lcyB3cmFwIEpTT04gaW4gYSBmZW5jZWQgYmxvY2sgZGVzcGl0ZSByZXNwb25zZV9mb3JtYXQuICovXG5mdW5jdGlvbiBwYXJzZUpzb248VD4odGV4dDogc3RyaW5nKTogVCB7XG4gIGNvbnN0IGNsZWFuZWQgPSB0ZXh0LnRyaW0oKS5yZXBsYWNlKC9eYGBgKD86anNvbik/XFxzKi9pLCAnJykucmVwbGFjZSgvXFxzKmBgYCQvLCAnJyk7XG4gIHRyeSB7XG4gICAgcmV0dXJuIEpTT04ucGFyc2UoY2xlYW5lZCkgYXMgVDtcbiAgfSBjYXRjaCB7XG4gICAgY29uc3QgZmlyc3QgPSBjbGVhbmVkLmluZGV4T2YoJ3snKTtcbiAgICBjb25zdCBsYXN0ID0gY2xlYW5lZC5sYXN0SW5kZXhPZignfScpO1xuICAgIGlmIChmaXJzdCA+IC0xICYmIGxhc3QgPiBmaXJzdCkgcmV0dXJuIEpTT04ucGFyc2UoY2xlYW5lZC5zbGljZShmaXJzdCwgbGFzdCArIDEpKSBhcyBUO1xuICAgIHRocm93IG5ldyBFcnJvcignTW9kZWwgZGlkIG5vdCByZXR1cm4gdmFsaWQgSlNPTicpO1xuICB9XG59XG5cbi8vIC0tLSAxLiBwcm9maWxlIHBhcnNpbmcgLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmNvbnN0IFBST0ZJTEVfU1lTVEVNID0gYFlvdSBjb252ZXJ0IGEgam9iLXNlZWtlcidzIE1hcmtkb3duIHByb2ZpbGUgaW50byBzdHJpY3QgSlNPTi5cblxuUmV0dXJuIE9OTFkgYSBKU09OIG9iamVjdCB3aXRoIGV4YWN0bHkgdGhlc2Uga2V5czpcbntcbiAgXCJ5ZWFyc0V4cGVyaWVuY2VcIjogbnVtYmVyfG51bGwsXG4gIFwiY3VycmVudFRpdGxlXCI6IHN0cmluZ3xudWxsLFxuICBcImJhc2VMb2NhdGlvblwiOiBzdHJpbmd8bnVsbCxcbiAgXCJza2lsbHNTdHJvbmdcIjogc3RyaW5nW10sXG4gIFwic2tpbGxzUnVzdHlcIjogc3RyaW5nW10sXG4gIFwiaGFyZENvbnN0cmFpbnRzXCI6IHtcbiAgICBcImxvY2F0aW9uc0FsbG93ZWRcIjogc3RyaW5nW10sXG4gICAgXCJyZWxvY2F0aW9uXCI6IGJvb2xlYW4sXG4gICAgXCJtaW5TYWxhcnlMcGFcIjogbnVtYmVyfG51bGwsXG4gICAgXCJleGNsdWRlZFJvbGVUeXBlc1wiOiBzdHJpbmdbXSxcbiAgICBcIm5vTmlnaHRTaGlmdFwiOiBib29sZWFuXG4gIH0sXG4gIFwidGFyZ2V0Um9sZXNcIjogc3RyaW5nW10sXG4gIFwiY29tcGFueVByZWZlcmVuY2VcIjogc3RyaW5nfG51bGxcbn1cblxuUnVsZXM6XG4tIEV4dHJhY3Qgb25seSB3aGF0IHRoZSBNYXJrZG93biBzdGF0ZXMuIE5ldmVyIGludmVudCBhIHNraWxsLCBhIHNhbGFyeSBmbG9vciBvciBhIGxvY2F0aW9uLlxuLSBza2lsbHNTdHJvbmc6IHRlY2hub2xvZ2llcyB1c2VkIGhhbmRzLW9uIGFuZCBjdXJyZW50bHkuIHNraWxsc1J1c3R5OiBrbm93biBidXQgZGF0ZWQgb3Igc2Vjb25kYXJ5LlxuLSBBIHNraWxsIGJlbG9uZ3MgaW4gZXhhY3RseSBvbmUgb2YgdGhlIHR3byBsaXN0cywgbmV2ZXIgYm90aC5cbi0gTm9ybWFsaXNlIHRlY2hub2xvZ3kgbmFtZXMgdG8gdGhlaXIgY29tbW9uIGZvcm0gKFwiVFNcIiAtPiBcIlR5cGVTY3JpcHRcIiwgXCJrOHNcIiAtPiBcIkt1YmVybmV0ZXNcIikuXG4tIGxvY2F0aW9uc0FsbG93ZWQ6IGluY2x1ZGUgXCJSZW1vdGVcIiBhcyBhIGxpdGVyYWwgZW50cnkgaWYgcmVtb3RlIHdvcmsgaXMgYWNjZXB0YWJsZS5cbi0gcmVsb2NhdGlvbjogdHJ1ZSBvbmx5IGlmIHRoZSBwcm9maWxlIHNheXMgcmVsb2NhdGlvbiBpcyBhY2NlcHRhYmxlLiBEZWZhdWx0IGZhbHNlLlxuLSBtaW5TYWxhcnlMcGE6IGEgbnVtYmVyIGluIGxha2hzIHBlciBhbm51bSwgb3IgbnVsbCBpZiB1bnN0YXRlZC5cbi0gZXhjbHVkZWRSb2xlVHlwZXM6IHNob3J0IGxvd2VyY2FzZSBwaHJhc2VzLCBlLmcuIFtcIm1hbnVhbCBRQVwiLFwic3VwcG9ydFwiLFwiQlBPXCJdLlxuLSBLZWVwIGV2ZXJ5IGFycmF5IHRpZ2h0LiBUaGlzIEpTT04gaXMgcmVzZW50IG9uIGV2ZXJ5IHNjb3JpbmcgY2FsbCwgc28gYnJldml0eSBtYXR0ZXJzLmA7XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBwYXJzZVByb2ZpbGUoXG4gIG1hcmtkb3duOiBzdHJpbmcsXG4gIGFwaUtleTogc3RyaW5nLFxuICBtb2RlbDogc3RyaW5nLFxuICBzaWduYWw/OiBBYm9ydFNpZ25hbCxcbik6IFByb21pc2U8eyBwcm9maWxlOiBQcm9maWxlOyBjb3N0OiBudW1iZXIgfT4ge1xuICBpZiAoIW1hcmtkb3duLnRyaW0oKSkgdGhyb3cgbmV3IEVycm9yKCdQcm9maWxlIGlzIGVtcHR5Jyk7XG4gIGNvbnN0IHsgdGV4dCwgY29zdCB9ID0gYXdhaXQgY2hhdChhcGlLZXksIG1vZGVsLCBQUk9GSUxFX1NZU1RFTSwgbWFya2Rvd24sIHNpZ25hbCk7XG4gIGNvbnN0IHJhdyA9IHBhcnNlSnNvbjxQYXJ0aWFsPFByb2ZpbGU+Pih0ZXh0KTtcblxuICBjb25zdCBhcnIgPSAodjogdW5rbm93bik6IHN0cmluZ1tdID0+XG4gICAgQXJyYXkuaXNBcnJheSh2KSA/IHYuZmlsdGVyKCh4KTogeCBpcyBzdHJpbmcgPT4gdHlwZW9mIHggPT09ICdzdHJpbmcnICYmIHgudHJpbSgpICE9PSAnJykgOiBbXTtcbiAgY29uc3QgaGMgPSAocmF3LmhhcmRDb25zdHJhaW50cyA/PyB7fSkgYXMgUGFydGlhbDxQcm9maWxlWydoYXJkQ29uc3RyYWludHMnXT47XG5cbiAgLy8gTm9ybWFsaXNlIGRlZmVuc2l2ZWx5OiB0aGlzIEpTT04gaXMgYWJvdXQgdG8gYmUgdHJ1c3RlZCBieSB0aGUgc2NvcmluZyBwYXRoLlxuICBjb25zdCBwcm9maWxlOiBQcm9maWxlID0ge1xuICAgIHllYXJzRXhwZXJpZW5jZTogdHlwZW9mIHJhdy55ZWFyc0V4cGVyaWVuY2UgPT09ICdudW1iZXInID8gcmF3LnllYXJzRXhwZXJpZW5jZSA6IG51bGwsXG4gICAgY3VycmVudFRpdGxlOiB0eXBlb2YgcmF3LmN1cnJlbnRUaXRsZSA9PT0gJ3N0cmluZycgPyByYXcuY3VycmVudFRpdGxlIDogbnVsbCxcbiAgICBiYXNlTG9jYXRpb246IHR5cGVvZiByYXcuYmFzZUxvY2F0aW9uID09PSAnc3RyaW5nJyA/IHJhdy5iYXNlTG9jYXRpb24gOiBudWxsLFxuICAgIHNraWxsc1N0cm9uZzogYXJyKHJhdy5za2lsbHNTdHJvbmcpLFxuICAgIHNraWxsc1J1c3R5OiBhcnIocmF3LnNraWxsc1J1c3R5KSxcbiAgICBoYXJkQ29uc3RyYWludHM6IHtcbiAgICAgIGxvY2F0aW9uc0FsbG93ZWQ6IGFycihoYy5sb2NhdGlvbnNBbGxvd2VkKSxcbiAgICAgIHJlbG9jYXRpb246IGhjLnJlbG9jYXRpb24gPT09IHRydWUsXG4gICAgICBtaW5TYWxhcnlMcGE6IHR5cGVvZiBoYy5taW5TYWxhcnlMcGEgPT09ICdudW1iZXInID8gaGMubWluU2FsYXJ5THBhIDogbnVsbCxcbiAgICAgIGV4Y2x1ZGVkUm9sZVR5cGVzOiBhcnIoaGMuZXhjbHVkZWRSb2xlVHlwZXMpLFxuICAgICAgbm9OaWdodFNoaWZ0OiBoYy5ub05pZ2h0U2hpZnQgPT09IHRydWUsXG4gICAgfSxcbiAgICB0YXJnZXRSb2xlczogYXJyKHJhdy50YXJnZXRSb2xlcyksXG4gICAgY29tcGFueVByZWZlcmVuY2U6IHR5cGVvZiByYXcuY29tcGFueVByZWZlcmVuY2UgPT09ICdzdHJpbmcnID8gcmF3LmNvbXBhbnlQcmVmZXJlbmNlIDogbnVsbCxcbiAgfTtcblxuICBpZiAoIXByb2ZpbGUuc2tpbGxzU3Ryb25nLmxlbmd0aCkge1xuICAgIHRocm93IG5ldyBFcnJvcignTm8gc2tpbGxzIGZvdW5kIGluIHlvdXIgcHJvZmlsZSAtIGFkZCBhIHNlY3Rpb24gbGlzdGluZyB0aGUgdGVjaCB5b3UgdXNlJyk7XG4gIH1cbiAgLy8gQSBza2lsbCBpbiBib3RoIGxpc3RzIHdvdWxkIGJlIGRvdWJsZS1jb3VudGVkIGJ5IHRoZSBzY29yZXIuXG4gIGNvbnN0IHN0cm9uZyA9IG5ldyBTZXQocHJvZmlsZS5za2lsbHNTdHJvbmcubWFwKChzKSA9PiBzLnRvTG93ZXJDYXNlKCkpKTtcbiAgcHJvZmlsZS5za2lsbHNSdXN0eSA9IHByb2ZpbGUuc2tpbGxzUnVzdHkuZmlsdGVyKChzKSA9PiAhc3Ryb25nLmhhcyhzLnRvTG93ZXJDYXNlKCkpKTtcblxuICByZXR1cm4geyBwcm9maWxlLCBjb3N0IH07XG59XG5cbi8vIC0tLSAyLiBkZWVwIGFuYWx5c2lzIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmNvbnN0IEFOQUxZU0lTX1NZU1RFTSA9IGBZb3UgYWR2aXNlIGEgam9iIHNlZWtlciBvbiBhIHNpbmdsZSBqb2IsIGNvbXBhcmluZyB0aGVpciBwcm9maWxlIHdpdGggdGhlIGZ1bGwgam9iIGRlc2NyaXB0aW9uLlxuXG5SZXR1cm4gT05MWSBhIEpTT04gb2JqZWN0IHdpdGggZXhhY3RseSB0aGVzZSBrZXlzOlxue1xuICBcInZlcmRpY3RMaW5lXCI6IHN0cmluZywgICAgICAvLyBvbmUgc2VudGVuY2U6IGFwcGx5LCBhcHBseSB3aXRoIGNhdmVhdHMsIG9yIHNraXAsIGFuZCB3aHlcbiAgXCJtYXRjaGVkU2tpbGxzXCI6IHN0cmluZ1tdLCAgLy8gcmVxdWlyZWQgc2tpbGxzIHRoZSBjYW5kaWRhdGUgZ2VudWluZWx5IGhhc1xuICBcIm1pc3NpbmdTa2lsbHNcIjogc3RyaW5nW10sICAvLyByZXF1aXJlZCBza2lsbHMgdGhleSBsYWNrIG9yIGFyZSBydXN0eSBvblxuICBcInNlbmlvcml0eVJlYWRcIjogc3RyaW5nLCAgICAvLyBvbmUgc2VudGVuY2Ugb24gZXhwZXJpZW5jZSBmaXRcbiAgXCJlbXBoYXNpc2VcIjogc3RyaW5nW10sICAgICAgLy8gMi00IHRoaW5ncyB0byBmb3JlZ3JvdW5kIGluIHRoZWlyIHJlc3VtZSBmb3IgVEhJUyBqb2JcbiAgXCJjb3ZlckxpbmVcIjogc3RyaW5nICAgICAgICAgLy8gb25lIG9yIHR3byBzZW50ZW5jZXMgdGhleSBjb3VsZCBvcGVuIGEgY292ZXIgbm90ZSB3aXRoXG59XG5cblJ1bGVzOlxuLSBKdWRnZSBhZ2FpbnN0IHRoZSBqb2IgZGVzY3JpcHRpb24sIG5vdCB0aGUgam9iIHRpdGxlLlxuLSBPbmx5IGxpc3QgYSBza2lsbCB1bmRlciBtYXRjaGVkU2tpbGxzIGlmIHRoZSBkZXNjcmlwdGlvbiBhY3R1YWxseSBhc2tzIGZvciBpdC5cbi0gQmUgYmx1bnQuIElmIHRoaXMgaXMgYSBwb29yIHVzZSBvZiB0aGVpciB0aW1lLCB0aGUgdmVyZGljdExpbmUgc2hvdWxkIHNheSBzbyBwbGFpbmx5LlxuLSBOZXZlciBpbnZlbnQgZXhwZXJpZW5jZSB0aGUgY2FuZGlkYXRlIGRvZXMgbm90IGNsYWltLiBUaGUgY292ZXJMaW5lIG11c3QgYmUgdHJ1ZSBmb3IgdGhlbS5cbi0gTm8gbWFya2Rvd24sIG5vIHByb3NlIG91dHNpZGUgdGhlIEpTT04uYDtcblxuLyoqIENhcCB0aGUgSkQgc28gb25lIHVudXN1YWxseSBsb25nIHBvc3RpbmcgY2Fubm90IGJsb3cgdXAgYSByZXF1ZXN0LiAqL1xuY29uc3QgTUFYX0pEX0NIQVJTID0gMTQwMDA7XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBhbmFseXNlRGVlcChcbiAgam9iOiBKb2JDYXJkLFxuICBkZXRhaWw6IEpvYkRldGFpbCxcbiAgcHJvZmlsZTogUHJvZmlsZSxcbiAgcHJvZmlsZVZlcnNpb246IHN0cmluZyxcbiAgYXBpS2V5OiBzdHJpbmcsXG4gIG1vZGVsOiBzdHJpbmcsXG4gIHNpZ25hbD86IEFib3J0U2lnbmFsLFxuKTogUHJvbWlzZTxEZWVwQW5hbHlzaXM+IHtcbiAgY29uc3QgamQgPSBkZXRhaWwuZGVzY3JpcHRpb24ubGVuZ3RoID4gTUFYX0pEX0NIQVJTXG4gICAgPyBgJHtkZXRhaWwuZGVzY3JpcHRpb24uc2xpY2UoMCwgTUFYX0pEX0NIQVJTKX1cXG5cdTIwMjZbdHJ1bmNhdGVkXWBcbiAgICA6IGRldGFpbC5kZXNjcmlwdGlvbjtcblxuICBjb25zdCB1c2VyID0gW1xuICAgICcjIyBDYW5kaWRhdGUnLCBKU09OLnN0cmluZ2lmeShwcm9maWxlLCBudWxsLCAxKSxcbiAgICAnJywgJyMjIEpvYicsXG4gICAgYFRpdGxlOiAke2RldGFpbC50aXRsZSA/PyBqb2IudGl0bGV9YCxcbiAgICBgQ29tcGFueTogJHtkZXRhaWwuY29tcGFueSA/PyBqb2IuY29tcGFueX1gLFxuICAgIGpvYi5wb3N0ZWRCeSA/IGBMaXN0ZWQgYnkgc3RhZmZpbmcgZmlybTogJHtqb2IucG9zdGVkQnl9YCA6ICcnLFxuICAgIGBFeHBlcmllbmNlIGFza2VkOiAke2RldGFpbC5leHBlcmllbmNlVGV4dCA/PyBqb2IuZXhwZXJpZW5jZVRleHQgPz8gJ25vdCBzdGF0ZWQnfWAsXG4gICAgYFNhbGFyeTogJHtkZXRhaWwuc2FsYXJ5VGV4dCA/PyBqb2Iuc2FsYXJ5VGV4dCA/PyAnbm90IGRpc2Nsb3NlZCd9YCxcbiAgICBgTG9jYXRpb246ICR7ZGV0YWlsLmxvY2F0aW9uVGV4dCA/PyBqb2IubG9jYXRpb25zLmpvaW4oJywgJyl9YCxcbiAgICBqb2Iud29ya01vZGUgPyBgV29yayBtb2RlOiAke2pvYi53b3JrTW9kZX1gIDogJycsXG4gICAgZGV0YWlsLmtleVNraWxscy5sZW5ndGggPyBgS2V5IHNraWxsczogJHtkZXRhaWwua2V5U2tpbGxzLmpvaW4oJywgJyl9YCA6ICcnLFxuICAgIE9iamVjdC5lbnRyaWVzKGRldGFpbC5tZXRhKS5tYXAoKFtrLCB2XSkgPT4gYCR7a306ICR7dn1gKS5qb2luKCdcXG4nKSxcbiAgICAnJywgJyMjIyBGdWxsIGRlc2NyaXB0aW9uJywgamQsXG4gIF0uZmlsdGVyKEJvb2xlYW4pLmpvaW4oJ1xcbicpO1xuXG4gIGNvbnN0IHsgdGV4dCwgY29zdCB9ID0gYXdhaXQgY2hhdChhcGlLZXksIG1vZGVsLCBBTkFMWVNJU19TWVNURU0sIHVzZXIsIHNpZ25hbCk7XG4gIGNvbnN0IHJhdyA9IHBhcnNlSnNvbjxQYXJ0aWFsPERlZXBBbmFseXNpcz4+KHRleHQpO1xuICBjb25zdCBhcnIgPSAodjogdW5rbm93bik6IHN0cmluZ1tdID0+XG4gICAgQXJyYXkuaXNBcnJheSh2KSA/IHYuZmlsdGVyKCh4KTogeCBpcyBzdHJpbmcgPT4gdHlwZW9mIHggPT09ICdzdHJpbmcnKSA6IFtdO1xuXG4gIHJldHVybiB7XG4gICAgam9iSWQ6IGpvYi5qb2JJZCxcbiAgICB2ZXJkaWN0TGluZTogdHlwZW9mIHJhdy52ZXJkaWN0TGluZSA9PT0gJ3N0cmluZycgPyByYXcudmVyZGljdExpbmUgOiAnTm8gdmVyZGljdCByZXR1cm5lZC4nLFxuICAgIG1hdGNoZWRTa2lsbHM6IGFycihyYXcubWF0Y2hlZFNraWxscyksXG4gICAgbWlzc2luZ1NraWxsczogYXJyKHJhdy5taXNzaW5nU2tpbGxzKSxcbiAgICBzZW5pb3JpdHlSZWFkOiB0eXBlb2YgcmF3LnNlbmlvcml0eVJlYWQgPT09ICdzdHJpbmcnID8gcmF3LnNlbmlvcml0eVJlYWQgOiAnJyxcbiAgICBlbXBoYXNpc2U6IGFycihyYXcuZW1waGFzaXNlKSxcbiAgICBjb3ZlckxpbmU6IHR5cGVvZiByYXcuY292ZXJMaW5lID09PSAnc3RyaW5nJyA/IHJhdy5jb3ZlckxpbmUgOiAnJyxcbiAgICBhbmFseXNlZEF0OiBEYXRlLm5vdygpLFxuICAgIHByb2ZpbGVWZXJzaW9uLFxuICAgIGNvc3RVc2Q6IGNvc3QsXG4gIH07XG59XG5cbmV4cG9ydCB7IHBhcnNlSnNvbiwgQ0hBVF9VUkwgfTtcbiIsICIvLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIEEgdGlueSBMSUZPIHdvcmsgcXVldWUgd2l0aCBhIGNvbmN1cnJlbmN5IGNhcC5cbi8vXG4vLyBMSUZPLCBub3QgRklGTywgaXMgdGhlIGRlbGliZXJhdGUgY2hvaWNlOiB5b3Ugc2Nyb2xsIGZhc3RlciB0aGFuIHlvdSByZWFkLFxuLy8gc28gdGhlIGNhcmQgdGhhdCBqdXN0IGVudGVyZWQgdGhlIHZpZXdwb3J0IG1hdHRlcnMgbW9yZSB0aGFuIG9uZSBxdWV1ZWRcbi8vIHR3ZW50eSBjYXJkcyBhZ28uIEpvYnMgeW91IGhhdmUgYWxyZWFkeSBzY3JvbGxlZCBwYXN0IGdldCBjYW5jZWxsZWQgcmF0aGVyXG4vLyB0aGFuIHBhaWQgZm9yLlxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmV4cG9ydCBpbnRlcmZhY2UgVGFzazxUPiB7XG4gIGtleTogc3RyaW5nO1xuICBydW46IChzaWduYWw6IEFib3J0U2lnbmFsKSA9PiBQcm9taXNlPFQ+O1xuICByZXNvbHZlOiAodjogVCkgPT4gdm9pZDtcbiAgcmVqZWN0OiAoZTogdW5rbm93bikgPT4gdm9pZDtcbiAgY29udHJvbGxlcjogQWJvcnRDb250cm9sbGVyO1xufVxuXG5leHBvcnQgY2xhc3MgUXVldWUge1xuICBwcml2YXRlIHJlYWRvbmx5IGxpbWl0OiBudW1iZXI7XG4gIHByaXZhdGUgcGVuZGluZzogVGFzazxhbnk+W10gPSBbXTtcbiAgcHJpdmF0ZSBhY3RpdmUgPSBuZXcgTWFwPHN0cmluZywgVGFzazxhbnk+PigpO1xuXG4gIGNvbnN0cnVjdG9yKGxpbWl0ID0gNCkge1xuICAgIHRoaXMubGltaXQgPSBsaW1pdDtcbiAgfVxuXG4gIC8qKiBFbnF1ZXVlLCBvciBqb2luIGFuIGlkZW50aWNhbCBpbi1mbGlnaHQgdGFzayByYXRoZXIgdGhhbiBwYXlpbmcgdHdpY2UuICovXG4gIHB1c2g8VD4oa2V5OiBzdHJpbmcsIHJ1bjogKHNpZ25hbDogQWJvcnRTaWduYWwpID0+IFByb21pc2U8VD4pOiBQcm9taXNlPFQ+IHtcbiAgICBjb25zdCBleGlzdGluZyA9IHRoaXMucGVuZGluZy5maW5kKCh0KSA9PiB0LmtleSA9PT0ga2V5KTtcbiAgICBpZiAoZXhpc3RpbmcpIHJldHVybiBuZXcgUHJvbWlzZTxUPigocmVzLCByZWopID0+IHtcbiAgICAgIGNvbnN0IG9yaWdpbmFsID0gZXhpc3RpbmcucmVzb2x2ZSwgb3JpZ2luYWxSZWogPSBleGlzdGluZy5yZWplY3Q7XG4gICAgICBleGlzdGluZy5yZXNvbHZlID0gKHYpID0+IHsgb3JpZ2luYWwodik7IHJlcyh2IGFzIFQpOyB9O1xuICAgICAgZXhpc3RpbmcucmVqZWN0ID0gKGUpID0+IHsgb3JpZ2luYWxSZWooZSk7IHJlaihlKTsgfTtcbiAgICB9KTtcblxuICAgIHJldHVybiBuZXcgUHJvbWlzZTxUPigocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgICBjb25zdCBjb250cm9sbGVyID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICAgICAgdGhpcy5wZW5kaW5nLnB1c2goeyBrZXksIHJ1biwgcmVzb2x2ZSwgcmVqZWN0LCBjb250cm9sbGVyIH0gYXMgVGFzazxhbnk+KTtcbiAgICAgIHRoaXMuZHJhaW4oKTtcbiAgICB9KTtcbiAgfVxuXG4gIC8qKiBEcm9wIGEgcXVldWVkIHRhc2suIEluLWZsaWdodCB0YXNrcyBhcmUgYWJvcnRlZCB0b28uICovXG4gIGNhbmNlbChrZXk6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IGkgPSB0aGlzLnBlbmRpbmcuZmluZEluZGV4KCh0KSA9PiB0LmtleSA9PT0ga2V5KTtcbiAgICBpZiAoaSA+IC0xKSB7XG4gICAgICBjb25zdCBbdF0gPSB0aGlzLnBlbmRpbmcuc3BsaWNlKGksIDEpO1xuICAgICAgdD8ucmVqZWN0KG5ldyBET01FeGNlcHRpb24oJ2NhbmNlbGxlZCcsICdBYm9ydEVycm9yJykpO1xuICAgIH1cbiAgICBjb25zdCBsaXZlID0gdGhpcy5hY3RpdmUuZ2V0KGtleSk7XG4gICAgaWYgKGxpdmUpIGxpdmUuY29udHJvbGxlci5hYm9ydCgpO1xuICB9XG5cbiAgY2FuY2VsQWxsKCk6IHZvaWQge1xuICAgIGZvciAoY29uc3QgdCBvZiB0aGlzLnBlbmRpbmcuc3BsaWNlKDApKSB0LnJlamVjdChuZXcgRE9NRXhjZXB0aW9uKCdjYW5jZWxsZWQnLCAnQWJvcnRFcnJvcicpKTtcbiAgICBmb3IgKGNvbnN0IHQgb2YgdGhpcy5hY3RpdmUudmFsdWVzKCkpIHQuY29udHJvbGxlci5hYm9ydCgpO1xuICB9XG5cbiAgZ2V0IHNpemUoKTogbnVtYmVyIHtcbiAgICByZXR1cm4gdGhpcy5wZW5kaW5nLmxlbmd0aCArIHRoaXMuYWN0aXZlLnNpemU7XG4gIH1cblxuICBwcml2YXRlIGRyYWluKCk6IHZvaWQge1xuICAgIHdoaWxlICh0aGlzLmFjdGl2ZS5zaXplIDwgdGhpcy5saW1pdCAmJiB0aGlzLnBlbmRpbmcubGVuZ3RoKSB7XG4gICAgICBjb25zdCB0YXNrID0gdGhpcy5wZW5kaW5nLnBvcCgpOyAvLyBMSUZPOiBuZXdlc3QtdmlzaWJsZSBmaXJzdFxuICAgICAgaWYgKCF0YXNrKSBicmVhaztcbiAgICAgIHRoaXMuYWN0aXZlLnNldCh0YXNrLmtleSwgdGFzayk7XG4gICAgICB0YXNrLnJ1bih0YXNrLmNvbnRyb2xsZXIuc2lnbmFsKVxuICAgICAgICAudGhlbih0YXNrLnJlc29sdmUsIHRhc2sucmVqZWN0KVxuICAgICAgICAuZmluYWxseSgoKSA9PiB7XG4gICAgICAgICAgdGhpcy5hY3RpdmUuZGVsZXRlKHRhc2sua2V5KTtcbiAgICAgICAgICB0aGlzLmRyYWluKCk7XG4gICAgICAgIH0pO1xuICAgIH1cbiAgfVxufVxuXG4vKiogU2xlZXAgdGhhdCByZWplY3RzIHByb21wdGx5IGlmIHRoZSBjYWxsZXIgYWJvcnRzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGRlbGF5KG1zOiBudW1iZXIsIHNpZ25hbD86IEFib3J0U2lnbmFsKTogUHJvbWlzZTx2b2lkPiB7XG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgaWYgKHNpZ25hbD8uYWJvcnRlZCkgcmV0dXJuIHJlamVjdChuZXcgRE9NRXhjZXB0aW9uKCdhYm9ydGVkJywgJ0Fib3J0RXJyb3InKSk7XG4gICAgY29uc3QgaWQgPSBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKTtcbiAgICBzaWduYWw/LmFkZEV2ZW50TGlzdGVuZXIoJ2Fib3J0JywgKCkgPT4ge1xuICAgICAgY2xlYXJUaW1lb3V0KGlkKTtcbiAgICAgIHJlamVjdChuZXcgRE9NRXhjZXB0aW9uKCdhYm9ydGVkJywgJ0Fib3J0RXJyb3InKSk7XG4gICAgfSwgeyBvbmNlOiB0cnVlIH0pO1xuICB9KTtcbn1cblxuLyoqXG4gKiBSZXRyeSB3aXRoIGV4cG9uZW50aWFsIGJhY2tvZmYgcGx1cyBqaXR0ZXIuIEppdHRlciBtYXR0ZXJzOiB3aXRob3V0IGl0LCBhXG4gKiBzY3JlZW5mdWwgb2YgY2FyZHMgdGhhdCBhbGwgaGl0IGEgNDI5IHRvZ2V0aGVyIHdvdWxkIHJldHJ5IGluIGxvY2tzdGVwIGFuZFxuICogdHJpcCB0aGUgbGltaXQgYWdhaW4uXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB3aXRoUmV0cnk8VD4oXG4gIGZuOiAoc2lnbmFsOiBBYm9ydFNpZ25hbCkgPT4gUHJvbWlzZTxUPixcbiAgb3B0czogeyBhdHRlbXB0cz86IG51bWJlcjsgYmFzZU1zPzogbnVtYmVyOyBzaWduYWw6IEFib3J0U2lnbmFsOyByZXRyeWFibGU6IChlOiB1bmtub3duKSA9PiBib29sZWFuIH0sXG4pOiBQcm9taXNlPFQ+IHtcbiAgY29uc3QgYXR0ZW1wdHMgPSBvcHRzLmF0dGVtcHRzID8/IDM7XG4gIGNvbnN0IGJhc2UgPSBvcHRzLmJhc2VNcyA/PyA2MDA7XG4gIGxldCBsYXN0RXJyOiB1bmtub3duO1xuXG4gIGZvciAobGV0IGkgPSAwOyBpIDwgYXR0ZW1wdHM7IGkrKykge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gYXdhaXQgZm4ob3B0cy5zaWduYWwpO1xuICAgIH0gY2F0Y2ggKGUpIHtcbiAgICAgIGxhc3RFcnIgPSBlO1xuICAgICAgaWYgKGUgaW5zdGFuY2VvZiBET01FeGNlcHRpb24gJiYgZS5uYW1lID09PSAnQWJvcnRFcnJvcicpIHRocm93IGU7XG4gICAgICBpZiAoIW9wdHMucmV0cnlhYmxlKGUpIHx8IGkgPT09IGF0dGVtcHRzIC0gMSkgdGhyb3cgZTtcbiAgICAgIGNvbnN0IHdhaXQgPSBiYXNlICogMiAqKiBpICsgTWF0aC5yYW5kb20oKSAqIGJhc2U7XG4gICAgICBhd2FpdCBkZWxheSh3YWl0LCBvcHRzLnNpZ25hbCk7XG4gICAgfVxuICB9XG4gIHRocm93IGxhc3RFcnI7XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBKb2JDYXJkLCBQcm9maWxlIH0gZnJvbSAnLi90eXBlcy50cyc7XG5pbXBvcnQgeyBGSVRfTUFYIH0gZnJvbSAnLi92ZXJkaWN0LnRzJztcblxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG4vLyBBIHB1cmVseSBsb2NhbCwgbm8tbmV0d29yayBlc3RpbWF0ZSBvZiBmaXQ6IHRva2VuIG92ZXJsYXAgYmV0d2VlbiB0aGVcbi8vIGNhbmRpZGF0ZSdzIHNraWxscyBhbmQgdGhlIGpvYidzIHNraWxsIHRhZ3MsIHBsdXMgYW4gZXhwZXJpZW5jZS1yYW5nZSBjaGVja1xuLy8gYW5kIGEgcnVsZS1iYXNlZCBjb25zdHJhaW50IGNoZWNrLlxuLy9cbi8vIEl0IGhhcyB0d28gam9iczpcbi8vICAgMS4gT2ZmbGluZSBtb2RlIGluIHRoZSBleHRlbnNpb24gLSBzZWUgdGhlIFVJIGFuZCB0aGUgc2hhcGUgb2YgdGhlIG91dHB1dFxuLy8gICAgICBiZWZvcmUgc3BlbmRpbmcgYW55dGhpbmcgb24gYW4gQVBJIGtleS5cbi8vICAgMi4gQSBCQVNFTElORSBkdXJpbmcgY2FsaWJyYXRpb24uIElmIEpldiBjYW5ub3QgYmVhdCBrZXl3b3JkIG92ZXJsYXAgb25cbi8vICAgICAgeW91ciBvd24gaGFuZC1sYWJlbGxlZCBjYXJkcywgaXQgaXMgbm90IHdvcnRoIHBheWluZyBmb3IsIGFuZCB5b3Vcbi8vICAgICAgc2hvdWxkIGtub3cgdGhhdCByYXRoZXIgdGhhbiBhc3N1bWUgb3RoZXJ3aXNlLlxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbi8qKiBTcGxpdCBhIHNraWxsIG5hbWUgaW50byBjb21wYXJhYmxlIHRva2Vucy4gXCJEamFuZ28gUmVzdCBBUElcIiAtPiBkamFuZ28sIHJlc3QsIGFwaSAqL1xuZnVuY3Rpb24gdG9rZW5zKHM6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgcmV0dXJuIHNcbiAgICAudG9Mb3dlckNhc2UoKVxuICAgIC5yZXBsYWNlKC9bXmEtejAtOSsjLlxccy1dL2csICcgJylcbiAgICAuc3BsaXQoL1tcXHNcXC0vXSsvKVxuICAgIC5tYXAoKHQpID0+IHQucmVwbGFjZSgvXlxcLit8XFwuKyQvZywgJycpKVxuICAgIC5maWx0ZXIoKHQpID0+IHQubGVuZ3RoID4gMSAmJiAhU1RPUC5oYXModCkpO1xufVxuXG5jb25zdCBTVE9QID0gbmV3IFNldChbXG4gICdhbmQnLCAndGhlJywgJ2ZvcicsICd3aXRoJywgJ2RldmVsb3BtZW50JywgJ2RldmVsb3BlcicsICdlbmdpbmVlcicsICdlbmdpbmVlcmluZycsXG4gICdzZW5pb3InLCAnanVuaW9yJywgJ2xlYWQnLCAneWVhcnMnLCAnZXhwZXJpZW5jZScsICdza2lsbHMnLCAnZnJhbWV3b3JrJywgJ2ZyYW1ld29ya3MnLFxuICAndG9vbHMnLCAnYmFzaWNzJywgJ3Rlc3RpbmcnLCAnc29mdHdhcmUnLFxuXSk7XG5cbi8qKiBDb21tb24gc3BlbGxpbmdzIHRoYXQgc2hvdWxkIG1hdGNoIGVhY2ggb3RoZXIuICovXG5jb25zdCBBTElBUzogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHtcbiAganM6ICdqYXZhc2NyaXB0JywgdHM6ICd0eXBlc2NyaXB0Jywgbm9kZTogJ25vZGVqcycsIHB5OiAncHl0aG9uJyxcbiAgcG9zdGdyZXM6ICdwb3N0Z3Jlc3FsJywgazhzOiAna3ViZXJuZXRlcycsIGdoYTogJ2FjdGlvbnMnLFxuICByZXN0OiAnYXBpJywgcmVzdGZ1bDogJ2FwaScsIHB5dGVzdDogJ3B5dGhvbicsIGNpY2Q6ICdjaScsXG59O1xuXG5mdW5jdGlvbiBub3JtYWxpc2UobGlzdDogc3RyaW5nW10pOiBTZXQ8c3RyaW5nPiB7XG4gIGNvbnN0IG91dCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBmb3IgKGNvbnN0IGl0ZW0gb2YgbGlzdCkge1xuICAgIGZvciAoY29uc3QgdCBvZiB0b2tlbnMoaXRlbSkpIG91dC5hZGQoQUxJQVNbdF0gPz8gdCk7XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBIZXVyaXN0aWNSZXN1bHQge1xuICAvKiogMC4uRklUX01BWCwgZGlyZWN0bHkgY29tcGFyYWJsZSB3aXRoIEpldidzIGBmaXRgIHNjb3JlLiAqL1xuICBmaXRTY29yZTogbnVtYmVyO1xuICAvKiogMC4uMSwgY29tcGFyYWJsZSB3aXRoIEpldidzIGBkZWFsYnJlYWtlcmAgcHJvYmFiaWxpdHkuICovXG4gIGRlYWxicmVha2VyUHJvYjogbnVtYmVyO1xuICBzZW5pb3JpdHk6ICd1bmRlcicgfCAnbWF0Y2gnIHwgJ292ZXInO1xuICBtYXRjaGVkOiBzdHJpbmdbXTtcbiAgbWlzc2luZzogc3RyaW5nW107XG59XG5cbi8qKlxuICogU2NvcmUgYSBjYXJkIGFnYWluc3QgYSBwcm9maWxlIHdpdGggbm8gbmV0d29yayBjYWxsLlxuICpcbiAqIFJ1c3R5IHNraWxscyBjb3VudCBoYWxmOiBrbm93aW5nIFNlbGVuaXVtIGZpdmUgeWVhcnMgYWdvIGlzIG5vdCB0aGUgc2FtZSBhc1xuICogdXNpbmcgUGxheXdyaWdodCB0aGlzIHdlZWssIGFuZCB0aGUgc2NvcmVyIHNob3VsZCBub3QgcHJldGVuZCBvdGhlcndpc2UuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBoZXVyaXN0aWNTY29yZShqb2I6IEpvYkNhcmQsIHByb2ZpbGU6IFByb2ZpbGUpOiBIZXVyaXN0aWNSZXN1bHQge1xuICBjb25zdCBzdHJvbmcgPSBub3JtYWxpc2UocHJvZmlsZS5za2lsbHNTdHJvbmcpO1xuICBjb25zdCBydXN0eSA9IG5vcm1hbGlzZShwcm9maWxlLnNraWxsc1J1c3R5KTtcbiAgY29uc3QgcmVxdWlyZWQgPSBqb2Iuc2tpbGxUYWdzLmxlbmd0aFxuICAgID8gam9iLnNraWxsVGFnc1xuICAgIDogLy8gTm8gdGFncyBvbiB0aGUgY2FyZDogZmFsbCBiYWNrIHRvIHRoZSB0aXRsZSwgd2hpY2ggaXMgd2VhayBidXQgYmV0dGVyIHRoYW4gbm90aGluZy5cbiAgICAgIFtqb2IudGl0bGVdO1xuXG4gIGxldCBjcmVkaXQgPSAwO1xuICBjb25zdCBtYXRjaGVkOiBzdHJpbmdbXSA9IFtdO1xuICBjb25zdCBtaXNzaW5nOiBzdHJpbmdbXSA9IFtdO1xuXG4gIGZvciAoY29uc3QgdGFnIG9mIHJlcXVpcmVkKSB7XG4gICAgY29uc3QgdGFnVG9rZW5zID0gbm9ybWFsaXNlKFt0YWddKTtcbiAgICBpZiAodGFnVG9rZW5zLnNpemUgPT09IDApIGNvbnRpbnVlO1xuICAgIGNvbnN0IGhpdHNTdHJvbmcgPSBbLi4udGFnVG9rZW5zXS5zb21lKCh0KSA9PiBzdHJvbmcuaGFzKHQpKTtcbiAgICBjb25zdCBoaXRzUnVzdHkgPSBbLi4udGFnVG9rZW5zXS5zb21lKCh0KSA9PiBydXN0eS5oYXModCkpO1xuXG4gICAgaWYgKGhpdHNTdHJvbmcpIHsgY3JlZGl0ICs9IDE7IG1hdGNoZWQucHVzaCh0YWcpOyB9XG4gICAgZWxzZSBpZiAoaGl0c1J1c3R5KSB7IGNyZWRpdCArPSAwLjU7IG1hdGNoZWQucHVzaChgJHt0YWd9IChydXN0eSlgKTsgfVxuICAgIGVsc2UgbWlzc2luZy5wdXNoKHRhZyk7XG4gIH1cblxuICBjb25zdCBkZW5vbSA9IG1hdGNoZWQubGVuZ3RoICsgbWlzc2luZy5sZW5ndGg7XG4gIGNvbnN0IHJhdGlvID0gZGVub20gPiAwID8gY3JlZGl0IC8gZGVub20gOiAwO1xuXG4gIC8vIC0tLSBzZW5pb3JpdHkgLS0tXG4gIGxldCBzZW5pb3JpdHk6IEhldXJpc3RpY1Jlc3VsdFsnc2VuaW9yaXR5J10gPSAnbWF0Y2gnO1xuICBjb25zdCB5ZWFycyA9IHByb2ZpbGUueWVhcnNFeHBlcmllbmNlO1xuICBjb25zdCByZXEgPSBqb2IuZXhwZXJpZW5jZVllYXJzO1xuICBpZiAoeWVhcnMgIT0gbnVsbCAmJiByZXEpIHtcbiAgICBpZiAocmVxLm1pbiAhPSBudWxsICYmIHllYXJzIDwgcmVxLm1pbikgc2VuaW9yaXR5ID0gJ3VuZGVyJztcbiAgICBlbHNlIGlmIChyZXEubWF4ICE9IG51bGwgJiYgeWVhcnMgPiByZXEubWF4ICsgMykgc2VuaW9yaXR5ID0gJ292ZXInO1xuICB9XG5cbiAgLy8gLS0tIGhhcmQgY29uc3RyYWludHMgLS0tXG4gIGNvbnN0IGMgPSBwcm9maWxlLmhhcmRDb25zdHJhaW50cztcbiAgbGV0IGRlYWxicmVha2VyUHJvYiA9IDA7XG5cbiAgaWYgKGMubG9jYXRpb25zQWxsb3dlZC5sZW5ndGggJiYgam9iLmxvY2F0aW9ucy5sZW5ndGgpIHtcbiAgICBjb25zdCBhbGxvd2VkID0gYy5sb2NhdGlvbnNBbGxvd2VkLm1hcCgobCkgPT4gbC50b0xvd2VyQ2FzZSgpKTtcbiAgICBjb25zdCByZW1vdGVPayA9IGFsbG93ZWQuaW5jbHVkZXMoJ3JlbW90ZScpO1xuICAgIGNvbnN0IGxvY09rID1cbiAgICAgIChyZW1vdGVPayAmJiBqb2Iud29ya01vZGUgPT09ICdSZW1vdGUnKSB8fFxuICAgICAgam9iLmxvY2F0aW9ucy5zb21lKChsKSA9PiBhbGxvd2VkLnNvbWUoKGEpID0+IGwudG9Mb3dlckNhc2UoKS5pbmNsdWRlcyhhKSB8fCBhLmluY2x1ZGVzKGwudG9Mb3dlckNhc2UoKSkpKTtcbiAgICBpZiAoIWxvY09rICYmICFjLnJlbG9jYXRpb24pIGRlYWxicmVha2VyUHJvYiA9IE1hdGgubWF4KGRlYWxicmVha2VyUHJvYiwgMC45KTtcbiAgfVxuXG4gIC8vIE9ubHkgYSBESVNDTE9TRUQgc2FsYXJ5IGJlbG93IHRoZSBmbG9vciBjb3VudHMuIFwiTm90IGRpc2Nsb3NlZFwiIGlzIG5vdCBhXG4gIC8vIHZpb2xhdGlvbiAtIG1vc3QgSW5kaWFuIGxpc3RpbmdzIG9taXQgaXQsIGFuZCB0cmVhdGluZyBzaWxlbmNlIGFzIGFcbiAgLy8gdmlvbGF0aW9uIHdvdWxkIHR1cm4gdGhlIHdob2xlIHBhZ2UgcmVkLlxuICBpZiAoYy5taW5TYWxhcnlMcGEgIT0gbnVsbCAmJiBqb2Iuc2FsYXJ5THBhPy5tYXggIT0gbnVsbCAmJiBqb2Iuc2FsYXJ5THBhLm1heCA8IGMubWluU2FsYXJ5THBhKSB7XG4gICAgZGVhbGJyZWFrZXJQcm9iID0gTWF0aC5tYXgoZGVhbGJyZWFrZXJQcm9iLCAwLjg1KTtcbiAgfVxuXG4gIGlmIChjLmV4Y2x1ZGVkUm9sZVR5cGVzLmxlbmd0aCkge1xuICAgIGNvbnN0IGhheXN0YWNrID0gYCR7am9iLnRpdGxlfSAke2pvYi5za2lsbFRhZ3Muam9pbignICcpfSAke2pvYi50ZWFzZXIgPz8gJyd9YC50b0xvd2VyQ2FzZSgpO1xuICAgIGlmIChjLmV4Y2x1ZGVkUm9sZVR5cGVzLnNvbWUoKHIpID0+IGhheXN0YWNrLmluY2x1ZGVzKHIudG9Mb3dlckNhc2UoKSkpKSB7XG4gICAgICBkZWFsYnJlYWtlclByb2IgPSBNYXRoLm1heChkZWFsYnJlYWtlclByb2IsIDAuNyk7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBmaXRTY29yZTogTWF0aC5yb3VuZChyYXRpbyAqIEZJVF9NQVggKiAxMDApIC8gMTAwLFxuICAgIGRlYWxicmVha2VyUHJvYixcbiAgICBzZW5pb3JpdHksXG4gICAgbWF0Y2hlZCxcbiAgICBtaXNzaW5nLFxuICB9O1xufVxuIiwgIi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuLy8gSm9iIGRhdGEgc2NyYXBlZCBmcm9tIE5hdWtyaSdzIG93biByZW5kZXJlZCBET00uXG4vLyBOb3RoaW5nIGhlcmUgY29tZXMgZnJvbSBOYXVrcmkncyBqb2JhcGkgZW5kcG9pbnRzOiB0aG9zZSBhcmUgcmVDQVBUQ0hBLWdhdGVkXG4vLyBhbmQgcmVwbGF5aW5nIHRoZW0gaXMgYm90aCBvZmYtbGltaXRzIGFuZCBicml0dGxlLiBTZWUgUExBTi5tZCBcdTAwQTcxLjIuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuZXhwb3J0IHR5cGUgUmFuZ2UgPSB7IG1pbjogbnVtYmVyIHwgbnVsbDsgbWF4OiBudW1iZXIgfCBudWxsIH07XG5cbi8qKiBUaWVyIDEgcGF5bG9hZDogZXZlcnl0aGluZyByZWFkYWJsZSBmcm9tIGEgc2VhcmNoLXJlc3VsdCBjYXJkLiAqL1xuZXhwb3J0IGludGVyZmFjZSBKb2JDYXJkIHtcbiAgam9iSWQ6IHN0cmluZztcbiAgdGl0bGU6IHN0cmluZztcbiAgdXJsOiBzdHJpbmc7XG4gIGNvbXBhbnk6IHN0cmluZztcbiAgLyoqIFNldCB3aGVuIHRoZSBsaXN0ZXIgaXMgYSBzdGFmZmluZyBmaXJtIHJhdGhlciB0aGFuIHRoZSBlbXBsb3llci4gKi9cbiAgcG9zdGVkQnk6IHN0cmluZyB8IG51bGw7XG4gIGNvbXBhbnlSYXRpbmc6IG51bWJlciB8IG51bGw7XG4gIHJldmlld0NvdW50OiBudW1iZXIgfCBudWxsO1xuICBleHBlcmllbmNlVGV4dDogc3RyaW5nIHwgbnVsbDtcbiAgZXhwZXJpZW5jZVllYXJzOiBSYW5nZSB8IG51bGw7XG4gIHNhbGFyeVRleHQ6IHN0cmluZyB8IG51bGw7XG4gIHNhbGFyeUxwYTogUmFuZ2UgfCBudWxsO1xuICB3b3JrTW9kZTogJ1JlbW90ZScgfCAnSHlicmlkJyB8ICdPbi1zaXRlJyB8IG51bGw7XG4gIGxvY2F0aW9uczogc3RyaW5nW107XG4gIHNraWxsVGFnczogc3RyaW5nW107XG4gIC8qKiBOYXVrcmkgdHJ1bmNhdGVzIHRoaXMgdG8gfjE1MCBjaGFycyBvbiB0aGUgY2FyZC4gTm90IHRoZSBmdWxsIEpELiAqL1xuICB0ZWFzZXI6IHN0cmluZyB8IG51bGw7XG4gIHBvc3RlZEFnbzogc3RyaW5nIHwgbnVsbDtcbn1cblxuLyoqIFRpZXIgMiBwYXlsb2FkOiB0aGUgZnVsbCBKRCwgcmVhZGFibGUgb25seSBmcm9tIGEgcmVuZGVyZWQgZGV0YWlsIHBhZ2UuICovXG5leHBvcnQgaW50ZXJmYWNlIEpvYkRldGFpbCB7XG4gIGpvYklkOiBzdHJpbmc7XG4gIHVybDogc3RyaW5nO1xuICB0aXRsZTogc3RyaW5nIHwgbnVsbDtcbiAgY29tcGFueTogc3RyaW5nIHwgbnVsbDtcbiAgZXhwZXJpZW5jZVRleHQ6IHN0cmluZyB8IG51bGw7XG4gIHNhbGFyeVRleHQ6IHN0cmluZyB8IG51bGw7XG4gIGxvY2F0aW9uVGV4dDogc3RyaW5nIHwgbnVsbDtcbiAgLyoqIEZ1bGwgam9iIGRlc2NyaXB0aW9uIHRleHQuIH44ayBjaGFycyBpbiBwcmFjdGljZS4gKi9cbiAgZGVzY3JpcHRpb246IHN0cmluZztcbiAga2V5U2tpbGxzOiBzdHJpbmdbXTtcbiAgLyoqIFwiUm9sZVwiLCBcIkluZHVzdHJ5IFR5cGVcIiwgXCJEZXBhcnRtZW50XCIsIFwiRW1wbG95bWVudCBUeXBlXCIsIFwiUm9sZSBDYXRlZ29yeVwiICovXG4gIG1ldGE6IFJlY29yZDxzdHJpbmcsIHN0cmluZz47XG59XG5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuLy8gQ2FuZGlkYXRlIHByb2ZpbGUuIEF1dGhvcmVkIGFzIE1hcmtkb3duLCBwYXJzZWQgb25jZSBpbnRvIHRoaXMgc2hhcGUuXG4vLyBLZXB0IGRlbGliZXJhdGVseSBzbWFsbDogaXQgaXMgcmVzZW50IG9uIGV2ZXJ5IEpldiBjYWxsLCBhbmQgVHlwZVNhZmUgd2FyblxuLy8gdGhhdCBhY2N1cmFjeSBkZWdyYWRlcyB3aGVuIHRoZSBzdGF0ZSBjYXJyaWVzIGlycmVsZXZhbnQgZGV0YWlsLlxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmV4cG9ydCBpbnRlcmZhY2UgSGFyZENvbnN0cmFpbnRzIHtcbiAgbG9jYXRpb25zQWxsb3dlZDogc3RyaW5nW107XG4gIHJlbG9jYXRpb246IGJvb2xlYW47XG4gIG1pblNhbGFyeUxwYTogbnVtYmVyIHwgbnVsbDtcbiAgZXhjbHVkZWRSb2xlVHlwZXM6IHN0cmluZ1tdO1xuICBub05pZ2h0U2hpZnQ6IGJvb2xlYW47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgUHJvZmlsZSB7XG4gIHllYXJzRXhwZXJpZW5jZTogbnVtYmVyIHwgbnVsbDtcbiAgY3VycmVudFRpdGxlOiBzdHJpbmcgfCBudWxsO1xuICBiYXNlTG9jYXRpb246IHN0cmluZyB8IG51bGw7XG4gIHNraWxsc1N0cm9uZzogc3RyaW5nW107XG4gIHNraWxsc1J1c3R5OiBzdHJpbmdbXTtcbiAgaGFyZENvbnN0cmFpbnRzOiBIYXJkQ29uc3RyYWludHM7XG4gIHRhcmdldFJvbGVzOiBzdHJpbmdbXTtcbiAgY29tcGFueVByZWZlcmVuY2U6IHN0cmluZyB8IG51bGw7XG59XG5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuLy8gSmV2IGRlY2lzaW9uIG1vZGVsICh0eXBlc2FmZS9qZXYtKikgdmlhIE9wZW5Sb3V0ZXIncyBEZWNpc2lvbnMgQVBJLlxuLy8gUE9TVCBodHRwczovL29wZW5yb3V0ZXIuYWkvYXBpL2FscGhhL2RlY2lzaW9uc1xuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmV4cG9ydCB0eXBlIEpldlF1ZXN0aW9uID1cbiAgfCB7IHR5cGU6ICdzY29yZSc7IGluc3RydWN0aW9uczogc3RyaW5nOyBjcml0ZXJpYTogc3RyaW5nW10gfVxuICB8IHsgdHlwZTogJ2Nob2ljZSc7IGluc3RydWN0aW9uczogc3RyaW5nOyBjcml0ZXJpYTogUmVjb3JkPHN0cmluZywgc3RyaW5nPiB9XG4gIHwgeyB0eXBlOiAnbm91bCc7IGluc3RydWN0aW9uczogc3RyaW5nOyBjcml0ZXJpYTogeyB0cnVlOiBzdHJpbmc7IGZhbHNlOiBzdHJpbmcgfSB9O1xuXG5leHBvcnQgaW50ZXJmYWNlIEpldlJlcXVlc3Qge1xuICBtb2RlbDogc3RyaW5nO1xuICBzdGF0ZTogdW5rbm93bjtcbiAgcXVlc3Rpb25zOiBSZWNvcmQ8c3RyaW5nLCBKZXZRdWVzdGlvbj47XG4gIHNlc3Npb25faWQ/OiBzdHJpbmc7XG4gIHVzZXI/OiBzdHJpbmc7XG59XG5cbmV4cG9ydCB0eXBlIEpldkFuc3dlciA9XG4gIHwgeyB0eXBlOiAnc2NvcmUnOyBzY29yZTogbnVtYmVyOyBwcm9iYWJpbGl0aWVzOiBSZWNvcmQ8c3RyaW5nLCBudW1iZXI+OyBsZWdlbmQ/OiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+OyBjb25maWRlbmNlPzogbnVtYmVyIH1cbiAgfCB7IHR5cGU6ICdjaG9pY2UnOyBjaG9pY2U6IHN0cmluZzsgcHJvYmFiaWxpdGllczogUmVjb3JkPHN0cmluZywgbnVtYmVyPjsgY29uZmlkZW5jZT86IG51bWJlciB9XG4gIHwgeyB0eXBlOiAnbm91bCc7IG5vdWw6IG51bWJlcjsgY29uZmlkZW5jZT86IG51bWJlciB9XG4gIHwgeyB0eXBlOiAncmVmdXNhbCcgfTtcblxuZXhwb3J0IGludGVyZmFjZSBKZXZVc2FnZSB7XG4gIGlucHV0X3Rva2VuczogbnVtYmVyO1xuICBvdXRwdXRfdG9rZW5zOiBudW1iZXI7XG4gIGNvc3Q/OiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgSmV2UmVzcG9uc2Uge1xuICBpZD86IHN0cmluZztcbiAgbW9kZWw/OiBzdHJpbmc7XG4gIHByb3ZpZGVyPzogc3RyaW5nO1xuICBhbnN3ZXJzOiBSZWNvcmQ8c3RyaW5nLCBKZXZBbnN3ZXI+O1xuICB1c2FnZTogSmV2VXNhZ2U7XG59XG5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuLy8gVmVyZGljdHNcbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5leHBvcnQgdHlwZSBDb2xvdXIgPSAnZ3JlZW4nIHwgJ29yYW5nZScgfCAncmVkJyB8ICdncmV5JztcblxuZXhwb3J0IGludGVyZmFjZSBWZXJkaWN0IHtcbiAgam9iSWQ6IHN0cmluZztcbiAgY29sb3VyOiBDb2xvdXI7XG4gIC8qKiAwLi4zIG9uIHRoZSBmaXQgc2NhbGUsIG9yIG51bGwgd2hlbiBKZXYgcmVmdXNlZCAvIHdhcyB1bmF2YWlsYWJsZS4gKi9cbiAgZml0U2NvcmU6IG51bWJlciB8IG51bGw7XG4gIGNvbmZpZGVuY2U6IG51bWJlciB8IG51bGw7XG4gIHNlbmlvcml0eTogJ3VuZGVyJyB8ICdtYXRjaCcgfCAnb3ZlcicgfCBudWxsO1xuICBkZWFsYnJlYWtlclByb2I6IG51bWJlciB8IG51bGw7XG4gIC8qKiBTaG9ydCBtYWNoaW5lLWJ1aWx0IGV4cGxhbmF0aW9uIG9mIHdoeSB0aGlzIGNvbG91ciwgZm9yIHRoZSBiYWRnZSB0b29sdGlwLiAqL1xuICByZWFzb246IHN0cmluZztcbiAgLyoqIEVwb2NoIG1zLiAqL1xuICBzY29yZWRBdDogbnVtYmVyO1xuICAvKiogSGFzaCBvZiB0aGUgcHJvZmlsZSB0aGlzIHdhcyBzY29yZWQgYWdhaW5zdDsgcGFydCBvZiB0aGUgY2FjaGUga2V5LiAqL1xuICBwcm9maWxlVmVyc2lvbjogc3RyaW5nO1xuICBtb2RlbD86IHN0cmluZztcbiAgY29zdFVzZD86IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBEZWVwQW5hbHlzaXMge1xuICBqb2JJZDogc3RyaW5nO1xuICB2ZXJkaWN0TGluZTogc3RyaW5nO1xuICBtYXRjaGVkU2tpbGxzOiBzdHJpbmdbXTtcbiAgbWlzc2luZ1NraWxsczogc3RyaW5nW107XG4gIHNlbmlvcml0eVJlYWQ6IHN0cmluZztcbiAgZW1waGFzaXNlOiBzdHJpbmdbXTtcbiAgY292ZXJMaW5lOiBzdHJpbmc7XG4gIHJhdz86IHN0cmluZztcbiAgYW5hbHlzZWRBdDogbnVtYmVyO1xuICBwcm9maWxlVmVyc2lvbjogc3RyaW5nO1xuICBjb3N0VXNkPzogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFRocmVzaG9sZHMge1xuICBncmVlbjogbnVtYmVyOyAgICAgICAgLy8gZml0U2NvcmUgYXQgb3IgYWJvdmUgdGhpcyAtPiBncmVlblxuICBvcmFuZ2U6IG51bWJlcjsgICAgICAgLy8gZml0U2NvcmUgYXQgb3IgYWJvdmUgdGhpcyAtPiBvcmFuZ2VcbiAgbWluQ29uZmlkZW5jZTogbnVtYmVyOy8vIGJlbG93IHRoaXMgLT4gZ3JleVxuICBkZWFsYnJlYWtlcjogbnVtYmVyOyAgLy8gbm91bCBhYm92ZSB0aGlzIC0+IHJlZFxufVxuXG5leHBvcnQgY29uc3QgREVGQVVMVF9USFJFU0hPTERTOiBUaHJlc2hvbGRzID0ge1xuICBncmVlbjogMi4yLFxuICBvcmFuZ2U6IDEuMixcbiAgbWluQ29uZmlkZW5jZTogMC40NSxcbiAgZGVhbGJyZWFrZXI6IDAuNixcbn07XG5cbmV4cG9ydCBpbnRlcmZhY2UgU2V0dGluZ3Mge1xuICBhcGlLZXk6IHN0cmluZztcbiAgamV2TW9kZWw6IHN0cmluZztcbiAgY2hhdE1vZGVsOiBzdHJpbmc7XG4gIHByb2ZpbGVNYXJrZG93bjogc3RyaW5nO1xuICBwcm9maWxlSnNvbjogUHJvZmlsZSB8IG51bGw7XG4gIHByb2ZpbGVWZXJzaW9uOiBzdHJpbmc7XG4gIHRocmVzaG9sZHM6IFRocmVzaG9sZHM7XG4gIGVuYWJsZWQ6IGJvb2xlYW47XG4gIC8qKiBEaW0gYW5kIHNocmluayByZWQgY2FyZHMgc28gdGhlIGV5ZSBza2lwcyB0aGVtLiAqL1xuICBmYWRlUmVkOiBib29sZWFuO1xuICBoaWRlUmVkOiBib29sZWFuO1xuICAvKipcbiAgICogU2NvcmUgbG9jYWxseSB3aXRoIGtleXdvcmQgb3ZlcmxhcCBpbnN0ZWFkIG9mIGNhbGxpbmcgSmV2LiBObyBBUEkga2V5XG4gICAqIG5lZWRlZCBhbmQgbm90aGluZyBpcyBzcGVudC4gVXNlZnVsIHRvIHByZXZpZXcgdGhlIFVJLCBhbmQgYXMgYSBiYXNlbGluZVxuICAgKiB0byBjaGVjayB3aGV0aGVyIEpldiBhY3R1YWxseSBlYXJucyBpdHMgY29zdCBvbiB5b3VyIG93biBsYWJlbHMuXG4gICAqL1xuICBvZmZsaW5lTW9kZTogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGNvbnN0IERFRkFVTFRfU0VUVElOR1M6IFNldHRpbmdzID0ge1xuICBhcGlLZXk6ICcnLFxuICBqZXZNb2RlbDogJ3R5cGVzYWZlL2pldi0xLjE0JyxcbiAgY2hhdE1vZGVsOiAnYW50aHJvcGljL2NsYXVkZS1zb25uZXQtNS01JyxcbiAgcHJvZmlsZU1hcmtkb3duOiAnJyxcbiAgcHJvZmlsZUpzb246IHtcInllYXJzRXhwZXJpZW5jZVwiOjcsXCJjdXJyZW50VGl0bGVcIjpcIlNlbmlvciBRQSBBdXRvbWF0aW9uIEVuZ2luZWVyXCIsXCJiYXNlTG9jYXRpb25cIjpcIlB1bmVcIixcInNraWxsc1N0cm9uZ1wiOltcIlBsYXl3cmlnaHRcIixcIlR5cGVTY3JpcHRcIixcIk5leHQuanNcIixcIlB5dGhvblwiLFwicHl0ZXN0XCIsXCJQb3N0Z3JlU1FMXCIsXCJEb2NrZXJcIixcIkdpdEh1YiBBY3Rpb25zXCJdLFwic2tpbGxzUnVzdHlcIjpbXCJTZWxlbml1bVwiLFwiSmF2YVwiLFwiSmVua2luc1wiLFwiQVdTXCJdLFwiaGFyZENvbnN0cmFpbnRzXCI6e1wibG9jYXRpb25zQWxsb3dlZFwiOltcIlB1bmVcIixcIlJlbW90ZVwiXSxcInJlbG9jYXRpb25cIjpmYWxzZSxcIm1pblNhbGFyeUxwYVwiOjI4LFwiZXhjbHVkZWRSb2xlVHlwZXNcIjpbXCJtYW51YWwgcWFcIixcInN1cHBvcnRcIixcImJwb1wiXSxcIm5vTmlnaHRTaGlmdFwiOnRydWV9LFwidGFyZ2V0Um9sZXNcIjpbXCJTREVUXCIsXCJRQSBBcmNoaXRlY3RcIixcIlBsYXRmb3JtIFFBXCJdLFwiY29tcGFueVByZWZlcmVuY2VcIjpcInByb2R1Y3Qgb3ZlciBzZXJ2aWNlc1wifSBhcyBQcm9maWxlLFxuICBwcm9maWxlVmVyc2lvbjogJ3Ntb2tlJyxcbiAgdGhyZXNob2xkczogREVGQVVMVF9USFJFU0hPTERTLFxuICBlbmFibGVkOiB0cnVlLFxuICBmYWRlUmVkOiB0cnVlLFxuICBoaWRlUmVkOiBmYWxzZSxcbiAgb2ZmbGluZU1vZGU6IHRydWUsXG59O1xuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIE1lc3NhZ2VzIGJldHdlZW4gY29udGVudCBzY3JpcHRzLCBwb3B1cC9vcHRpb25zIGFuZCB0aGUgc2VydmljZSB3b3JrZXIuXG4vLyBUaGUgQVBJIGtleSBuZXZlciBsZWF2ZXMgdGhlIHdvcmtlcjogY29udGVudCBzY3JpcHRzIHNoYXJlIGFuIG9yaWdpbiB3aXRoXG4vLyBuYXVrcmkuY29tIHBhZ2Ugc2NyaXB0cywgc28gdGhleSBtdXN0IG5ldmVyIGhvbGQgaXQuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuZXhwb3J0IHR5cGUgTXNnID1cbiAgfCB7IHR5cGU6ICdTQ09SRSc7IGpvYjogSm9iQ2FyZCB9XG4gIHwgeyB0eXBlOiAnU0NPUkVfQ0FOQ0VMJzsgam9iSWQ6IHN0cmluZyB9XG4gIHwgeyB0eXBlOiAnREVFUCc7IGpvYjogSm9iQ2FyZCB9XG4gIHwgeyB0eXBlOiAnREVUQUlMX1NDUkFQRUQnOyBkZXRhaWw6IEpvYkRldGFpbCB9XG4gIHwgeyB0eXBlOiAnUEFSU0VfUFJPRklMRSc7IG1hcmtkb3duOiBzdHJpbmcgfVxuICB8IHsgdHlwZTogJ0dFVF9TRVRUSU5HUycgfVxuICB8IHsgdHlwZTogJ0dFVF9TVEFUUycgfVxuICB8IHsgdHlwZTogJ1JFU0VUX0NBQ0hFJyB9XG4gIHwgeyB0eXBlOiAnR0VUX0NPUlBVUycgfVxuICB8IHsgdHlwZTogJ1NFVF9MQUJFTCc7IGpvYklkOiBzdHJpbmc7IGxhYmVsOiAnZ3JlZW4nIHwgJ29yYW5nZScgfCAncmVkJyB8IG51bGwgfVxuICB8IHsgdHlwZTogJ1JVTl9GSVQnIH1cbiAgfCB7IHR5cGU6ICdBUFBMWV9USFJFU0hPTERTJzsgdGhyZXNob2xkczogVGhyZXNob2xkcyB9XG4gIHwgeyB0eXBlOiAnQ0xFQVJfTEFCRUxTJyB9XG4gIHwgeyB0eXBlOiAnQ0xFQVJfQ09SUFVTJyB9O1xuXG5leHBvcnQgdHlwZSBNc2dSZXN1bHQ8VCBleHRlbmRzIE1zZ1sndHlwZSddPiA9XG4gIFQgZXh0ZW5kcyAnU0NPUkUnID8gVmVyZGljdCA6XG4gIFQgZXh0ZW5kcyAnREVFUCcgPyBEZWVwQW5hbHlzaXMgOlxuICBUIGV4dGVuZHMgJ1BBUlNFX1BST0ZJTEUnID8geyBwcm9maWxlOiBQcm9maWxlOyB2ZXJzaW9uOiBzdHJpbmcgfSA6XG4gIFQgZXh0ZW5kcyAnR0VUX1NFVFRJTkdTJyA/IFNldHRpbmdzIDpcbiAgVCBleHRlbmRzICdHRVRfU1RBVFMnID8gU3RhdHMgOlxuICB2b2lkO1xuXG5leHBvcnQgaW50ZXJmYWNlIFN0YXRzIHtcbiAgc2NvcmVkOiBudW1iZXI7XG4gIGNhY2hlSGl0czogbnVtYmVyO1xuICBlcnJvcnM6IG51bWJlcjtcbiAgdG90YWxDb3N0VXNkOiBudW1iZXI7XG4gIGJ5Q29sb3VyOiBSZWNvcmQ8Q29sb3VyLCBudW1iZXI+O1xufVxuIiwgImltcG9ydCB7XG4gIERFRkFVTFRfU0VUVElOR1MsIHR5cGUgQ29sb3VyLCB0eXBlIERlZXBBbmFseXNpcywgdHlwZSBKZXZBbnN3ZXIsIHR5cGUgSm9iQ2FyZCxcbiAgdHlwZSBTZXR0aW5ncywgdHlwZSBTdGF0cywgdHlwZSBWZXJkaWN0LFxufSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuaW1wb3J0IHR5cGUgeyBMYWJlbCB9IGZyb20gJy4uL3NoYXJlZC9jYWxpYnJhdGUudHMnO1xuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIFBlcnNpc3RlbmNlLiBUd28gc3RvcmVzLCBvbiBwdXJwb3NlOlxuLy8gICBjaHJvbWUuc3RvcmFnZS5sb2NhbCAtIHNldHRpbmdzIGFuZCBjb3VudGVycyAoc21hbGwsIHN5bmNocm9ub3VzLWlzaCBBUEkpXG4vLyAgIEluZGV4ZWREQiAgICAgICAgICAgIC0gdmVyZGljdCBhbmQgYW5hbHlzaXMgY2FjaGUgKGNhbiBncm93IHRvIHRob3VzYW5kcylcbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5jb25zdCBEQl9OQU1FID0gJ25hdWtyaS1qZXYnO1xuY29uc3QgREJfVkVSU0lPTiA9IDI7XG5jb25zdCBWRVJESUNUUyA9ICd2ZXJkaWN0cyc7XG5jb25zdCBBTkFMWVNFUyA9ICdhbmFseXNlcyc7XG4vKiogRXZlcnkgY2FyZCB0aGUgZXh0ZW5zaW9uIGhhcyBzZWVuLCBzbyBjYWxpYnJhdGlvbiBoYXMgYSBjb3JwdXMgdG8gbGFiZWwuICovXG5jb25zdCBDQVJEUyA9ICdjYXJkcyc7XG4vKiogUmF3IEpldiBhbnN3ZXJzIGtlcHQgZm9yIGNhbGlicmF0aW9uLCBzbyByZS1maXR0aW5nIG5ldmVyIHJlLXBheXMuICovXG5jb25zdCBBTlNXRVJTID0gJ2Fuc3dlcnMnO1xuY29uc3QgTEFCRUxTID0gJ2xhYmVscyc7XG5cbi8qKiBWZXJkaWN0cyBvbGRlciB0aGFuIHRoaXMgYXJlIHJlLXNjb3JlZDogbGlzdGluZ3MgZ2V0IGVkaXRlZCBhbmQgZmlsbGVkLiAqL1xuZXhwb3J0IGNvbnN0IFRUTF9NUyA9IDE0ICogMjQgKiA2MCAqIDYwICogMTAwMDtcblxubGV0IGRiUHJvbWlzZTogUHJvbWlzZTxJREJEYXRhYmFzZT4gfCBudWxsID0gbnVsbDtcblxuZnVuY3Rpb24gb3BlbkRiKCk6IFByb21pc2U8SURCRGF0YWJhc2U+IHtcbiAgZGJQcm9taXNlID8/PSBuZXcgUHJvbWlzZSgocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgY29uc3QgcmVxID0gaW5kZXhlZERCLm9wZW4oREJfTkFNRSwgREJfVkVSU0lPTik7XG4gICAgcmVxLm9udXBncmFkZW5lZWRlZCA9ICgpID0+IHtcbiAgICAgIGNvbnN0IGRiID0gcmVxLnJlc3VsdDtcbiAgICAgIGlmICghZGIub2JqZWN0U3RvcmVOYW1lcy5jb250YWlucyhWRVJESUNUUykpIHtcbiAgICAgICAgZGIuY3JlYXRlT2JqZWN0U3RvcmUoVkVSRElDVFMsIHsga2V5UGF0aDogJ2tleScgfSkuY3JlYXRlSW5kZXgoJ3Njb3JlZEF0JywgJ3Njb3JlZEF0Jyk7XG4gICAgICB9XG4gICAgICBpZiAoIWRiLm9iamVjdFN0b3JlTmFtZXMuY29udGFpbnMoQU5BTFlTRVMpKSB7XG4gICAgICAgIGRiLmNyZWF0ZU9iamVjdFN0b3JlKEFOQUxZU0VTLCB7IGtleVBhdGg6ICdrZXknIH0pO1xuICAgICAgfVxuICAgICAgaWYgKCFkYi5vYmplY3RTdG9yZU5hbWVzLmNvbnRhaW5zKENBUkRTKSkge1xuICAgICAgICBkYi5jcmVhdGVPYmplY3RTdG9yZShDQVJEUywgeyBrZXlQYXRoOiAnam9iSWQnIH0pLmNyZWF0ZUluZGV4KCdzZWVuQXQnLCAnc2VlbkF0Jyk7XG4gICAgICB9XG4gICAgICBpZiAoIWRiLm9iamVjdFN0b3JlTmFtZXMuY29udGFpbnMoQU5TV0VSUykpIHtcbiAgICAgICAgZGIuY3JlYXRlT2JqZWN0U3RvcmUoQU5TV0VSUywgeyBrZXlQYXRoOiAna2V5JyB9KTtcbiAgICAgIH1cbiAgICAgIGlmICghZGIub2JqZWN0U3RvcmVOYW1lcy5jb250YWlucyhMQUJFTFMpKSB7XG4gICAgICAgIGRiLmNyZWF0ZU9iamVjdFN0b3JlKExBQkVMUywgeyBrZXlQYXRoOiAnam9iSWQnIH0pO1xuICAgICAgfVxuICAgIH07XG4gICAgcmVxLm9uc3VjY2VzcyA9ICgpID0+IHJlc29sdmUocmVxLnJlc3VsdCk7XG4gICAgcmVxLm9uZXJyb3IgPSAoKSA9PiByZWplY3QocmVxLmVycm9yKTtcbiAgfSk7XG4gIHJldHVybiBkYlByb21pc2U7XG59XG5cbmZ1bmN0aW9uIHR4PFQ+KHN0b3JlOiBzdHJpbmcsIG1vZGU6IElEQlRyYW5zYWN0aW9uTW9kZSwgZm46IChzOiBJREJPYmplY3RTdG9yZSkgPT4gSURCUmVxdWVzdDxUPik6IFByb21pc2U8VD4ge1xuICByZXR1cm4gb3BlbkRiKCkudGhlbihcbiAgICAoZGIpID0+XG4gICAgICBuZXcgUHJvbWlzZTxUPigocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgICAgIGNvbnN0IHQgPSBkYi50cmFuc2FjdGlvbihzdG9yZSwgbW9kZSk7XG4gICAgICAgIGNvbnN0IHJlcSA9IGZuKHQub2JqZWN0U3RvcmUoc3RvcmUpKTtcbiAgICAgICAgcmVxLm9uc3VjY2VzcyA9ICgpID0+IHJlc29sdmUocmVxLnJlc3VsdCk7XG4gICAgICAgIHJlcS5vbmVycm9yID0gKCkgPT4gcmVqZWN0KHJlcS5lcnJvcik7XG4gICAgICB9KSxcbiAgKTtcbn1cblxuLyoqXG4gKiBDYWNoZSBrZXkgaW5jbHVkZXMgdGhlIHByb2ZpbGUgaGFzaCwgc28gZWRpdGluZyB5b3VyIHByb2ZpbGUgc2lsZW50bHlcbiAqIGludmFsaWRhdGVzIGV2ZXJ5IGNhY2hlZCB2ZXJkaWN0IGluc3RlYWQgb2Ygc2hvd2luZyBzdGFsZSBjb2xvdXJzLlxuICovXG5leHBvcnQgY29uc3QgY2FjaGVLZXkgPSAoam9iSWQ6IHN0cmluZywgcHJvZmlsZVZlcnNpb246IHN0cmluZykgPT4gYCR7am9iSWR9OiR7cHJvZmlsZVZlcnNpb259YDtcblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdldENhY2hlZFZlcmRpY3Qoam9iSWQ6IHN0cmluZywgcHJvZmlsZVZlcnNpb246IHN0cmluZyk6IFByb21pc2U8VmVyZGljdCB8IG51bGw+IHtcbiAgdHJ5IHtcbiAgICBjb25zdCByb3cgPSBhd2FpdCB0eDx7IGtleTogc3RyaW5nOyB2ZXJkaWN0OiBWZXJkaWN0OyBzY29yZWRBdDogbnVtYmVyIH0gfCB1bmRlZmluZWQ+KFxuICAgICAgVkVSRElDVFMsICdyZWFkb25seScsIChzKSA9PiBzLmdldChjYWNoZUtleShqb2JJZCwgcHJvZmlsZVZlcnNpb24pKSk7XG4gICAgaWYgKCFyb3cpIHJldHVybiBudWxsO1xuICAgIGlmIChEYXRlLm5vdygpIC0gcm93LnNjb3JlZEF0ID4gVFRMX01TKSByZXR1cm4gbnVsbDtcbiAgICAvLyBOZXZlciBzZXJ2ZSBhIGNhY2hlZCBlcnJvciBhcyBpZiBpdCB3ZXJlIGEgcmVhbCB2ZXJkaWN0LlxuICAgIGlmIChyb3cudmVyZGljdC5jb2xvdXIgPT09ICdncmV5JyAmJiByb3cudmVyZGljdC5maXRTY29yZSA9PT0gbnVsbCkgcmV0dXJuIG51bGw7XG4gICAgcmV0dXJuIHJvdy52ZXJkaWN0O1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gbnVsbDsgLy8gYSBicm9rZW4gY2FjaGUgbXVzdCBuZXZlciBibG9jayBzY29yaW5nXG4gIH1cbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHB1dFZlcmRpY3QodjogVmVyZGljdCk6IFByb21pc2U8dm9pZD4ge1xuICB0cnkge1xuICAgIGF3YWl0IHR4KFZFUkRJQ1RTLCAncmVhZHdyaXRlJywgKHMpID0+XG4gICAgICBzLnB1dCh7IGtleTogY2FjaGVLZXkodi5qb2JJZCwgdi5wcm9maWxlVmVyc2lvbiksIHZlcmRpY3Q6IHYsIHNjb3JlZEF0OiB2LnNjb3JlZEF0IH0pKTtcbiAgfSBjYXRjaCB7IC8qIGNhY2hlIHdyaXRlcyBhcmUgYmVzdC1lZmZvcnQgKi8gfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2V0Q2FjaGVkQW5hbHlzaXMoam9iSWQ6IHN0cmluZywgcHJvZmlsZVZlcnNpb246IHN0cmluZyk6IFByb21pc2U8RGVlcEFuYWx5c2lzIHwgbnVsbD4ge1xuICB0cnkge1xuICAgIGNvbnN0IHJvdyA9IGF3YWl0IHR4PHsga2V5OiBzdHJpbmc7IGFuYWx5c2lzOiBEZWVwQW5hbHlzaXMgfSB8IHVuZGVmaW5lZD4oXG4gICAgICBBTkFMWVNFUywgJ3JlYWRvbmx5JywgKHMpID0+IHMuZ2V0KGNhY2hlS2V5KGpvYklkLCBwcm9maWxlVmVyc2lvbikpKTtcbiAgICByZXR1cm4gcm93Py5hbmFseXNpcyA/PyBudWxsO1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcHV0QW5hbHlzaXMoYTogRGVlcEFuYWx5c2lzKTogUHJvbWlzZTx2b2lkPiB7XG4gIHRyeSB7XG4gICAgYXdhaXQgdHgoQU5BTFlTRVMsICdyZWFkd3JpdGUnLCAocykgPT5cbiAgICAgIHMucHV0KHsga2V5OiBjYWNoZUtleShhLmpvYklkLCBhLnByb2ZpbGVWZXJzaW9uKSwgYW5hbHlzaXM6IGEgfSkpO1xuICB9IGNhdGNoIHsgLyogYmVzdC1lZmZvcnQgKi8gfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2xlYXJDYWNoZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgLy8gTGFiZWxzIGFuZCB0aGUgY2FyZCBjb3JwdXMgZGVsaWJlcmF0ZWx5IHN1cnZpdmUgYSBjYWNoZSBjbGVhcjogdGhleSBhcmVcbiAgLy8gdGhlIHVzZXIncyBvd24gd29yaywgbm90IGEgY2FjaGUuXG4gIGZvciAoY29uc3Qgc3RvcmUgb2YgW1ZFUkRJQ1RTLCBBTkFMWVNFU10pIHtcbiAgICBhd2FpdCB0eChzdG9yZSwgJ3JlYWR3cml0ZScsIChzKSA9PiBzLmNsZWFyKCkpLmNhdGNoKCgpID0+IHt9KTtcbiAgfVxufVxuXG4vLyAtLS0gY2FsaWJyYXRpb24gY29ycHVzIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5mdW5jdGlvbiBhbGw8VD4oc3RvcmU6IHN0cmluZyk6IFByb21pc2U8VFtdPiB7XG4gIHJldHVybiB0eDxUW10+KHN0b3JlLCAncmVhZG9ubHknLCAocykgPT4gcy5nZXRBbGwoKSkuY2F0Y2goKCkgPT4gW10pO1xufVxuXG4vKipcbiAqIFJlbWVtYmVyIGEgY2FyZCB0aGUgdXNlciBzY3JvbGxlZCBwYXN0LiBUaGlzIGlzIHdoYXQgbWFrZXMgaW4tZXh0ZW5zaW9uXG4gKiBjYWxpYnJhdGlvbiBwb3NzaWJsZSB3aXRob3V0IHNjcmFwaW5nIGFueXRoaW5nIHNlcGFyYXRlbHk6IGJyb3dzaW5nIE5hdWtyaVxuICogbm9ybWFsbHkgSVMgdGhlIGNvcnB1cyBjYXB0dXJlLlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcmVtZW1iZXJDYXJkKGNhcmQ6IEpvYkNhcmQpOiBQcm9taXNlPHZvaWQ+IHtcbiAgdHJ5IHtcbiAgICBhd2FpdCB0eChDQVJEUywgJ3JlYWR3cml0ZScsIChzKSA9PiBzLnB1dCh7IC4uLmNhcmQsIHNlZW5BdDogRGF0ZS5ub3coKSB9KSk7XG4gIH0gY2F0Y2ggeyAvKiBiZXN0LWVmZm9ydCAqLyB9XG59XG5cbmV4cG9ydCBjb25zdCBnZXRDYXJkcyA9ICgpID0+IGFsbDxKb2JDYXJkICYgeyBzZWVuQXQ6IG51bWJlciB9PihDQVJEUyk7XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjb3VudENhcmRzKCk6IFByb21pc2U8bnVtYmVyPiB7XG4gIHJldHVybiB0eDxudW1iZXI+KENBUkRTLCAncmVhZG9ubHknLCAocykgPT4gcy5jb3VudCgpKS5jYXRjaCgoKSA9PiAwKTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdldExhYmVscygpOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIExhYmVsPj4ge1xuICBjb25zdCByb3dzID0gYXdhaXQgYWxsPHsgam9iSWQ6IHN0cmluZzsgbGFiZWw6IExhYmVsIH0+KExBQkVMUyk7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMocm93cy5tYXAoKHIpID0+IFtyLmpvYklkLCByLmxhYmVsXSkpO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2V0TGFiZWwoam9iSWQ6IHN0cmluZywgbGFiZWw6IExhYmVsIHwgbnVsbCk6IFByb21pc2U8dm9pZD4ge1xuICBpZiAobGFiZWwgPT09IG51bGwpIHtcbiAgICBhd2FpdCB0eChMQUJFTFMsICdyZWFkd3JpdGUnLCAocykgPT4gcy5kZWxldGUoam9iSWQpKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGF3YWl0IHR4KExBQkVMUywgJ3JlYWR3cml0ZScsIChzKSA9PiBzLnB1dCh7IGpvYklkLCBsYWJlbCB9KSkuY2F0Y2goKCkgPT4ge30pO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2xlYXJMYWJlbHMoKTogUHJvbWlzZTx2b2lkPiB7XG4gIGF3YWl0IHR4KExBQkVMUywgJ3JlYWR3cml0ZScsIChzKSA9PiBzLmNsZWFyKCkpLmNhdGNoKCgpID0+IHt9KTtcbn1cblxuY29uc3QgYW5zd2VyS2V5ID0gKGpvYklkOiBzdHJpbmcsIG1vZGVsOiBzdHJpbmcsIHByb2ZpbGVWZXJzaW9uOiBzdHJpbmcpID0+XG4gIGAke2pvYklkfToke21vZGVsfToke3Byb2ZpbGVWZXJzaW9ufWA7XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnZXRBbnN3ZXJzKFxuICBtb2RlbDogc3RyaW5nLFxuICBwcm9maWxlVmVyc2lvbjogc3RyaW5nLFxuKTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCBSZWNvcmQ8c3RyaW5nLCBKZXZBbnN3ZXI+Pj4ge1xuICBjb25zdCByb3dzID0gYXdhaXQgYWxsPHsga2V5OiBzdHJpbmc7IGpvYklkOiBzdHJpbmc7IG1vZGVsOiBzdHJpbmc7IHByb2ZpbGVWZXJzaW9uOiBzdHJpbmc7IGFuc3dlcnM6IFJlY29yZDxzdHJpbmcsIEpldkFuc3dlcj4gfT4oQU5TV0VSUyk7XG4gIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgUmVjb3JkPHN0cmluZywgSmV2QW5zd2VyPj4gPSB7fTtcbiAgZm9yIChjb25zdCByIG9mIHJvd3MpIHtcbiAgICBpZiAoci5tb2RlbCA9PT0gbW9kZWwgJiYgci5wcm9maWxlVmVyc2lvbiA9PT0gcHJvZmlsZVZlcnNpb24pIG91dFtyLmpvYklkXSA9IHIuYW5zd2VycztcbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcHV0QW5zd2VycyhcbiAgam9iSWQ6IHN0cmluZyxcbiAgbW9kZWw6IHN0cmluZyxcbiAgcHJvZmlsZVZlcnNpb246IHN0cmluZyxcbiAgYW5zd2VyczogUmVjb3JkPHN0cmluZywgSmV2QW5zd2VyPixcbik6IFByb21pc2U8dm9pZD4ge1xuICBhd2FpdCB0eChBTlNXRVJTLCAncmVhZHdyaXRlJywgKHMpID0+XG4gICAgcy5wdXQoeyBrZXk6IGFuc3dlcktleShqb2JJZCwgbW9kZWwsIHByb2ZpbGVWZXJzaW9uKSwgam9iSWQsIG1vZGVsLCBwcm9maWxlVmVyc2lvbiwgYW5zd2VycyB9KSxcbiAgKS5jYXRjaCgoKSA9PiB7fSk7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjbGVhckNvcnB1cygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgZm9yIChjb25zdCBzdG9yZSBvZiBbQ0FSRFMsIEFOU1dFUlMsIExBQkVMU10pIHtcbiAgICBhd2FpdCB0eChzdG9yZSwgJ3JlYWR3cml0ZScsIChzKSA9PiBzLmNsZWFyKCkpLmNhdGNoKCgpID0+IHt9KTtcbiAgfVxufVxuXG4vLyAtLS0gc2V0dGluZ3MgLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2V0U2V0dGluZ3MoKTogUHJvbWlzZTxTZXR0aW5ncz4ge1xuICBjb25zdCByYXcgPSBhd2FpdCBjaHJvbWUuc3RvcmFnZS5sb2NhbC5nZXQoJ3NldHRpbmdzJyk7XG4gIGNvbnN0IHN0b3JlZCA9IChyYXdbJ3NldHRpbmdzJ10gPz8ge30pIGFzIFBhcnRpYWw8U2V0dGluZ3M+O1xuICByZXR1cm4ge1xuICAgIC4uLkRFRkFVTFRfU0VUVElOR1MsXG4gICAgLi4uc3RvcmVkLFxuICAgIHRocmVzaG9sZHM6IHsgLi4uREVGQVVMVF9TRVRUSU5HUy50aHJlc2hvbGRzLCAuLi4oc3RvcmVkLnRocmVzaG9sZHMgPz8ge30pIH0sXG4gIH07XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlU2V0dGluZ3MocGF0Y2g6IFBhcnRpYWw8U2V0dGluZ3M+KTogUHJvbWlzZTxTZXR0aW5ncz4ge1xuICBjb25zdCBuZXh0ID0geyAuLi4oYXdhaXQgZ2V0U2V0dGluZ3MoKSksIC4uLnBhdGNoIH07XG4gIGF3YWl0IGNocm9tZS5zdG9yYWdlLmxvY2FsLnNldCh7IHNldHRpbmdzOiBuZXh0IH0pO1xuICByZXR1cm4gbmV4dDtcbn1cblxuLyoqXG4gKiBTdGFibGUgaGFzaCBvZiB0aGUgcGFyc2VkIHByb2ZpbGUuIEtleSBvcmRlciBpcyBub3JtYWxpc2VkIGZpcnN0IHNvIHRoYXRcbiAqIHJlLXBhcnNpbmcgdGhlIHNhbWUgTWFya2Rvd24gZG9lcyBub3QgaW52YWxpZGF0ZSB0aGUgY2FjaGUgc3B1cmlvdXNseS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGhhc2hQcm9maWxlKHByb2ZpbGU6IHVua25vd24pOiBQcm9taXNlPHN0cmluZz4ge1xuICBjb25zdCBjYW5vbmljYWwgPSBKU09OLnN0cmluZ2lmeShwcm9maWxlLCAoX2ssIHYpID0+XG4gICAgdiAmJiB0eXBlb2YgdiA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkodilcbiAgICAgID8gT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKHYgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pLnNvcnQoKFthXSwgW2JdKSA9PiBhLmxvY2FsZUNvbXBhcmUoYikpKVxuICAgICAgOiB2LFxuICApO1xuICBjb25zdCBidWYgPSBhd2FpdCBjcnlwdG8uc3VidGxlLmRpZ2VzdCgnU0hBLTI1NicsIG5ldyBUZXh0RW5jb2RlcigpLmVuY29kZShjYW5vbmljYWwpKTtcbiAgcmV0dXJuIFsuLi5uZXcgVWludDhBcnJheShidWYpXS5zbGljZSgwLCA4KS5tYXAoKGIpID0+IGIudG9TdHJpbmcoMTYpLnBhZFN0YXJ0KDIsICcwJykpLmpvaW4oJycpO1xufVxuXG4vLyAtLS0gc3RhdHMgLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5jb25zdCBaRVJPOiBTdGF0cyA9IHtcbiAgc2NvcmVkOiAwLCBjYWNoZUhpdHM6IDAsIGVycm9yczogMCwgdG90YWxDb3N0VXNkOiAwLFxuICBieUNvbG91cjogeyBncmVlbjogMCwgb3JhbmdlOiAwLCByZWQ6IDAsIGdyZXk6IDAgfSxcbn07XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnZXRTdGF0cygpOiBQcm9taXNlPFN0YXRzPiB7XG4gIGNvbnN0IHJhdyA9IGF3YWl0IGNocm9tZS5zdG9yYWdlLmxvY2FsLmdldCgnc3RhdHMnKTtcbiAgY29uc3QgcyA9IChyYXdbJ3N0YXRzJ10gPz8ge30pIGFzIFBhcnRpYWw8U3RhdHM+O1xuICByZXR1cm4geyAuLi5aRVJPLCAuLi5zLCBieUNvbG91cjogeyAuLi5aRVJPLmJ5Q29sb3VyLCAuLi4ocy5ieUNvbG91ciA/PyB7fSkgfSB9O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gYnVtcFN0YXRzKHBhdGNoOiB7XG4gIHNjb3JlZD86IG51bWJlcjsgY2FjaGVIaXRzPzogbnVtYmVyOyBlcnJvcnM/OiBudW1iZXI7IGNvc3Q/OiBudW1iZXI7IGNvbG91cj86IENvbG91cjtcbn0pOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgcyA9IGF3YWl0IGdldFN0YXRzKCk7XG4gIHMuc2NvcmVkICs9IHBhdGNoLnNjb3JlZCA/PyAwO1xuICBzLmNhY2hlSGl0cyArPSBwYXRjaC5jYWNoZUhpdHMgPz8gMDtcbiAgcy5lcnJvcnMgKz0gcGF0Y2guZXJyb3JzID8/IDA7XG4gIHMudG90YWxDb3N0VXNkICs9IHBhdGNoLmNvc3QgPz8gMDtcbiAgaWYgKHBhdGNoLmNvbG91cikgcy5ieUNvbG91cltwYXRjaC5jb2xvdXJdICs9IDE7XG4gIGF3YWl0IGNocm9tZS5zdG9yYWdlLmxvY2FsLnNldCh7IHN0YXRzOiBzIH0pO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcmVzZXRTdGF0cygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgYXdhaXQgY2hyb21lLnN0b3JhZ2UubG9jYWwuc2V0KHsgc3RhdHM6IFpFUk8gfSk7XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBDb2xvdXIsIEpldkFuc3dlciwgVGhyZXNob2xkcyB9IGZyb20gJy4vdHlwZXMudHMnO1xuaW1wb3J0IHsgZGVjaWRlQ29sb3VyIH0gZnJvbSAnLi92ZXJkaWN0LnRzJztcblxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG4vLyBUaHJlc2hvbGQgZml0dGluZy4gUHVyZTogbm8gbmV0d29yaywgbm8gY2hyb21lIEFQSXMsIG5vIERPTSBcdTIwMTQgc28gdGhlIHNhbWVcbi8vIGNvZGUgcnVucyBpbiB0aGUgZXh0ZW5zaW9uIHBhZ2UsIGluIHRoZSBOb2RlIENMSSwgYW5kIGluIHRlc3RzLlxuLy9cbi8vIEpldiByZXR1cm5zIGEgZml0IHNjb3JlIGZyb20gMCB0byAzLiBTb21ldGhpbmcgaGFzIHRvIGRlY2lkZSB3aGVyZSBncmVlblxuLy8gc3RvcHMgYW5kIG9yYW5nZSBiZWdpbnMuIFJhdGhlciB0aGFuIGd1ZXNzLCBmaXQgdGhvc2UgY3V0LW9mZnMgdG8gbGFiZWxzXG4vLyB0aGUgdXNlciBhc3NpZ25lZCB0byByZWFsIGNhcmRzIHRoZW1zZWx2ZXMuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuZXhwb3J0IHR5cGUgTGFiZWwgPSAnZ3JlZW4nIHwgJ29yYW5nZScgfCAncmVkJztcblxuZXhwb3J0IGludGVyZmFjZSBMYWJlbGxlZENhcmQge1xuICBqb2JJZDogc3RyaW5nO1xuICBsYWJlbDogTGFiZWw7XG4gIGFuc3dlcnM6IFJlY29yZDxzdHJpbmcsIEpldkFuc3dlcj47XG59XG5cbi8qKlxuICogTm90IGFsbCBtaXN0YWtlcyBjb3N0IHRoZSBzYW1lLCBzbyBwbGFpbiBhY2N1cmFjeSBpcyB0aGUgd3JvbmcgdGhpbmcgdG9cbiAqIG1heGltaXNlLiBDYWxsaW5nIGEgam9iIHJlZCB3aGVuIHRoZSB1c2VyIHdvdWxkIGFwcGx5IG1lYW5zIHRoZXkgbmV2ZXIgc2VlXG4gKiBpdCBcdTIwMTQgdGhlIHdvcnN0IG91dGNvbWUuIENhbGxpbmcgYSBqb2IgZ3JlZW4gd2hlbiB0aGV5IHdvdWxkIHNraXAgY29zdHMgdGhlbVxuICogYW4gYXBwbGljYXRpb24uIEJlaW5nIG9uZSBzdGVwIG91dCBpcyBjaGVhcC5cbiAqL1xuZXhwb3J0IGNvbnN0IE1JU1RBS0VfQ09TVDogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHtcbiAgJ2dyZWVuOmdyZWVuJzogMCwgJ29yYW5nZTpvcmFuZ2UnOiAwLCAncmVkOnJlZCc6IDAsXG4gICdncmVlbjpvcmFuZ2UnOiAxLCAnb3JhbmdlOmdyZWVuJzogMSwgJ29yYW5nZTpyZWQnOiAxLCAncmVkOm9yYW5nZSc6IDEsXG4gICdyZWQ6Z3JlZW4nOiA1LCAgIC8vIHByZWRpY3RlZCByZWQsIHVzZXIgd291bGQgYXBwbHkgLT4gb3Bwb3J0dW5pdHkgbWlzc2VkXG4gICdncmVlbjpyZWQnOiAzLCAgIC8vIHByZWRpY3RlZCBncmVlbiwgdXNlciB3b3VsZCBza2lwIC0+IHRpbWUgd2FzdGVkXG59O1xuXG4vKipcbiAqIEdyZXkgaXMgYW4gYWJzdGVudGlvbiwgbm90IGEgd3JvbmcgYW5zd2VyLiBDaGFyZ2UgaXQgdGhlIHNhbWUgYXMgYmVpbmcgb25lXG4gKiBzdGVwIG91dCwgc28gdGhlIGZpdHRlciBuZWl0aGVyIGNoYXNlcyBncmV5IG5vciBwdW5pc2hlcyBob25lc3QgZG91YnQuXG4gKi9cbmV4cG9ydCBjb25zdCBHUkVZX0NPU1QgPSAxO1xuXG5leHBvcnQgaW50ZXJmYWNlIEV2YWx1YXRpb24ge1xuICBjb3N0OiBudW1iZXI7XG4gIGV4YWN0OiBudW1iZXI7XG4gIHNlcmlvdXNNaXNzZXM6IG51bWJlcjtcbiAgdG90YWw6IG51bWJlcjtcbiAgLyoqIGNvbmZ1c2lvbltwcmVkaWN0ZWRdW2FjdHVhbF0gKi9cbiAgY29uZnVzaW9uOiBSZWNvcmQ8Q29sb3VyLCBSZWNvcmQ8TGFiZWwsIG51bWJlcj4+O1xufVxuXG5jb25zdCBlbXB0eUNvbmZ1c2lvbiA9ICgpOiBFdmFsdWF0aW9uWydjb25mdXNpb24nXSA9PiAoe1xuICBncmVlbjogeyBncmVlbjogMCwgb3JhbmdlOiAwLCByZWQ6IDAgfSxcbiAgb3JhbmdlOiB7IGdyZWVuOiAwLCBvcmFuZ2U6IDAsIHJlZDogMCB9LFxuICByZWQ6IHsgZ3JlZW46IDAsIG9yYW5nZTogMCwgcmVkOiAwIH0sXG4gIGdyZXk6IHsgZ3JlZW46IDAsIG9yYW5nZTogMCwgcmVkOiAwIH0sXG59KTtcblxuZXhwb3J0IGZ1bmN0aW9uIGV2YWx1YXRlKGNhcmRzOiBMYWJlbGxlZENhcmRbXSwgdDogVGhyZXNob2xkcyk6IEV2YWx1YXRpb24ge1xuICBjb25zdCBjb25mdXNpb24gPSBlbXB0eUNvbmZ1c2lvbigpO1xuICBsZXQgY29zdCA9IDAsIGV4YWN0ID0gMCwgc2VyaW91c01pc3NlcyA9IDA7XG5cbiAgZm9yIChjb25zdCBjIG9mIGNhcmRzKSB7XG4gICAgY29uc3QgeyBjb2xvdXIgfSA9IGRlY2lkZUNvbG91cihjLmFuc3dlcnMsIHQpO1xuICAgIGNvbnN0IGtleSA9IGAke2NvbG91cn06JHtjLmxhYmVsfWA7XG4gICAgY29uc3QgbWlzdGFrZSA9IE1JU1RBS0VfQ09TVFtrZXldID8/IDA7XG5cbiAgICBjb3N0ICs9IGNvbG91ciA9PT0gJ2dyZXknID8gR1JFWV9DT1NUIDogbWlzdGFrZTtcbiAgICBpZiAoY29sb3VyID09PSBjLmxhYmVsKSBleGFjdCsrO1xuICAgIGlmIChjb2xvdXIgIT09ICdncmV5JyAmJiBtaXN0YWtlID49IDMpIHNlcmlvdXNNaXNzZXMrKztcbiAgICBjb25mdXNpb25bY29sb3VyXVtjLmxhYmVsXSsrO1xuICB9XG4gIHJldHVybiB7IGNvc3QsIGV4YWN0LCBzZXJpb3VzTWlzc2VzLCB0b3RhbDogY2FyZHMubGVuZ3RoLCBjb25mdXNpb24gfTtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBGaXRSZXN1bHQge1xuICB0aHJlc2hvbGRzOiBUaHJlc2hvbGRzO1xuICB0dW5lZDogRXZhbHVhdGlvbjtcbiAgYmFzZWxpbmU6IEV2YWx1YXRpb247XG4gIC8qKiBIb3cgbXVjaCB0aGUgZml0IGltcHJvdmVkIG9uIHRoZSB0aHJlc2hvbGRzIGl0IHN0YXJ0ZWQgZnJvbS4gKi9cbiAgY29zdFNhdmVkOiBudW1iZXI7XG59XG5cbmNvbnN0IENPTkZJREVOQ0VfU1RFUFMgPSBbMCwgMC4zLCAwLjQsIDAuNSwgMC42XTtcbmNvbnN0IERFQUxCUkVBS0VSX1NURVBTID0gWzAuNSwgMC42LCAwLjcsIDAuOF07XG5cbi8qKlxuICogRXhoYXVzdGl2ZSBncmlkIHNlYXJjaC4gUm91Z2hseSAzN2sgY29tYmluYXRpb25zIG92ZXIgYSBmZXcgaHVuZHJlZCBjYXJkc1xuICogaXMgYSBmZXcgaHVuZHJlZCBtaWxsaXNlY29uZHMgaW4gYSBicm93c2VyIFx1MjAxNCBmYXN0IGVub3VnaCB0aGF0IHRoZXJlIGlzIG5vXG4gKiByZWFzb24gdG8gYmUgY2xldmVyZXIsIGFuZCBhbiBleGhhdXN0aXZlIHNlYXJjaCBjYW5ub3QgZ2V0IHN0dWNrIHRoZSB3YXkgYVxuICogaGlsbCBjbGltYiBjYW4uXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBmaXRUaHJlc2hvbGRzKGNhcmRzOiBMYWJlbGxlZENhcmRbXSwgc3RhcnRGcm9tOiBUaHJlc2hvbGRzKTogRml0UmVzdWx0IHtcbiAgY29uc3QgYmFzZWxpbmUgPSBldmFsdWF0ZShjYXJkcywgc3RhcnRGcm9tKTtcbiAgbGV0IGJlc3Q6IHsgdGhyZXNob2xkczogVGhyZXNob2xkczsgdHVuZWQ6IEV2YWx1YXRpb24gfSB8IG51bGwgPSBudWxsO1xuXG4gIGZvciAobGV0IGcgPSAwLjY7IGcgPD0gMy4wMDAxOyBnICs9IDAuMDUpIHtcbiAgICBmb3IgKGxldCBvID0gMC4xOyBvIDw9IGcgKyAwLjAwMDE7IG8gKz0gMC4wNSkge1xuICAgICAgZm9yIChjb25zdCBtaW5Db25maWRlbmNlIG9mIENPTkZJREVOQ0VfU1RFUFMpIHtcbiAgICAgICAgZm9yIChjb25zdCBkZWFsYnJlYWtlciBvZiBERUFMQlJFQUtFUl9TVEVQUykge1xuICAgICAgICAgIGNvbnN0IHRocmVzaG9sZHM6IFRocmVzaG9sZHMgPSB7XG4gICAgICAgICAgICBncmVlbjogTWF0aC5yb3VuZChnICogMTAwKSAvIDEwMCxcbiAgICAgICAgICAgIG9yYW5nZTogTWF0aC5yb3VuZChvICogMTAwKSAvIDEwMCxcbiAgICAgICAgICAgIG1pbkNvbmZpZGVuY2UsXG4gICAgICAgICAgICBkZWFsYnJlYWtlcixcbiAgICAgICAgICB9O1xuICAgICAgICAgIGNvbnN0IHR1bmVkID0gZXZhbHVhdGUoY2FyZHMsIHRocmVzaG9sZHMpO1xuICAgICAgICAgIC8vIFRpZS1icmVhayBvbiBleGFjdCBhZ3JlZW1lbnQgc28gdGhhdCwgYmV0d2VlbiB0d28gZXF1YWxseSBjaGVhcFxuICAgICAgICAgIC8vIHRocmVzaG9sZCBzZXRzLCB0aGUgc2hhcnBlciBvbmUgd2lucy5cbiAgICAgICAgICBpZiAoXG4gICAgICAgICAgICAhYmVzdCB8fFxuICAgICAgICAgICAgdHVuZWQuY29zdCA8IGJlc3QudHVuZWQuY29zdCB8fFxuICAgICAgICAgICAgKHR1bmVkLmNvc3QgPT09IGJlc3QudHVuZWQuY29zdCAmJiB0dW5lZC5leGFjdCA+IGJlc3QudHVuZWQuZXhhY3QpXG4gICAgICAgICAgKSB7XG4gICAgICAgICAgICBiZXN0ID0geyB0aHJlc2hvbGRzLCB0dW5lZCB9O1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGlmICghYmVzdCkgcmV0dXJuIHsgdGhyZXNob2xkczogc3RhcnRGcm9tLCB0dW5lZDogYmFzZWxpbmUsIGJhc2VsaW5lLCBjb3N0U2F2ZWQ6IDAgfTtcbiAgcmV0dXJuIHsgLi4uYmVzdCwgYmFzZWxpbmUsIGNvc3RTYXZlZDogYmFzZWxpbmUuY29zdCAtIGJlc3QudHVuZWQuY29zdCB9O1xufVxuXG4vKipcbiAqIEhvdyBmYXIgdG8gdHJ1c3QgYSBmaXQuIEJlbG93IH42MCBsYWJlbHMgdGhlIHRocmVzaG9sZHMgY2FuIGVhc2lseSBiZSBhblxuICogYXJ0ZWZhY3Qgb2Ygd2hpY2ggY2FyZHMgaGFwcGVuZWQgdG8gYmUgbGFiZWxsZWQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb25maWRlbmNlTm90ZShuOiBudW1iZXIpOiB7IGxldmVsOiAndGhpbicgfCAndXNhYmxlJyB8ICdnb29kJzsgdGV4dDogc3RyaW5nIH0ge1xuICBpZiAobiA8IDMwKSByZXR1cm4geyBsZXZlbDogJ3RoaW4nLCB0ZXh0OiBgJHtufSBsYWJlbHMgaXMgdG9vIGZldyB0byBmaXQgdGhyZXNob2xkcy4gQWltIGZvciA2MCBvciBtb3JlLmAgfTtcbiAgaWYgKG4gPCA2MCkgcmV0dXJuIHsgbGV2ZWw6ICd0aGluJywgdGV4dDogYCR7bn0gbGFiZWxzIGlzIHRoaW4gXHUyMDE0IHRoZXNlIG51bWJlcnMgbWF5IGJlIGFuIGFydGVmYWN0IG9mIHRoZSBzYW1wbGUuYCB9O1xuICBpZiAobiA8IDEyMCkgcmV0dXJuIHsgbGV2ZWw6ICd1c2FibGUnLCB0ZXh0OiBgJHtufSBsYWJlbHMgaXMgYSB1c2FibGUgc2FtcGxlLiBNb3JlIHdpbGwgdGlnaHRlbiBpdC5gIH07XG4gIHJldHVybiB7IGxldmVsOiAnZ29vZCcsIHRleHQ6IGAke259IGxhYmVscyBpcyBhIHNvbGlkIHNhbXBsZS5gIH07XG59XG4iLCAiaW1wb3J0IHR5cGUgeyBEZWVwQW5hbHlzaXMsIEpvYkNhcmQsIEpvYkRldGFpbCwgTXNnLCBWZXJkaWN0IH0gZnJvbSAnLi4vc2hhcmVkL3R5cGVzLnRzJztcbmltcG9ydCB7IGJ1aWxkUmVxdWVzdCwgY2FsbEpldiwgSmV2RXJyb3IgfSBmcm9tICcuL2pldi50cyc7XG5pbXBvcnQgeyBhbmFseXNlRGVlcCwgcGFyc2VQcm9maWxlIH0gZnJvbSAnLi9jaGF0LnRzJztcbmltcG9ydCB7IFF1ZXVlLCBkZWxheSwgd2l0aFJldHJ5IH0gZnJvbSAnLi9xdWV1ZS50cyc7XG5pbXBvcnQgeyBlcnJvclZlcmRpY3QsIHRvVmVyZGljdCB9IGZyb20gJy4uL3NoYXJlZC92ZXJkaWN0LnRzJztcbmltcG9ydCB7IGhldXJpc3RpY1Njb3JlIH0gZnJvbSAnLi4vc2hhcmVkL2hldXJpc3RpYy50cyc7XG5pbXBvcnQgeyBkZWNpZGVDb2xvdXIgfSBmcm9tICcuLi9zaGFyZWQvdmVyZGljdC50cyc7XG5pbXBvcnQge1xuICBidW1wU3RhdHMsIGNsZWFyQ2FjaGUsIGNsZWFyQ29ycHVzLCBjbGVhckxhYmVscywgZ2V0QW5zd2VycywgZ2V0Q2FjaGVkQW5hbHlzaXMsXG4gIGdldENhY2hlZFZlcmRpY3QsIGdldENhcmRzLCBnZXRMYWJlbHMsIGdldFNldHRpbmdzLCBnZXRTdGF0cywgaGFzaFByb2ZpbGUsXG4gIHB1dEFuYWx5c2lzLCBwdXRBbnN3ZXJzLCBwdXRWZXJkaWN0LCByZW1lbWJlckNhcmQsIHJlc2V0U3RhdHMsIHNhdmVTZXR0aW5ncywgc2V0TGFiZWwsXG59IGZyb20gJy4vc3RvcmUudHMnO1xuaW1wb3J0IHsgZml0VGhyZXNob2xkcywgdHlwZSBMYWJlbCwgdHlwZSBMYWJlbGxlZENhcmQgfSBmcm9tICcuLi9zaGFyZWQvY2FsaWJyYXRlLnRzJztcblxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG4vLyBUaGUgc2VydmljZSB3b3JrZXIgaXMgdGhlIG9ubHkgcGxhY2UgdGhlIEFQSSBrZXkgaXMgZXZlciByZWFkLiBDb250ZW50XG4vLyBzY3JpcHRzIHNoYXJlIGFuIGV4ZWN1dGlvbiBvcmlnaW4gd2l0aCBuYXVrcmkuY29tJ3Mgb3duIHBhZ2Ugc2NyaXB0cywgc29cbi8vIHRoZXkgbXVzdCBuZXZlciBob2xkIGl0OyB0aGV5IGFzayBmb3IgdmVyZGljdHMgb3ZlciBjaHJvbWUucnVudGltZSBpbnN0ZWFkLlxuLy8gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmNvbnN0IHF1ZXVlID0gbmV3IFF1ZXVlKDQpO1xuXG4vLyAtLS0gVGllciAxOiBzY29yZSBvbmUgY2FyZCAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbmFzeW5jIGZ1bmN0aW9uIHNjb3JlKGpvYjogSm9iQ2FyZCk6IFByb21pc2U8VmVyZGljdD4ge1xuICBjb25zdCBzID0gYXdhaXQgZ2V0U2V0dGluZ3MoKTtcblxuICAvLyBSZW1lbWJlciBldmVyeSBjYXJkIHdlIGFyZSBzaG93biwgd2hhdGV2ZXIgaGFwcGVucyBuZXh0LiBCcm93c2luZyBOYXVrcmlcbiAgLy8gbm9ybWFsbHkgaXMgd2hhdCBidWlsZHMgdGhlIGNhbGlicmF0aW9uIGNvcnB1cywgc28gdGhpcyBtdXN0IGhhcHBlbiBldmVuXG4gIC8vIHdoZW4gc2NvcmluZyBpcyBwYXVzZWQgb3IgdW5jb25maWd1cmVkLlxuICB2b2lkIHJlbWVtYmVyQ2FyZChqb2IpO1xuXG4gIGlmICghcy5lbmFibGVkKSByZXR1cm4gZXJyb3JWZXJkaWN0KGpvYi5qb2JJZCwgcy5wcm9maWxlVmVyc2lvbiwgJ1Njb3JpbmcgaXMgcGF1c2VkJyk7XG4gIGlmICghcy5wcm9maWxlSnNvbikgcmV0dXJuIGVycm9yVmVyZGljdChqb2Iuam9iSWQsIHMucHJvZmlsZVZlcnNpb24sICdObyBwcm9maWxlIHlldCAtIG9wZW4gU2V0dGluZ3MnKTtcblxuICAvLyBPZmZsaW5lIG1vZGU6IGxvY2FsIGtleXdvcmQgb3ZlcmxhcCwgbm8gbmV0d29yaywgbm90aGluZyBzcGVudC5cbiAgaWYgKHMub2ZmbGluZU1vZGUpIHtcbiAgICBjb25zdCBoID0gaGV1cmlzdGljU2NvcmUoam9iLCBzLnByb2ZpbGVKc29uKTtcbiAgICBjb25zdCB7IGNvbG91ciwgcmVhc29uIH0gPSBkZWNpZGVDb2xvdXIoXG4gICAgICB7XG4gICAgICAgIGZpdDogeyB0eXBlOiAnc2NvcmUnLCBzY29yZTogaC5maXRTY29yZSwgcHJvYmFiaWxpdGllczoge30gfSxcbiAgICAgICAgc2VuaW9yaXR5OiB7IHR5cGU6ICdjaG9pY2UnLCBjaG9pY2U6IGguc2VuaW9yaXR5LCBwcm9iYWJpbGl0aWVzOiB7fSB9LFxuICAgICAgICBkZWFsYnJlYWtlcjogeyB0eXBlOiAnbm91bCcsIG5vdWw6IGguZGVhbGJyZWFrZXJQcm9iIH0sXG4gICAgICB9LFxuICAgICAgcy50aHJlc2hvbGRzLFxuICAgICk7XG4gICAgY29uc3QgdjogVmVyZGljdCA9IHtcbiAgICAgIGpvYklkOiBqb2Iuam9iSWQsIGNvbG91ciwgZml0U2NvcmU6IGguZml0U2NvcmUsIGNvbmZpZGVuY2U6IG51bGwsXG4gICAgICBzZW5pb3JpdHk6IGguc2VuaW9yaXR5LCBkZWFsYnJlYWtlclByb2I6IGguZGVhbGJyZWFrZXJQcm9iLFxuICAgICAgcmVhc29uOiBgT0ZGTElORSBlc3RpbWF0ZSAtICR7cmVhc29ufS4gTWF0Y2hlZDogJHtoLm1hdGNoZWQuc2xpY2UoMCwgNSkuam9pbignLCAnKSB8fCAnbm9uZSd9YCxcbiAgICAgIHNjb3JlZEF0OiBEYXRlLm5vdygpLCBwcm9maWxlVmVyc2lvbjogYG9mZmxpbmU6JHtzLnByb2ZpbGVWZXJzaW9ufWAsIGNvc3RVc2Q6IDAsXG4gICAgfTtcbiAgICB2b2lkIGJ1bXBTdGF0cyh7IHNjb3JlZDogMSwgY29sb3VyIH0pO1xuICAgIHJldHVybiB2O1xuICB9XG5cbiAgaWYgKCFzLmFwaUtleSkgcmV0dXJuIGVycm9yVmVyZGljdChqb2Iuam9iSWQsIHMucHJvZmlsZVZlcnNpb24sICdObyBPcGVuUm91dGVyIEFQSSBrZXkgLSBvcGVuIFNldHRpbmdzJyk7XG5cbiAgY29uc3QgY2FjaGVkID0gYXdhaXQgZ2V0Q2FjaGVkVmVyZGljdChqb2Iuam9iSWQsIHMucHJvZmlsZVZlcnNpb24pO1xuICBpZiAoY2FjaGVkKSB7XG4gICAgdm9pZCBidW1wU3RhdHMoeyBjYWNoZUhpdHM6IDEgfSk7XG4gICAgcmV0dXJuIGNhY2hlZDtcbiAgfVxuXG4gIGNvbnN0IHJlcSA9IGJ1aWxkUmVxdWVzdChqb2IsIHMucHJvZmlsZUpzb24sIHMuamV2TW9kZWwpO1xuXG4gIHRyeSB7XG4gICAgY29uc3QgcmVzID0gYXdhaXQgcXVldWUucHVzaChqb2Iuam9iSWQsIChzaWduYWwpID0+XG4gICAgICB3aXRoUmV0cnkoKHNpZykgPT4gY2FsbEpldihyZXEsIHMuYXBpS2V5LCBzaWcpLCB7XG4gICAgICAgIHNpZ25hbCxcbiAgICAgICAgYXR0ZW1wdHM6IDMsXG4gICAgICAgIHJldHJ5YWJsZTogKGUpID0+IGUgaW5zdGFuY2VvZiBKZXZFcnJvciAmJiBlLnJldHJ5YWJsZSxcbiAgICAgIH0pLFxuICAgICk7XG5cbiAgICBjb25zdCB2ZXJkaWN0ID0gdG9WZXJkaWN0KGpvYi5qb2JJZCwgcmVzLCBzLnRocmVzaG9sZHMsIHMucHJvZmlsZVZlcnNpb24pO1xuICAgIHZvaWQgcHV0VmVyZGljdCh2ZXJkaWN0KTtcbiAgICAvLyBLZWVwIHRoZSByYXcgYW5zd2VycyB0b286IHJlLWZpdHRpbmcgdGhyZXNob2xkcyBtdXN0IG5ldmVyIHJlLXBheSBmb3JcbiAgICAvLyBzY29yaW5nIGEgY2FyZCB3ZSBoYXZlIGFscmVhZHkgc2NvcmVkLlxuICAgIHZvaWQgcHV0QW5zd2Vycyhqb2Iuam9iSWQsIHMuamV2TW9kZWwsIHMucHJvZmlsZVZlcnNpb24sIHJlcy5hbnN3ZXJzKTtcbiAgICB2b2lkIGJ1bXBTdGF0cyh7IHNjb3JlZDogMSwgY29zdDogcmVzLnVzYWdlPy5jb3N0ID8/IDAsIGNvbG91cjogdmVyZGljdC5jb2xvdXIgfSk7XG4gICAgcmV0dXJuIHZlcmRpY3Q7XG4gIH0gY2F0Y2ggKGUpIHtcbiAgICBpZiAoZSBpbnN0YW5jZW9mIERPTUV4Y2VwdGlvbiAmJiBlLm5hbWUgPT09ICdBYm9ydEVycm9yJykge1xuICAgICAgLy8gU2Nyb2xsZWQgcGFzdCBiZWZvcmUgd2UgZ290IHRvIGl0LiBOb3QgYW4gZXJyb3IsIGFuZCBub3QgYmlsbGVkLlxuICAgICAgcmV0dXJuIGVycm9yVmVyZGljdChqb2Iuam9iSWQsIHMucHJvZmlsZVZlcnNpb24sICdTa2lwcGVkIC0gc2Nyb2xsZWQgcGFzdCcpO1xuICAgIH1cbiAgICBjb25zdCBtc2cgPSBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSk7XG4gICAgdm9pZCBidW1wU3RhdHMoeyBlcnJvcnM6IDEgfSk7XG4gICAgcmV0dXJuIGVycm9yVmVyZGljdChqb2Iuam9iSWQsIHMucHJvZmlsZVZlcnNpb24sIG1zZyk7XG4gIH1cbn1cblxuLy8gLS0tIFRpZXIgMjogZnVsbC1KRCBhbmFseXNpcyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuLy9cbi8vIE5hdWtyaSdzIGRldGFpbCBwYWdlIGlzIGEgY2xpZW50LXJlbmRlcmVkIFNQQSB3aG9zZSBKRCBhcnJpdmVzIHRocm91Z2ggYVxuLy8gcmVDQVBUQ0hBLWdhdGVkIEFQSS4gV2UgbmV2ZXIgY2FsbCB0aGF0IEFQSSBvciB0b3VjaCB0aGUgY2FwdGNoYS4gSW5zdGVhZCB3ZVxuLy8gb3BlbiB0aGUgcGFnZSBpbiBhIGJhY2tncm91bmQgdGFiLCBsZXQgTmF1a3JpJ3Mgb3duIHNjcmlwdHMgZmV0Y2ggYW5kIHJlbmRlclxuLy8gdGhlIEpEIGV4YWN0bHkgYXMgdGhleSB3b3VsZCBmb3IgYSBodW1hbiwgYW5kIHJlYWQgdGhlIGZpbmlzaGVkIERPTS5cblxuY29uc3QgSFlEUkFURV9USU1FT1VUX01TID0gMjVfMDAwO1xuY29uc3QgVEFCX0NPT0xET1dOX01TID0gMl8wMDA7XG5cbi8qKiBqb2JJZCAtPiByZXNvbHZlciwgZm9yIGEgZGV0YWlsIHRhYiB3ZSBhcmUgd2FpdGluZyBvbi4gKi9cbmNvbnN0IGF3YWl0aW5nRGV0YWlsID0gbmV3IE1hcDxzdHJpbmcsIChkOiBKb2JEZXRhaWwpID0+IHZvaWQ+KCk7XG5sZXQgbGFzdFRhYkF0ID0gMDtcbi8qKiBPbmUgZGV0YWlsIHRhYiBhdCBhIHRpbWU6IGtlZXBzIHRyYWZmaWMgc2hhcGVkIGxpa2Ugb3JkaW5hcnkgYnJvd3NpbmcuICovXG5sZXQgdGFiQ2hhaW46IFByb21pc2U8dW5rbm93bj4gPSBQcm9taXNlLnJlc29sdmUoKTtcblxuZnVuY3Rpb24gc2NyYXBlSW5UYWIoam9iOiBKb2JDYXJkKTogUHJvbWlzZTxKb2JEZXRhaWw+IHtcbiAgY29uc3QgcnVuID0gYXN5bmMgKCk6IFByb21pc2U8Sm9iRGV0YWlsPiA9PiB7XG4gICAgY29uc3Qgc2luY2UgPSBEYXRlLm5vdygpIC0gbGFzdFRhYkF0O1xuICAgIGlmIChzaW5jZSA8IFRBQl9DT09MRE9XTl9NUykgYXdhaXQgZGVsYXkoVEFCX0NPT0xET1dOX01TIC0gc2luY2UpO1xuICAgIGxhc3RUYWJBdCA9IERhdGUubm93KCk7XG5cbiAgICBjb25zdCB0YWIgPSBhd2FpdCBjaHJvbWUudGFicy5jcmVhdGUoeyB1cmw6IGpvYi51cmwsIGFjdGl2ZTogZmFsc2UgfSk7XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiBhd2FpdCBuZXcgUHJvbWlzZTxKb2JEZXRhaWw+KChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICAgICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgICBhd2FpdGluZ0RldGFpbC5kZWxldGUoam9iLmpvYklkKTtcbiAgICAgICAgICByZWplY3QobmV3IEVycm9yKCdKb2IgcGFnZSBkaWQgbm90IGZpbmlzaCBsb2FkaW5nIGluIHRpbWUnKSk7XG4gICAgICAgIH0sIEhZRFJBVEVfVElNRU9VVF9NUyk7XG5cbiAgICAgICAgYXdhaXRpbmdEZXRhaWwuc2V0KGpvYi5qb2JJZCwgKGQpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGF3YWl0aW5nRGV0YWlsLmRlbGV0ZShqb2Iuam9iSWQpO1xuICAgICAgICAgIHJlc29sdmUoZCk7XG4gICAgICAgIH0pO1xuICAgICAgfSk7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGlmICh0YWIuaWQgIT0gbnVsbCkgYXdhaXQgY2hyb21lLnRhYnMucmVtb3ZlKHRhYi5pZCkuY2F0Y2goKCkgPT4ge30pO1xuICAgIH1cbiAgfTtcblxuICAvLyBTZXJpYWxpc2UgdGhyb3VnaCBhIGNoYWluIHNvIHR3byBjbGlja3MgbmV2ZXIgb3BlbiB0d28gdGFicyBhdCBvbmNlLlxuICBjb25zdCBuZXh0ID0gdGFiQ2hhaW4udGhlbihydW4sIHJ1bik7XG4gIHRhYkNoYWluID0gbmV4dC5jYXRjaCgoKSA9PiB7fSk7XG4gIHJldHVybiBuZXh0O1xufVxuXG5hc3luYyBmdW5jdGlvbiBkZWVwKGpvYjogSm9iQ2FyZCk6IFByb21pc2U8RGVlcEFuYWx5c2lzPiB7XG4gIGNvbnN0IHMgPSBhd2FpdCBnZXRTZXR0aW5ncygpO1xuICBpZiAoIXMuYXBpS2V5KSB0aHJvdyBuZXcgRXJyb3IoJ05vIE9wZW5Sb3V0ZXIgQVBJIGtleSAtIG9wZW4gU2V0dGluZ3MnKTtcbiAgaWYgKCFzLnByb2ZpbGVKc29uKSB0aHJvdyBuZXcgRXJyb3IoJ05vIHByb2ZpbGUgeWV0IC0gb3BlbiBTZXR0aW5ncycpO1xuXG4gIGNvbnN0IGNhY2hlZCA9IGF3YWl0IGdldENhY2hlZEFuYWx5c2lzKGpvYi5qb2JJZCwgcy5wcm9maWxlVmVyc2lvbik7XG4gIGlmIChjYWNoZWQpIHJldHVybiBjYWNoZWQ7XG5cbiAgY29uc3QgZGV0YWlsID0gYXdhaXQgc2NyYXBlSW5UYWIoam9iKTtcbiAgY29uc3QgYW5hbHlzaXMgPSBhd2FpdCBhbmFseXNlRGVlcChcbiAgICBqb2IsIGRldGFpbCwgcy5wcm9maWxlSnNvbiwgcy5wcm9maWxlVmVyc2lvbiwgcy5hcGlLZXksIHMuY2hhdE1vZGVsKTtcblxuICB2b2lkIHB1dEFuYWx5c2lzKGFuYWx5c2lzKTtcbiAgdm9pZCBidW1wU3RhdHMoeyBjb3N0OiBhbmFseXNpcy5jb3N0VXNkID8/IDAgfSk7XG4gIHJldHVybiBhbmFseXNpcztcbn1cblxuLy8gLS0tIHByb2ZpbGUgLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuYXN5bmMgZnVuY3Rpb24gaGFuZGxlUGFyc2VQcm9maWxlKG1hcmtkb3duOiBzdHJpbmcpIHtcbiAgY29uc3QgcyA9IGF3YWl0IGdldFNldHRpbmdzKCk7XG4gIGlmICghcy5hcGlLZXkpIHRocm93IG5ldyBFcnJvcignQWRkIHlvdXIgT3BlblJvdXRlciBBUEkga2V5IGZpcnN0Jyk7XG4gIGNvbnN0IHsgcHJvZmlsZSwgY29zdCB9ID0gYXdhaXQgcGFyc2VQcm9maWxlKG1hcmtkb3duLCBzLmFwaUtleSwgcy5jaGF0TW9kZWwpO1xuICBjb25zdCB2ZXJzaW9uID0gYXdhaXQgaGFzaFByb2ZpbGUocHJvZmlsZSk7XG4gIGF3YWl0IHNhdmVTZXR0aW5ncyh7IHByb2ZpbGVNYXJrZG93bjogbWFya2Rvd24sIHByb2ZpbGVKc29uOiBwcm9maWxlLCBwcm9maWxlVmVyc2lvbjogdmVyc2lvbiB9KTtcbiAgdm9pZCBidW1wU3RhdHMoeyBjb3N0IH0pO1xuICAvLyBWZXJkaWN0cyBhcmUga2V5ZWQgYnkgcHJvZmlsZSB2ZXJzaW9uLCBzbyBvbGQgb25lcyBzaW1wbHkgc3RvcCBtYXRjaGluZy5cbiAgcmV0dXJuIHsgcHJvZmlsZSwgdmVyc2lvbiB9O1xufVxuXG4vLyAtLS0gY2FsaWJyYXRpb24gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5hc3luYyBmdW5jdGlvbiBnZXRDb3JwdXMoKSB7XG4gIGNvbnN0IHMgPSBhd2FpdCBnZXRTZXR0aW5ncygpO1xuICBjb25zdCBbY2FyZHMsIGxhYmVscywgYW5zd2Vyc10gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgZ2V0Q2FyZHMoKSwgZ2V0TGFiZWxzKCksIGdldEFuc3dlcnMocy5qZXZNb2RlbCwgcy5wcm9maWxlVmVyc2lvbiksXG4gIF0pO1xuICBjYXJkcy5zb3J0KChhLCBiKSA9PiBiLnNlZW5BdCAtIGEuc2VlbkF0KTtcbiAgcmV0dXJuIHtcbiAgICBjYXJkcyxcbiAgICBsYWJlbHMsXG4gICAgc2NvcmVkSWRzOiBPYmplY3Qua2V5cyhhbnN3ZXJzKSxcbiAgICB0aHJlc2hvbGRzOiBzLnRocmVzaG9sZHMsXG4gICAgbW9kZWw6IHMuamV2TW9kZWwsXG4gICAgaGFzS2V5OiBCb29sZWFuKHMuYXBpS2V5KSxcbiAgICBoYXNQcm9maWxlOiBCb29sZWFuKHMucHJvZmlsZUpzb24pLFxuICAgIG9mZmxpbmVNb2RlOiBzLm9mZmxpbmVNb2RlLFxuICB9O1xufVxuXG4vKipcbiAqIFNjb3JlIGV2ZXJ5IGxhYmVsbGVkIGNhcmQgdGhhdCBoYXMgbm8gSmV2IGFuc3dlcnMgeWV0LCB0aGVuIGZpdCB0aHJlc2hvbGRzXG4gKiB0byB0aGUgdXNlcidzIGxhYmVscy4gQ2FyZHMgYWxyZWFkeSBzY29yZWQgY29zdCBub3RoaW5nLlxuICovXG5hc3luYyBmdW5jdGlvbiBydW5GaXQob25Qcm9ncmVzcz86IChkb25lOiBudW1iZXIsIHRvdGFsOiBudW1iZXIpID0+IHZvaWQpIHtcbiAgY29uc3QgcyA9IGF3YWl0IGdldFNldHRpbmdzKCk7XG4gIGlmICghcy5wcm9maWxlSnNvbikgdGhyb3cgbmV3IEVycm9yKCdObyBwcm9maWxlIHlldCBcdTIwMTQgcGFyc2Ugb25lIGluIFNldHRpbmdzIGZpcnN0LicpO1xuICBpZiAoIXMuYXBpS2V5KSB0aHJvdyBuZXcgRXJyb3IoJ0NhbGlicmF0aW9uIG5lZWRzIGFuIE9wZW5Sb3V0ZXIgQVBJIGtleS4nKTtcblxuICBjb25zdCBbY2FyZHMsIGxhYmVscywgZXhpc3RpbmddID0gYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgIGdldENhcmRzKCksIGdldExhYmVscygpLCBnZXRBbnN3ZXJzKHMuamV2TW9kZWwsIHMucHJvZmlsZVZlcnNpb24pLFxuICBdKTtcbiAgY29uc3QgbGFiZWxsZWQgPSBjYXJkcy5maWx0ZXIoKGMpID0+IGxhYmVsc1tjLmpvYklkXSk7XG4gIGlmICghbGFiZWxsZWQubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoJ0xhYmVsIHNvbWUgY2FyZHMgZmlyc3QuJyk7XG5cbiAgY29uc3QgdG9kbyA9IGxhYmVsbGVkLmZpbHRlcigoYykgPT4gIWV4aXN0aW5nW2Muam9iSWRdKTtcbiAgbGV0IGRvbmUgPSAwLCBzcGVudCA9IDAsIGZhaWxlZCA9IDA7XG5cbiAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgdG9kby5tYXAoKGMpID0+XG4gICAgICBxdWV1ZVxuICAgICAgICAucHVzaChgZml0OiR7Yy5qb2JJZH1gLCAoc2lnbmFsKSA9PlxuICAgICAgICAgIHdpdGhSZXRyeSgoc2lnKSA9PiBjYWxsSmV2KGJ1aWxkUmVxdWVzdChjLCBzLnByb2ZpbGVKc29uISwgcy5qZXZNb2RlbCksIHMuYXBpS2V5LCBzaWcpLCB7XG4gICAgICAgICAgICBzaWduYWwsIGF0dGVtcHRzOiA0LCBiYXNlTXM6IDgwMCxcbiAgICAgICAgICAgIHJldHJ5YWJsZTogKGUpID0+IGUgaW5zdGFuY2VvZiBKZXZFcnJvciAmJiBlLnJldHJ5YWJsZSxcbiAgICAgICAgICB9KSlcbiAgICAgICAgLnRoZW4oKHJlcykgPT4ge1xuICAgICAgICAgIGV4aXN0aW5nW2Muam9iSWRdID0gcmVzLmFuc3dlcnM7XG4gICAgICAgICAgc3BlbnQgKz0gcmVzLnVzYWdlPy5jb3N0ID8/IDA7XG4gICAgICAgICAgdm9pZCBwdXRBbnN3ZXJzKGMuam9iSWQsIHMuamV2TW9kZWwsIHMucHJvZmlsZVZlcnNpb24sIHJlcy5hbnN3ZXJzKTtcbiAgICAgICAgfSlcbiAgICAgICAgLmNhdGNoKCgpID0+IHsgZmFpbGVkKys7IH0pXG4gICAgICAgIC5maW5hbGx5KCgpID0+IG9uUHJvZ3Jlc3M/LigrK2RvbmUsIHRvZG8ubGVuZ3RoKSksXG4gICAgKSxcbiAgKTtcblxuICBjb25zdCBzZXQ6IExhYmVsbGVkQ2FyZFtdID0gbGFiZWxsZWRcbiAgICAuZmlsdGVyKChjKSA9PiBleGlzdGluZ1tjLmpvYklkXSlcbiAgICAubWFwKChjKSA9PiAoeyBqb2JJZDogYy5qb2JJZCwgbGFiZWw6IGxhYmVsc1tjLmpvYklkXSBhcyBMYWJlbCwgYW5zd2VyczogZXhpc3RpbmdbYy5qb2JJZF0hIH0pKTtcblxuICBpZiAoIXNldC5sZW5ndGgpIHRocm93IG5ldyBFcnJvcignTm8gY2FyZHMgY291bGQgYmUgc2NvcmVkIFx1MjAxNCBjaGVjayB0aGUgQVBJIGtleSBhbmQgeW91ciBjcmVkaXQuJyk7XG5cbiAgdm9pZCBidW1wU3RhdHMoeyBjb3N0OiBzcGVudCB9KTtcbiAgcmV0dXJuIHsgZml0OiBmaXRUaHJlc2hvbGRzKHNldCwgcy50aHJlc2hvbGRzKSwgc2NvcmVkOiBzZXQubGVuZ3RoLCBuZXdseVNjb3JlZDogdG9kby5sZW5ndGggLSBmYWlsZWQsIGZhaWxlZCwgc3BlbnQgfTtcbn1cblxuLy8gLS0tIG1lc3NhZ2Ugcm91dGluZyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxudHlwZSBSZXBseSA9ICh2OiB1bmtub3duKSA9PiB2b2lkO1xuXG5jaHJvbWUucnVudGltZS5vbk1lc3NhZ2UuYWRkTGlzdGVuZXIoKG1zZzogTXNnLCBfc2VuZGVyLCByZXBseTogUmVwbHkpID0+IHtcbiAgc3dpdGNoIChtc2cudHlwZSkge1xuICAgIGNhc2UgJ1NDT1JFJzpcbiAgICAgIHNjb3JlKG1zZy5qb2IpLnRoZW4ocmVwbHksIChlKSA9PiByZXBseShlcnJvclZlcmRpY3QobXNnLmpvYi5qb2JJZCwgJycsIFN0cmluZyhlKSkpKTtcbiAgICAgIHJldHVybiB0cnVlO1xuXG4gICAgY2FzZSAnU0NPUkVfQ0FOQ0VMJzpcbiAgICAgIHF1ZXVlLmNhbmNlbChtc2cuam9iSWQpO1xuICAgICAgcmV0dXJuIGZhbHNlO1xuXG4gICAgY2FzZSAnREVFUCc6XG4gICAgICBkZWVwKG1zZy5qb2IpLnRoZW4oXG4gICAgICAgIChhKSA9PiByZXBseSh7IG9rOiB0cnVlLCBhbmFseXNpczogYSB9KSxcbiAgICAgICAgKGUpID0+IHJlcGx5KHsgb2s6IGZhbHNlLCBlcnJvcjogZSBpbnN0YW5jZW9mIEVycm9yID8gZS5tZXNzYWdlIDogU3RyaW5nKGUpIH0pLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB0cnVlO1xuXG4gICAgY2FzZSAnREVUQUlMX1NDUkFQRUQnOiB7XG4gICAgICAvLyBTZW50IGJ5IHRoZSBkZXRhaWwgY29udGVudCBzY3JpcHQgaW4gdGhlIGJhY2tncm91bmQgdGFiIHdlIG9wZW5lZC5cbiAgICAgIGNvbnN0IHdhaXRlciA9IGF3YWl0aW5nRGV0YWlsLmdldChtc2cuZGV0YWlsLmpvYklkKTtcbiAgICAgIGlmICh3YWl0ZXIpIHdhaXRlcihtc2cuZGV0YWlsKTtcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG5cbiAgICBjYXNlICdQQVJTRV9QUk9GSUxFJzpcbiAgICAgIGhhbmRsZVBhcnNlUHJvZmlsZShtc2cubWFya2Rvd24pLnRoZW4oXG4gICAgICAgIChyKSA9PiByZXBseSh7IG9rOiB0cnVlLCAuLi5yIH0pLFxuICAgICAgICAoZSkgPT4gcmVwbHkoeyBvazogZmFsc2UsIGVycm9yOiBlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSkgfSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHRydWU7XG5cbiAgICBjYXNlICdHRVRfU0VUVElOR1MnOlxuICAgICAgZ2V0U2V0dGluZ3MoKS50aGVuKHJlcGx5KTtcbiAgICAgIHJldHVybiB0cnVlO1xuXG4gICAgY2FzZSAnR0VUX1NUQVRTJzpcbiAgICAgIGdldFN0YXRzKCkudGhlbihyZXBseSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGNhc2UgJ1JFU0VUX0NBQ0hFJzpcbiAgICAgIFByb21pc2UuYWxsKFtjbGVhckNhY2hlKCksIHJlc2V0U3RhdHMoKV0pLnRoZW4oKCkgPT4gcmVwbHkoeyBvazogdHJ1ZSB9KSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGNhc2UgJ0dFVF9DT1JQVVMnOlxuICAgICAgZ2V0Q29ycHVzKCkudGhlbihyZXBseSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGNhc2UgJ1NFVF9MQUJFTCc6XG4gICAgICBzZXRMYWJlbChtc2cuam9iSWQsIG1zZy5sYWJlbCkudGhlbigoKSA9PiByZXBseSh7IG9rOiB0cnVlIH0pKTtcbiAgICAgIHJldHVybiB0cnVlO1xuXG4gICAgY2FzZSAnUlVOX0ZJVCc6XG4gICAgICBydW5GaXQoKGRvbmUsIHRvdGFsKSA9PiB7XG4gICAgICAgIC8vIEZpcmUtYW5kLWZvcmdldCBwcm9ncmVzczsgdGhlIHBhZ2UgaWdub3JlcyBpdCBpZiBpdCBoYXMgbW92ZWQgb24uXG4gICAgICAgIHZvaWQgY2hyb21lLnJ1bnRpbWUuc2VuZE1lc3NhZ2UoeyB0eXBlOiAnRklUX1BST0dSRVNTJywgZG9uZSwgdG90YWwgfSkuY2F0Y2goKCkgPT4ge30pO1xuICAgICAgfSkudGhlbihcbiAgICAgICAgKHIpID0+IHJlcGx5KHsgb2s6IHRydWUsIC4uLnIgfSksXG4gICAgICAgIChlKSA9PiByZXBseSh7IG9rOiBmYWxzZSwgZXJyb3I6IGUgaW5zdGFuY2VvZiBFcnJvciA/IGUubWVzc2FnZSA6IFN0cmluZyhlKSB9KSxcbiAgICAgICk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGNhc2UgJ0FQUExZX1RIUkVTSE9MRFMnOlxuICAgICAgc2F2ZVNldHRpbmdzKHsgdGhyZXNob2xkczogbXNnLnRocmVzaG9sZHMgfSlcbiAgICAgICAgLy8gQ2FjaGVkIHZlcmRpY3RzIHdlcmUgY29sb3VyZWQgd2l0aCB0aGUgb2xkIGN1dC1vZmZzLCBzbyB0aGV5IG11c3QgZ28uXG4gICAgICAgIC50aGVuKCgpID0+IGNsZWFyQ2FjaGUoKSlcbiAgICAgICAgLnRoZW4oKCkgPT4gcmVwbHkoeyBvazogdHJ1ZSB9KSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGNhc2UgJ0NMRUFSX0xBQkVMUyc6XG4gICAgICBjbGVhckxhYmVscygpLnRoZW4oKCkgPT4gcmVwbHkoeyBvazogdHJ1ZSB9KSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGNhc2UgJ0NMRUFSX0NPUlBVUyc6XG4gICAgICBjbGVhckNvcnB1cygpLnRoZW4oKCkgPT4gcmVwbHkoeyBvazogdHJ1ZSB9KSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcblxuICAgIGRlZmF1bHQ6XG4gICAgICByZXR1cm4gZmFsc2U7XG4gIH1cbn0pO1xuXG5jaHJvbWUucnVudGltZS5vbkluc3RhbGxlZC5hZGRMaXN0ZW5lcihhc3luYyAoZGV0YWlscykgPT4ge1xuICBpZiAoZGV0YWlscy5yZWFzb24gPT09ICdpbnN0YWxsJykgYXdhaXQgY2hyb21lLnJ1bnRpbWUub3Blbk9wdGlvbnNQYWdlKCk7XG59KTtcbiJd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
