import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBackup, mergeCompany, mergeJob, parseBackup, settingsAfterImport, type BackupStores,
} from '../src/shared/backup.ts';
import type { CompanyRecord, JobRecord } from '../src/shared/db.ts';
import { DEFAULT_SETTINGS, type Profile, type Settings, type Stats } from '../src/shared/types.ts';

const job = (over: Partial<JobRecord> = {}): JobRecord => ({
  jobId: '1', title: 'SDET', url: 'https://www.naukri.com/job-listings-1', company: 'Acme',
  companyKey: 'acme', postedBy: null, locations: ['Pune'], experienceText: '4-7 Yrs',
  salaryText: null, skillTags: ['Playwright'], teaser: 'Test', postedAgo: null, colour: 'green',
  fitScore: 2, confidence: 0.8, seniority: 'match', dealbreakerProb: 0.1, reason: '', model: null,
  costUsd: 0, profileVersion: 'v', scoredAt: 10, analysis: null, hrEmails: [], phones: [],
  notes: '', starred: false, savedAt: 5, ...over,
});

const company = (over: Partial<CompanyRecord> = {}): CompanyRecord => ({
  key: 'acme', name: 'Acme', type: 'unknown', typeSource: 'auto', typeReason: '',
  typeStrong: false, typeConfidence: null, hrEmails: [], phones: [], postedBy: [], notes: '',
  jobCount: 1, firstSeenAt: 5, updatedAt: 5, ...over,
});

const profile: Profile = {
  yearsExperience: 7, currentTitle: 'SDET', baseLocation: 'Pune', skillsStrong: ['Playwright'],
  skillsRusty: [], targetRoles: [], companyPreference: null,
  hardConstraints: {
    locationsAllowed: ['Pune'], relocation: false, minSalaryLpa: 28, excludedRoleTypes: [],
    noNightShift: true,
  },
};
const settings: Settings = {
  ...DEFAULT_SETTINGS, apiKey: 'test-key', profileMarkdown: '# Me', profileJson: profile,
  profileVersion: 'v',
};
const stats: Stats = {
  scored: 3, cacheHits: 1, errors: 0, totalCostUsd: 0.1,
  byColour: { green: 1, orange: 1, red: 1, grey: 0 },
};
const analysis = {
  jobId: '1', verdictLine: 'Good', matchedSkills: ['a'], missingSkills: [], seniorityRead: 'ok',
  emphasise: [], coverLine: 'Hi', raw: 'x', analysedAt: 9, profileVersion: 'v', costUsd: 0.01,
};
const stores: BackupStores = {
  jobs: [job({ analysis })],
  companies: [company()],
  cards: [{
    jobId: '1', title: 'SDET', url: 'https://www.naukri.com/job-listings-1', company: 'Acme',
    postedBy: null, companyRating: 4.1, reviewCount: 10, experienceText: null,
    experienceYears: { min: 4, max: 7 }, salaryText: null, salaryLpa: null, workMode: 'Hybrid',
    locations: ['Pune'], skillTags: [], teaser: null, postedAgo: null, seenAt: 8,
  }],
  labels: [{ jobId: '1', label: 'green' }],
  answers: [{
    key: '1:m:v', jobId: '1', model: 'm', profileVersion: 'v',
    answers: {
      fit: { type: 'score', score: 2, probabilities: { '2': 1 }, confidence: 0.9 },
      seniority: { type: 'choice', choice: 'match', probabilities: {} },
      dealbreaker: { type: 'noul', noul: 0.1 },
    },
  }],
  verdicts: [{
    key: '1:v', scoredAt: 10,
    verdict: {
      jobId: '1', colour: 'green', fitScore: 2, confidence: 0.8, seniority: 'match',
      dealbreakerProb: 0.1, reason: 'r', scoredAt: 10, profileVersion: 'v', model: 'm', costUsd: 0,
    },
  }],
  analyses: [{ key: '1:v', analysis }],
  applied: [{ jobId: '1', status: 'applied', via: 'naukri', at: 7 }],
};
const file = (over: Record<string, unknown> = {}) => JSON.stringify({
  ...buildBackup({ settings, stats, stores }, { includeApiKey: true }), ...over,
});

