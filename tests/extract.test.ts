import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseHTML } from 'linkedom';

import {
  extractCard, extractDetail, jobIdFromUrl,
  parseExperience, parseSalaryLpa, parseLocation, cleanTeaser, layoutOf,
  ANY_CARD, SEL, REC_SEL,
} from '../src/content/extract.ts';

const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8');

function cardFrom(name: string): Element {
  const { document } = parseHTML(`<body>${fixture(name)}</body>`);
  const el = document.querySelector(ANY_CARD);
  assert.ok(el, `fixture ${name} has no card matching ${ANY_CARD}`);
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

// --- recommended-jobs layout ---------------------------------------------
//
// /mnjuser/recommendedjobs uses Naukri's older `jobTuple` markup. These
// fixtures are real cards captured from a logged-in session.

test('ANY_CARD matches a recommended-jobs card, SEL.card does not', () => {
  const { document } = parseHTML(`<body>${fixture('rec-card-with-rating.html')}</body>`);
  assert.equal(document.querySelectorAll(SEL.card).length, 0,
    'the SRP selector must not match the older layout');
  assert.equal(document.querySelectorAll(REC_SEL.card).length, 1);
  assert.equal(document.querySelectorAll(ANY_CARD).length, 1);
});

test('layoutOf tells the two apart', () => {
  assert.equal(layoutOf(cardFrom('rec-card-with-rating.html')), 'recommended');
  assert.equal(layoutOf(cardFrom('card-with-salary.html')), 'srp');
});

test('extracts a recommended-jobs card in full', () => {
  const c = extractCard(cardFrom('rec-card-with-rating.html'));
  assert.match(c.jobId, /^\d+$/);
  assert.ok(c.title.length > 3, `title was ${JSON.stringify(c.title)}`);
  assert.ok(c.company.length > 1, `company was ${JSON.stringify(c.company)}`);
  // The company name must not swallow the rating and review count that sit
  // beside it in the same wrapper.
  assert.doesNotMatch(c.company, /rating|reviews/i);
  // The card's own href is site-relative; saved as-is it would not open elsewhere.
  assert.match(c.url, /^https:\/\/www\.naukri\.com\/job-listings-/);
  assert.ok(c.experienceText, 'experience missing');
  assert.ok(c.locations.length > 0, 'locations missing');
  assert.ok(c.skillTags.length > 0, 'skill tags missing');
  assert.ok(c.postedAgo, 'postedAgo missing');
});

test('recommended-jobs teaser is the description, not the exp/salary row', () => {
  const c = extractCard(cardFrom('rec-card-with-rating.html'));
  assert.ok(c.teaser, 'teaser missing');
  // `.job-desc` means the teaser on the SRP but the exp/salary/location row
  // here. Getting this wrong silently feeds the model the wrong text.
  assert.doesNotMatch(c.teaser!, /^\s*\d+-\d+\s*Yrs/i,
    `teaser picked up the exp row: ${c.teaser}`);
});

test('recommended-jobs card without a rating still extracts', () => {
  const c = extractCard(cardFrom('rec-card-no-rating.html'));
  assert.equal(c.companyRating, null);
  assert.ok(c.title.length > 3);
  assert.ok(c.company.length > 1, `company was ${JSON.stringify(c.company)}`);
  assert.ok(c.experienceText, 'experience missing');
});

test('recommended-jobs consultancy listing yields company and postedBy apart', () => {
  const c = extractCard(cardFrom('rec-card-no-rating.html'));
  // The hiring company and the staffing firm are two different fields; the
  // model is told who is actually hiring, so these must not be conflated.
  assert.ok(c.postedBy, 'postedBy missing on a consultancy listing');
  assert.doesNotMatch(c.postedBy!, /^posted by/i, 'the prefix should be stripped');
  assert.notEqual(c.company, c.postedBy);
  assert.doesNotMatch(c.company, /^posted by/i);
});

test('a direct-employer recommended card has no postedBy', () => {
  const c = extractCard(cardFrom('rec-card-with-rating.html'));
  assert.equal(c.postedBy, null);
});

test('a repeated "Posted by <same company>" is still a staffing signal', () => {
  // Naukri renders this line only for recruiter/consultancy postings, and
  // often repeats the company name in it. The line's presence is the signal
  // (it reaches Jev as posted_by_staffing_firm), so it must survive.
  const html = `<article class="jobTuple" data-job-id="1">
      <p class="title" title="QA Engineer">QA Engineer</p>
      <a class="jt-title-link" href="/job-listings-x-1">QA Engineer</a>
      <div class="companyInfo">
        <span class="companyWrapper">
          <button class="subTitle" title="Pratiti Technologies">Pratiti Technologies</button>
        </span>
        <button title="Posted by PRATITI technologies">Posted by PRATITI technologies</button>
      </div>
      <ul class="job-desc"><li class="experience">3-5 Yrs</li>
        <li class="salary">Not disclosed</li><li class="location">Pune</li></ul>
      <ul class="tags"><li>Selenium</li></ul>
    </article>`;
  const { document } = parseHTML(`<body>${html}</body>`);
  const c = extractCard(document.querySelector(ANY_CARD) as unknown as Element);
  assert.equal(c.company, 'Pratiti Technologies');
  assert.equal(c.postedBy, 'PRATITI technologies', 'the staffing signal must survive');
});

test('recommended-jobs consultancy keeps the hiring firm and the poster apart', () => {
  const html = `<article class="jobTuple" data-job-id="2">
      <p class="title" title="QA Engineer">QA Engineer</p>
      <a class="jt-title-link" href="/job-listings-x-2">QA Engineer</a>
      <div class="companyInfo">
        <span class="companyWrapper">
          <span class="subTitle" title="Top B2B MNC">Top B2B MNC</span>
        </span>
        <button title="Posted by Kaizen Sra Technologies">Posted by Kaizen Sra Technologies</button>
      </div>
      <ul class="job-desc"><li class="experience">3-5 Yrs</li>
        <li class="salary">Not disclosed</li><li class="location">Pune</li></ul>
      <ul class="tags"><li>Selenium</li></ul>
    </article>`;
  const { document } = parseHTML(`<body>${html}</body>`);
  const c = extractCard(document.querySelector(ANY_CARD) as unknown as Element);
  assert.equal(c.company, 'Top B2B MNC');
  assert.equal(c.postedBy, 'Kaizen Sra Technologies');
});
