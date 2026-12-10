import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heuristicScore } from '../src/shared/heuristic.ts';
import type { JobCard, Profile } from '../src/shared/types.ts';

const profile: Profile = {
  yearsExperience: 7,
  currentTitle: 'Senior QA Automation Engineer',
  baseLocation: 'Pune',
  skillsStrong: ['Playwright', 'TypeScript', 'Python', 'pytest', 'Docker', 'PostgreSQL'],
  skillsRusty: ['Selenium', 'Java', 'Jenkins'],
  hardConstraints: {
    locationsAllowed: ['Pune', 'Remote'],
    relocation: false,
    minSalaryLpa: 28,
    excludedRoleTypes: ['manual qa', 'support'],
    noNightShift: true,
  },
  targetRoles: ['SDET'],
  companyPreference: 'product',
};

const card = (over: Partial<JobCard> = {}): JobCard => ({
  jobId: '1', title: 'SDET', url: 'u', company: 'Acme', postedBy: null,
  companyRating: null, reviewCount: null, experienceText: '5-9 Yrs',
  experienceYears: { min: 5, max: 9 }, salaryText: null, salaryLpa: null,
  workMode: null, locations: ['Pune'], skillTags: [], teaser: null, postedAgo: null,
  ...over,
});

test('full skill overlap scores at the top of the range', () => {
  const r = heuristicScore(card({ skillTags: ['Playwright', 'TypeScript', 'Docker'] }), profile);
  assert.equal(r.fitScore, 3);
  assert.equal(r.missing.length, 0);
});

test('no overlap scores zero', () => {
  const r = heuristicScore(card({ skillTags: ['COBOL', 'Mainframe', 'JCL'] }), profile);
  assert.equal(r.fitScore, 0);
  assert.equal(r.matched.length, 0);
  assert.equal(r.missing.length, 3);
});

test('rusty skills count half, and are labelled as such', () => {
  const strong = heuristicScore(card({ skillTags: ['Playwright'] }), profile);
  const rusty = heuristicScore(card({ skillTags: ['Selenium'] }), profile);
  assert.equal(strong.fitScore, 3);
  assert.equal(rusty.fitScore, 1.5, 'knowing Selenium years ago is not using Playwright now');
  assert.match(rusty.matched[0] ?? '', /rusty/);
});

test('multi-word tags match on any token', () => {
  const r = heuristicScore(card({ skillTags: ['Playwright Automation'] }), profile);
  assert.equal(r.fitScore, 3);
});

test('common aliases are treated as the same skill', () => {
  assert.equal(heuristicScore(card({ skillTags: ['TS'] }), profile).fitScore, 3);
  assert.equal(heuristicScore(card({ skillTags: ['Postgres'] }), profile).fitScore, 3);
});

test('generic noise words do not count as matches', () => {
  // "Software testing" and "Development" are on nearly every QA listing and
  // say nothing about fit. They must not inflate the score.
  const r = heuristicScore(card({ skillTags: ['Software testing', 'Development'] }), profile);
  assert.equal(r.fitScore, 0);
});

test('a card with no tags falls back to the title', () => {
  const r = heuristicScore(card({ skillTags: [], title: 'Python Developer' }), profile);
  assert.ok(r.fitScore > 0, 'the title is weak signal but better than none');
});

// --- seniority ------------------------------------------------------------

test('under the stated minimum is flagged', () => {
  const r = heuristicScore(card({ experienceYears: { min: 10, max: 15 } }), profile);
  assert.equal(r.seniority, 'under');
});

test('inside the stated range is a match', () => {
  assert.equal(heuristicScore(card({ experienceYears: { min: 5, max: 9 } }), profile).seniority, 'match');
});

test('well above the range is over, but a small overshoot is not', () => {
  assert.equal(heuristicScore(card({ experienceYears: { min: 1, max: 3 } }), profile).seniority, 'over');
  // 7 years against a 2-5 range is normal, not a step down.
  assert.equal(heuristicScore(card({ experienceYears: { min: 2, max: 5 } }), profile).seniority, 'match');
});

// --- hard constraints -----------------------------------------------------

test('a disallowed location with no relocation is a dealbreaker', () => {
  const r = heuristicScore(card({ locations: ['Chennai'] }), profile);
  assert.ok(r.dealbreakerProb > 0.6);
});

test('an allowed location is not a dealbreaker', () => {
  assert.equal(heuristicScore(card({ locations: ['Pune'] }), profile).dealbreakerProb, 0);
});

test('a remote job satisfies a Remote allowance', () => {
  const r = heuristicScore(card({ locations: ['Chennai'], workMode: 'Remote' }), profile);
  assert.equal(r.dealbreakerProb, 0);
});

test('a disclosed salary below the floor is a dealbreaker', () => {
  const r = heuristicScore(card({ salaryLpa: { min: 8, max: 14 } }), profile);
  assert.ok(r.dealbreakerProb > 0.6);
});

test('an undisclosed salary is NOT a dealbreaker', () => {
  // Most Indian listings omit salary. Treating silence as a violation would
  // turn the whole page red and make the extension useless.
  const r = heuristicScore(card({ salaryText: null, salaryLpa: null }), profile);
  assert.equal(r.dealbreakerProb, 0);
});

test('a salary range topping out above the floor is fine', () => {
  assert.equal(heuristicScore(card({ salaryLpa: { min: 20, max: 35 } }), profile).dealbreakerProb, 0);
});

test('an excluded role type is a dealbreaker', () => {
  const r = heuristicScore(card({ title: 'Manual QA Engineer' }), profile);
  assert.ok(r.dealbreakerProb > 0.6);
});

test('the worst violation wins when several apply', () => {
  const r = heuristicScore(
    card({ locations: ['Chennai'], title: 'Manual QA Tester', salaryLpa: { min: 5, max: 9 } }),
    profile);
  assert.equal(r.dealbreakerProb, 0.9);
});

test('relocation acceptable removes the location dealbreaker', () => {
  const mobile: Profile = { ...profile, hardConstraints: { ...profile.hardConstraints, relocation: true } };
  assert.equal(heuristicScore(card({ locations: ['Chennai'] }), mobile).dealbreakerProb, 0);
});
