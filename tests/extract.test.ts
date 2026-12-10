import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseHTML } from 'linkedom';

import {
  extractCard, extractDetail, jobIdFromUrl,
  parseExperience, parseSalaryLpa, parseLocation, cleanTeaser, SEL,
} from '../src/content/extract.ts';

const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8');

function cardFrom(name: string): Element {
  const { document } = parseHTML(`<body>${fixture(name)}</body>`);
  const el = document.querySelector(SEL.card);
  assert.ok(el, `fixture ${name} has no card matching ${SEL.card}`);
  return el as unknown as Element;
}

// --- parsers --------------------------------------------------------------

test('parseExperience handles ranges, open-ended and undisclosed', () => {
  assert.deepEqual(parseExperience('4-7 Yrs'), { min: 4, max: 7 });
  assert.deepEqual(parseExperience('8-10 Yrs '), { min: 8, max: 10 });
  assert.deepEqual(parseExperience('10+ Yrs'), { min: 10, max: null });
  assert.deepEqual(parseExperience('3 Yrs'), { min: 3, max: 3 });
  assert.equal(parseExperience('Not Disclosed'), null);
  assert.equal(parseExperience(null), null);
  assert.equal(parseExperience(''), null);
});

test('parseSalaryLpa handles lakhs, crores and undisclosed', () => {
  assert.deepEqual(parseSalaryLpa('5-12 Lacs PA'), { min: 5, max: 12 });
  assert.deepEqual(parseSalaryLpa('12 Lacs PA'), { min: 12, max: 12 });
  assert.deepEqual(parseSalaryLpa('1-2 Cr PA'), { min: 100, max: 200 });
  assert.equal(parseSalaryLpa('Not Disclosed'), null);
  assert.equal(parseSalaryLpa(null), null);
});

test('parseLocation splits the work-mode prefix off the locations', () => {
  assert.deepEqual(parseLocation('Hybrid - Hyderabad, Pune, Bengaluru'),
    { workMode: 'Hybrid', locations: ['Hyderabad', 'Pune', 'Bengaluru'] });
  assert.deepEqual(parseLocation('Remote - Pune'),
    { workMode: 'Remote', locations: ['Pune'] });
  assert.deepEqual(parseLocation('Bengaluru'),
    { workMode: null, locations: ['Bengaluru'] });
  // A hyphenated place name must not be mistaken for a work mode.
  assert.deepEqual(parseLocation('Jammu - Kashmir'),
    { workMode: null, locations: ['Jammu - Kashmir'] });
  assert.deepEqual(parseLocation(null), { workMode: null, locations: [] });
});

test('cleanTeaser strips the truncation ellipsis', () => {
  assert.equal(cleanTeaser('Design and develop tests...'), 'Design and develop tests');
  assert.equal(cleanTeaser('  spaced   out  text…  '), 'spaced out text');
  assert.equal(cleanTeaser(null), null);
});

test('jobIdFromUrl reads the trailing id segment', () => {
  assert.equal(
    jobIdFromUrl('https://www.naukri.com/job-listings-sdet-engineer-capgemini-pune-4-to-7-years-031226027866'),
    '031226027866');
  assert.equal(jobIdFromUrl('https://www.naukri.com/job-listings-x-1234567?src=a'), '1234567');
  assert.equal(jobIdFromUrl('https://www.naukri.com/sdet-jobs'), null);
});

// --- card extraction, against HTML captured live from naukri.com -----------

test('extracts a card that discloses salary', () => {
  const job = extractCard(cardFrom('card-with-salary.html'));
  assert.equal(job.jobId, '031226027866');
  assert.equal(job.title, 'Sdet Engineer');
  assert.equal(job.company, 'Capgemini');
  assert.equal(job.companyRating, 3.6);
  assert.equal(job.reviewCount, 61981);
  assert.equal(job.experienceText, '4-7 Yrs');
  assert.deepEqual(job.experienceYears, { min: 4, max: 7 });
  assert.equal(job.salaryText, '5-12 Lacs PA');
  assert.deepEqual(job.salaryLpa, { min: 5, max: 12 });
  assert.equal(job.workMode, 'Hybrid');
  assert.deepEqual(job.locations, ['Pune']);
  assert.equal(job.postedBy, null);
  assert.equal(job.postedAgo, '1 week ago');
  assert.ok(job.url.startsWith('https://www.naukri.com/job-listings-sdet-engineer'));
  assert.deepEqual(job.skillTags, [
    'Automation', 'Software testing', 'API Automation', 'Java',
    'JIRA', 'Rest', 'SDET', 'Rest Assured',
  ]);
  assert.ok(job.teaser?.startsWith('Design and develop scalable'));
  assert.ok(!job.teaser?.endsWith('...'));
});

test('extracts a consultancy card with no rating and no company href', () => {
  const job = extractCard(cardFrom('card-consultancy-no-rating.html'));
  assert.equal(job.jobId, '021226047106');
  assert.equal(job.company, 'Careernet');
  // The staffing firm is surfaced separately so Jev can see it is not the employer.
  assert.equal(job.postedBy, 'Careernet');
  assert.equal(job.companyRating, null);
  assert.equal(job.reviewCount, null);
  assert.equal(job.salaryText, null);
  assert.equal(job.salaryLpa, null);
  assert.equal(job.workMode, null);
  assert.deepEqual(job.locations, ['Bengaluru']);
  assert.deepEqual(job.experienceYears, { min: 8, max: 10 });
  assert.equal(job.skillTags.length, 8);
});