test('a backup round-trips every section unchanged', () => {
  const p = parseBackup(file());
  assert.deepEqual(p.stores, stores);
  assert.deepEqual(p.settings, settings);
  assert.deepEqual(p.stats, stats);
  assert.equal(p.skipped, 0);
});

test('the API key is left out unless asked for', () => {
  const text = JSON.stringify(buildBackup({ settings, stats, stores }, { includeApiKey: false }));
  assert.ok(!text.includes('test-key'));
  assert.equal(parseBackup(text).hasApiKey, false);
});

test('files that are not usable backups are refused', () => {
  assert.throws(() => parseBackup('{"format":'), /not valid JSON/);
  assert.throws(() => parseBackup('[]'), /not a Naukri Job Fit backup/);
  assert.throws(() => parseBackup('{"a":1}'), /not a Naukri Job Fit backup/);
  assert.throws(() => parseBackup(file({ version: 99 })), /newer version/);
  assert.throws(() => parseBackup(file({ stores: { jobs: {} } })), /not a list/);
  assert.throws(() => parseBackup(file({ stores: { jobs: [{ junk: 1 }] } })), /none of its "jobs"/);
});

test('malformed rows and unsafe links are dropped, and counted', () => {
  const p = parseBackup(file({
    stores: { jobs: [job(), job({ jobId: '2', url: 'javascript:alert(1)' }), null] },
  }));
  assert.deepEqual(p.stores.jobs?.map((j) => j.jobId), ['1']);
  assert.equal(p.skipped, 2);
});

test('the Saved jobs export is accepted, and leaves other sections absent', () => {
  const p = parseBackup(JSON.stringify({ exportedAt: 'x', jobs: [job()], companies: [] }));
  assert.deepEqual(Object.keys(p.stores), ['jobs', 'companies']);
  assert.equal(p.settings, null);
});

test('merging a job takes the newest score but keeps notes and stars from both', () => {
  const m = mergeJob(
    job({ scoredAt: 10, notes: 'mine', starred: true, hrEmails: ['a@x.in'] }),
    job({ scoredAt: 20, fitScore: 3, notes: 'theirs', hrEmails: ['b@x.in'], savedAt: 2 }));
  assert.equal(m.fitScore, 3);
  assert.equal(m.notes, 'mine\n\ntheirs');
  assert.equal(m.starred, true);
  assert.deepEqual(m.hrEmails, ['a@x.in', 'b@x.in']);
  assert.equal(m.savedAt, 2);
  assert.deepEqual(mergeJob(m, job({ scoredAt: 20, notes: 'theirs' })).notes, m.notes, 'idempotent');
});

test('merging a company never lets a guess beat a type set by hand', () => {
  const mine = company({ type: 'product', typeSource: 'user', updatedAt: 1 });
  const theirs = company({ type: 'service', typeSource: 'model', updatedAt: 99 });
  assert.equal(mergeCompany(mine, theirs).type, 'product');
  assert.equal(mergeCompany(theirs, mine).type, 'product');
});

test('settings: merge keeps yours, except on a browser with no profile', () => {
  const p = parseBackup(file());
  assert.equal(settingsAfterImport({ ...settings, hideRed: true }, p, 'merge'), null);
  assert.equal(settingsAfterImport(DEFAULT_SETTINGS, p, 'merge')?.profileMarkdown, '# Me');
});

test('settings: replacing from a file without a key keeps the key already here', () => {
  const p = parseBackup(JSON.stringify(
    buildBackup({ settings, stats, stores }, { includeApiKey: false })));
  assert.equal(settingsAfterImport({ ...settings, apiKey: 'here' }, p, 'replace')?.apiKey, 'here');
});

test('relative links from recommended jobs are repaired, not dropped', () => {
  const p = parseBackup(file({
    stores: { jobs: [job({ url: '/job-listings-x-1' }), job({ jobId: '2', url: '' })] },
  }));
  assert.deepEqual(p.stores.jobs?.map((j) => j.url),
    ['https://www.naukri.com/job-listings-x-1', '']);
  assert.equal(p.skipped, 0);
});
