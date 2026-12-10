import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideColour, toVerdict, errorVerdict } from '../src/shared/verdict.ts';
import { buildRequest } from '../src/background/jev.ts';
import { DEFAULT_THRESHOLDS } from '../src/shared/types.ts';
import type { JevAnswer, JevResponse, JobCard, Profile } from '../src/shared/types.ts';

const T = DEFAULT_THRESHOLDS;

const fit = (score: number, confidence = 0.8): JevAnswer =>
  ({ type: 'score', score, probabilities: {}, confidence });
const sen = (choice: string, confidence = 0.8): JevAnswer =>
  ({ type: 'choice', choice, probabilities: {}, confidence });
const deal = (noul: number): JevAnswer => ({ type: 'noul', noul });

const A = (o: Partial<Record<string, JevAnswer>>) => o as Record<string, JevAnswer>;

// --- colour mapping -------------------------------------------------------

test('a strong fit with matching seniority is green', () => {
  const r = decideColour(A({ fit: fit(2.41), seniority: sen('match'), dealbreaker: deal(0.04) }), T);
  assert.equal(r.colour, 'green');
  assert.match(r.reason, /Strong match/);
});

test('a mid fit is orange', () => {
  assert.equal(decideColour(A({ fit: fit(1.6), seniority: sen('match'), dealbreaker: deal(0.1) }), T).colour, 'orange');
});

test('a weak fit is red', () => {
  assert.equal(decideColour(A({ fit: fit(0.7), seniority: sen('match'), dealbreaker: deal(0.1) }), T).colour, 'red');
});

test('a violated hard constraint is red even with a perfect fit', () => {
  const r = decideColour(A({ fit: fit(3.0, 0.99), seniority: sen('match'), dealbreaker: deal(0.95) }), T);
  assert.equal(r.colour, 'red', 'a great job in a city you will not move to is still not a job');
  assert.match(r.reason, /Hard constraint/);
});

test('a dealbreaker just under the threshold does not force red', () => {
  assert.equal(decideColour(A({ fit: fit(2.5), seniority: sen('match'), dealbreaker: deal(0.59) }), T).colour, 'green');
});

test('low confidence is grey, never a colour', () => {
  const r = decideColour(A({ fit: fit(2.9, 0.3), seniority: sen('match'), dealbreaker: deal(0.0) }), T);
  assert.equal(r.colour, 'grey', 'a shaky green costs a wasted application');
  assert.match(r.reason, /Low confidence/);
});

test('a refusal is grey', () => {
  const r = decideColour(A({ fit: { type: 'refusal' }, dealbreaker: deal(0.1) }), T);
  assert.equal(r.colour, 'grey');
});

test('missing answers are grey, not red', () => {
  assert.equal(decideColour(A({}), T).colour, 'grey');
});

test('a dealbreaker still wins when confidence is low', () => {
  // Constraint violations are factual, not a matter of fit confidence.
  const r = decideColour(A({ fit: fit(2.9, 0.1), dealbreaker: deal(0.9) }), T);
  assert.equal(r.colour, 'red');
});

test('never green while under-experienced, however strong the skills', () => {
  const r = decideColour(A({ fit: fit(2.8), seniority: sen('under'), dealbreaker: deal(0.05) }), T);
  assert.equal(r.colour, 'orange');
  assert.match(r.reason, /under the experience bar/);
});

test('being over-qualified is flagged in an orange reason', () => {
  const r = decideColour(A({ fit: fit(1.5), seniority: sen('over'), dealbreaker: deal(0.05) }), T);
  assert.equal(r.colour, 'orange');
  assert.match(r.reason, /step down/);
});

test('absent confidence is treated as usable, not as low', () => {
  const a: JevAnswer = { type: 'score', score: 2.5, probabilities: {} };
  assert.equal(decideColour(A({ fit: a, seniority: sen('match'), dealbreaker: deal(0) }), T).colour, 'green');
});

test('thresholds are honoured when customised', () => {
  const strict = { ...T, green: 2.9 };
  assert.equal(decideColour(A({ fit: fit(2.5), seniority: sen('match'), dealbreaker: deal(0) }), strict).colour, 'orange');
});

test('boundary scores land on the inclusive side', () => {
  assert.equal(decideColour(A({ fit: fit(T.green), seniority: sen('match'), dealbreaker: deal(0) }), T).colour, 'green');
  assert.equal(decideColour(A({ fit: fit(T.orange), seniority: sen('match'), dealbreaker: deal(0) }), T).colour, 'orange');
});

// --- verdict assembly -----------------------------------------------------