test('extracts a plain card', () => {
  const job = extractCard(cardFrom('card-plain.html'));
  assert.equal(job.jobId, '071226503849');
  assert.equal(job.title, 'Senior Software Development Engineer in Test (SDET)');
  assert.equal(job.company, 'CGI');
  assert.equal(job.companyRating, 3.9);
  assert.deepEqual(job.experienceYears, { min: 2, max: 9 });
  assert.equal(job.postedAgo, '3 days ago');
  assert.ok(job.skillTags.includes('Selenium'));
});

test('extractCard refuses an element with no job id', () => {
  const { document } = parseHTML('<body><div class="srp-jobtuple-wrapper"></div></body>');
  const el = document.querySelector('.srp-jobtuple-wrapper') as unknown as Element;
  assert.throws(() => extractCard(el), /no data-job-id/);
});

// --- detail extraction ----------------------------------------------------
// The hashed suffixes below are the real ones observed on naukri.com. The
// point of this test is that extraction survives them changing, because
// DETAIL_SEL matches only the stable middle segment.

const DETAIL_URL =
  'https://www.naukri.com/job-listings-sdet-engineer-capgemini-pune-4-to-7-years-031226027866';

const detailHtml = (hash: string) => `<body>
  <section class="styles_job-details__QASCt">
    <h1 class="styles_jd-header-title__rZwM1_${hash}">Sdet Engineer</h1>
    <div class="styles_jd-header-comp-name__MvqAI_${hash}"><a href="/x">Capgemini</a></div>
    <div class="styles_jhc__exp__k_giM_${hash}"><span>4 - 7 years</span></div>
    <div class="styles_jhc__salary__jdfEC_${hash}"><span>5-12 Lacs PA</span></div>
    <div class="styles_jhc__location__W_pVs_${hash}"><span>Pune</span></div>
    <div class="styles_JDC__dang-inner-html__h0K4t_${hash}">
      <p>Design and develop scalable automated test frameworks and test scripts.</p>
      <ul><li>Build API automation with Rest Assured</li><li>Own CI pipelines in Jenkins</li></ul>
      <p>Collaborate with developers to shift testing left and raise release confidence.</p>
    </div>
    <div class="styles_other-details__oEN4O_${hash}">
      <div class="styles_details__Y424J_${hash}">Role: <span>Quality Assurance</span></div>
      <div class="styles_details__Y424J_${hash}">Industry Type: <span>IT Services</span></div>
      <div class="styles_details__Y424J_${hash}">Employment Type: <span>Full Time, Permanent</span></div>
    </div>
    <div class="styles_key-skill__GIPn__${hash}">
      <a>Rest Assured</a><a>Java</a><a>SDET</a><a>Rest Assured</a>
    </div>
  </section></body>`;

test('extracts a rendered detail page', () => {
  const { document } = parseHTML(detailHtml('h0K4t'));
  const d = extractDetail(document as unknown as ParentNode, DETAIL_URL);
  assert.ok(d, 'expected a detail object');
  assert.equal(d.jobId, '031226027866');
  assert.equal(d.title, 'Sdet Engineer');
  assert.equal(d.company, 'Capgemini');
  assert.equal(d.experienceText, '4 - 7 years');
  assert.equal(d.salaryText, '5-12 Lacs PA');
  assert.equal(d.locationText, 'Pune');
  assert.match(d.description, /Design and develop scalable/);
  assert.match(d.description, /Build API automation/);
  // Block markup becomes newlines, so paragraphing survives for the LLM.
  assert.ok(d.description.includes('\n'), 'expected paragraph breaks');
  assert.deepEqual(d.keySkills, ['Rest Assured', 'Java', 'SDET']); // de-duped
  assert.equal(d.meta['Role'], 'Quality Assurance');
  assert.equal(d.meta['Employment Type'], 'Full Time, Permanent');
});

test('detail extraction survives a change of CSS-module hash', () => {
  // Same markup, different build hash: this is what a Naukri redeploy does.
  const { document } = parseHTML(detailHtml('ZZZZ9'));
  const d = extractDetail(document as unknown as ParentNode, DETAIL_URL);
  assert.ok(d, 'selectors must not depend on the hash suffix');
  assert.equal(d.title, 'Sdet Engineer');
  assert.match(d.description, /shift testing left/);
});

test('extractDetail returns null when the page has not hydrated', () => {
  // This is what fetch() of a detail URL actually gives: an empty shell.
  const { document } = parseHTML('<body><div id="root"></div></body>');
  assert.equal(extractDetail(document as unknown as ParentNode, DETAIL_URL), null);
});

test('extractDetail returns null while the JD is still rendering', () => {
  const { document } = parseHTML(
    '<body><div class="styles_JDC__dang-inner-html__h0K4t">loading</div></body>');
  assert.equal(extractDetail(document as unknown as ParentNode, DETAIL_URL), null);
});