test('toVerdict carries through score, cost and model', () => {
  const res: JevResponse = {
    model: 'typesafe/jev-1.14',
    answers: { fit: fit(2.41, 0.78), seniority: sen('match', 0.79), dealbreaker: deal(0.04) },
    usage: { input_tokens: 1180, output_tokens: 0, cost: 0.0000496 },
  };
  const v = toVerdict('123', res, T, 'abc123');
  assert.equal(v.jobId, '123');
  assert.equal(v.colour, 'green');
  assert.equal(v.fitScore, 2.41);
  assert.equal(v.confidence, 0.78);
  assert.equal(v.seniority, 'match');
  assert.equal(v.dealbreakerProb, 0.04);
  assert.equal(v.costUsd, 0.0000496);
  assert.equal(v.model, 'typesafe/jev-1.14');
  assert.equal(v.profileVersion, 'abc123');
});

test('errorVerdict is grey and keeps the reason', () => {
  const v = errorVerdict('9', 'v1', 'rate limited');
  assert.equal(v.colour, 'grey');
  assert.equal(v.fitScore, null);
  assert.equal(v.reason, 'rate limited');
});

// --- request construction -------------------------------------------------

const profile: Profile = {
  yearsExperience: 7,
  currentTitle: 'Senior QA Automation Engineer',
  baseLocation: 'Pune',
  skillsStrong: ['Playwright', 'TypeScript'],
  skillsRusty: ['Selenium'],
  hardConstraints: {
    locationsAllowed: ['Pune', 'Remote'],
    relocation: false,
    minSalaryLpa: 28,
    excludedRoleTypes: ['manual QA'],
    noNightShift: true,
  },
  targetRoles: ['SDET'],
  companyPreference: 'product',
};

const job: JobCard = {
  jobId: '1', title: 'SDET', url: 'u', company: 'Acme', postedBy: null,
  companyRating: 4.1, reviewCount: 10, experienceText: '4-7 Yrs',
  experienceYears: { min: 4, max: 7 }, salaryText: null, salaryLpa: null,
  workMode: 'Hybrid', locations: ['Pune'], skillTags: ['Playwright', 'TypeScript'],
  teaser: 'Build test frameworks', postedAgo: '1 day ago',
};

test('buildRequest produces the three question types Jev expects', () => {
  const r = buildRequest(job, profile, 'typesafe/jev-1.14');
  assert.equal(r.model, 'typesafe/jev-1.14');
  assert.equal(r.questions['fit']?.type, 'score');
  assert.equal(r.questions['seniority']?.type, 'choice');
  assert.equal(r.questions['dealbreaker']?.type, 'noul');

  const f = r.questions['fit'];
  assert.ok(f?.type === 'score' && Array.isArray(f.criteria));
  assert.equal(f.criteria.length, 4, 'four levels -> score runs 0..3');

  const s = r.questions['seniority'];
  assert.ok(s?.type === 'choice');
  assert.deepEqual(Object.keys(s.criteria), ['under', 'match', 'over']);

  const d = r.questions['dealbreaker'];
  assert.ok(d?.type === 'noul');
  assert.deepEqual(Object.keys(d.criteria).sort(), ['false', 'true']);
});

test("buildRequest inlines the candidate's hard constraints into the question", () => {
  const d = buildRequest(job, profile, 'm').questions['dealbreaker'];
  assert.ok(d?.type === 'noul');
  assert.match(d.instructions, /Pune or Remote/);
  assert.match(d.instructions, /NOT acceptable/);
  assert.match(d.instructions, /28 LPA/);
  assert.match(d.instructions, /manual QA/);
  assert.match(d.instructions, /night shifts/);
  // Undisclosed salary must not be read as a violation.
  assert.match(d.criteria.false, /Undisclosed salary is NOT a violation/);
});

test('buildRequest tells the model the description is only an excerpt', () => {
  const r = buildRequest(job, profile, 'm') as { state: { note: string } };
  assert.match(r.state.note, /only a short excerpt/);
});

test('buildRequest omits empty optional job fields rather than sending nulls', () => {
  const bare: JobCard = { ...job, postedBy: null, salaryText: null, companyRating: null, teaser: null, postedAgo: null };
  const state = buildRequest(bare, profile, 'm').state as { job: Record<string, unknown> };
  assert.ok(!('posted_by_staffing_firm' in state.job) || state.job['posted_by_staffing_firm'] === undefined);
  assert.equal(state.job['salary'], 'not disclosed');
  assert.ok(!JSON.stringify(state.job).includes('null'), 'nulls waste tokens and add noise');
});
