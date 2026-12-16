import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  companyEvidence, companyKey, extractEmails, extractPhones, formatPhone, inferCompanyType,
  isPendingAnalysis, mergeList, type CompanyRecord, type JobRecord,
} from '../src/shared/db.ts';

/** A saved company row with sensible defaults, so each test states only what it tests. */
function co(over: Partial<CompanyRecord> = {}): CompanyRecord {
  return {
    key: 'acme', name: 'Acme', type: 'unknown', typeSource: 'auto', typeReason: '',
    typeStrong: false, typeConfidence: null, hrEmails: [], phones: [], postedBy: [],
    notes: '', jobCount: 1, firstSeenAt: 0, updatedAt: 0, ...over,
  };
}

function job(over: Partial<JobRecord> = {}): JobRecord {
  return {
    jobId: '1', title: 'SDET', url: 'https://x/1', company: 'Acme', companyKey: 'acme',
    postedBy: null, locations: ['Pune'], experienceText: '4-7 Yrs', salaryText: null,
    skillTags: ['Playwright'], teaser: 'Test things', postedAgo: null, colour: 'green',
    fitScore: 2, confidence: 0.8, seniority: 'match', dealbreakerProb: 0.1, reason: '',
    model: null, costUsd: 0, profileVersion: 'v', scoredAt: 0, analysis: null,
    hrEmails: [], phones: [], notes: '', starred: false, savedAt: 0, ...over,
  };
}

// --- company identity -----------------------------------------------------

test('companyKey collapses legal suffixes so one company is one row', () => {
  const want = 'infosys';
  for (const name of ['Infosys', 'Infosys Ltd', 'Infosys Limited', 'INFOSYS PVT LTD',
    'Infosys Private Limited', '  Infosys,  Ltd. ', 'Infosys India Pvt Ltd']) {
    assert.equal(companyKey(name), want, name);
  }
});

test('companyKey normalises punctuation and ampersands', () => {
  assert.equal(companyKey('Larsen & Toubro'), 'larsen and toubro');
  assert.equal(companyKey("Macy's Tech"), "macy's tech");
  assert.equal(companyKey('Tata  Consultancy   Services'), 'tata consultancy services');
});

test('companyKey strips suffixes only from the end', () => {
  // "Limited Brands" must not become "Brands".
  assert.equal(companyKey('Limited Brands'), 'limited brands');
  assert.equal(companyKey('Co Operative Bank'), 'co operative bank');
});

test('companyKey keeps distinct companies distinct', () => {
  assert.notEqual(companyKey('Infosys'), companyKey('Infosys BPM'));
});

// --- contact mining -------------------------------------------------------

test('extractEmails finds HR addresses in JD prose', () => {
  const jd = 'Interested candidates share your CV at Priya.Sharma@acme-tech.co.in or hr@acme.com.';
  assert.deepEqual(extractEmails(jd), ['priya.sharma@acme-tech.co.in', 'hr@acme.com']);
});

test('extractEmails drops Naukri plumbing and dead ends', () => {
  const jd = 'apply@naukri.com noreply@acme.com support@ambitionbox.com real.hr@acme.com';
  assert.deepEqual(extractEmails(jd), ['real.hr@acme.com']);
});

test('extractEmails deduplicates case variants', () => {
  assert.deepEqual(extractEmails('HR@Acme.com and hr@acme.com'), ['hr@acme.com']);
});

test('extractPhones normalises every way an Indian mobile gets written', () => {
  for (const written of ['9876543210', '+91 9876543210', '+91-98765-43210',
    '91 98765 43210', '09876543210', 'call 98765 43210 now']) {
    assert.deepEqual(extractPhones(written), ['9876543210'], written);
  }
});

test('extractPhones ignores numbers that are not mobiles', () => {
  // Salary figures, years, PIN codes and requisition ids all live in a JD.
  const jd = 'CTC 2500000 per annum, 5 years exp, PIN 411014, req 12345, landline 02041234567';
  assert.deepEqual(extractPhones(jd), []);
});

test('extractPhones rejects placeholder runs', () => {
  assert.deepEqual(extractPhones('9999999999'), []);
});

test('formatPhone is readable and reversible', () => {
  assert.equal(formatPhone('9876543210'), '+91 98765 43210');
  assert.equal(formatPhone('9876543210').replace(/\D/g, '').slice(2), '9876543210');
});

// --- company typing -------------------------------------------------------

test('a contract engagement beats every other signal', () => {
  const r = inferCompanyType({
    company: 'Acme Products',
    text: 'Work on our flagship SaaS platform. This is a 12 months contract, contract to hire.',
  });
  assert.equal(r.type, 'c2h');
});

test('known IT-services firms are typed by name alone', () => {
  for (const name of ['Infosys Ltd', 'Tata Consultancy Services', 'Wipro', 'Cognizant']) {
    assert.equal(inferCompanyType({ company: name }).type, 'service', name);
  }
});

test('a staffing firm listing for someone else is a service engagement', () => {
  const r = inferCompanyType({ company: 'Big Product Co', postedBy: 'TalentHub Staffing' });
  assert.equal(r.type, 'service');
  assert.match(r.reason, /TalentHub/);
});

test('postedBy repeating the company name is not a staffing signal', () => {
  // Naukri prints "Posted by <company>" on plain listings too.
  const r = inferCompanyType({ company: 'Acme Ltd', postedBy: 'Acme Limited' });
  assert.notEqual(r.type, 'service');
});

test('product wording types a product company', () => {
  const r = inferCompanyType({
    company: 'Acme',
    text: 'Join our product engineering team and own our B2B SaaS platform end to end.',
  });
  assert.equal(r.type, 'product');
});

test('thin text stays unknown rather than guessing product', () => {
  const r = inferCompanyType({ company: 'Acme Solutions', text: 'QA Engineer. 4-7 yrs. Pune.' });
  assert.equal(r.type, 'unknown');
});

test('mergeList keeps order and drops duplicates', () => {
  assert.deepEqual(mergeList(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);
});

// --- how decisive the rules were -----------------------------------------

test('decisive rules are marked strong', () => {
  assert.equal(inferCompanyType({ company: 'Infosys' }).strong, true);
  assert.equal(inferCompanyType({ company: 'Acme', postedBy: 'TalentHub Staffing' }).strong, true);
  assert.equal(inferCompanyType({ company: 'Acme', text: 'contract to hire' }).strong, true);
});

test('loose keyword guesses are marked weak, so the model can settle them', () => {
  const svc = inferCompanyType({ company: 'Acme', text: 'You will work at our client location.' });
  assert.equal(svc.type, 'service');
  assert.equal(svc.strong, false);

  const prod = inferCompanyType({ company: 'Acme', text: 'Own our B2B SaaS platform.' });
  assert.equal(prod.type, 'product');
  assert.equal(prod.strong, false);
});

test('no signal at all is weak and unknown', () => {
  const r = inferCompanyType({ company: 'Acme', text: 'QA Engineer. Pune.' });
  assert.equal(r.type, 'unknown');
  assert.equal(r.strong, false);
});

// --- who still needs analysing -------------------------------------------

test('an untyped company is pending', () => {
  assert.equal(isPendingAnalysis(co({ type: 'unknown' })), true);
});

test('a weak keyword guess is pending — it is exactly what the model is for', () => {
  assert.equal(isPendingAnalysis(co({ type: 'product', typeStrong: false })), true);
});

test('a decisive rule is already settled', () => {
  assert.equal(isPendingAnalysis(co({ type: 'service', typeStrong: true })), false);
});

test("a type the user set is never re-analysed, even when it is unknown", () => {
  assert.equal(isPendingAnalysis(co({ type: 'unknown', typeSource: 'user', typeStrong: true })), false);
  assert.equal(isPendingAnalysis(co({ type: 'product', typeSource: 'user' })), false);
});

test('a company the model already settled is not paid for twice', () => {
  assert.equal(isPendingAnalysis(co({ type: 'service', typeSource: 'model', typeConfidence: 0.9 })), false);
});

// --- what gets sent to the model -----------------------------------------

test('companyEvidence gathers only that company\'s postings', () => {
  const jobs = [job({ jobId: '1' }), job({ jobId: '2', companyKey: 'other', company: 'Other' })];
  const e = companyEvidence(co(), jobs);
  assert.equal(e.total_postings_seen, 1);
  assert.equal(e.postings.length, 1);
  assert.equal(e.postings[0]?.title, 'SDET');
});

test('companyEvidence caps the postings it sends but still reports the true count', () => {
  const jobs = Array.from({ length: 11 }, (_, i) => job({ jobId: String(i) }));
  const e = companyEvidence(co(), jobs);
  assert.equal(e.total_postings_seen, 11);
  assert.equal(e.postings.length, 6);
});

test('companyEvidence passes contact domains, not the addresses themselves', () => {
  const e = companyEvidence(co({ hrEmails: ['priya@acme.com', 'hr@acme.com'] }), [job()]);
  assert.deepEqual(e.hiring_contact_domains, ['acme.com']);
});

test('companyEvidence omits empty fields rather than sending nulls', () => {
  const e = companyEvidence(co(), [job({ salaryText: null, teaser: null })]);
  assert.equal(e.postings[0]?.salary, undefined);
  assert.equal(e.postings[0]?.description_excerpt, undefined);
  assert.equal(e.listed_by_other_firms, undefined);
  assert.equal(e.hiring_contact_domains, undefined);
});

test('companyEvidence includes a full-description read when one was paid for', () => {
  const analysis = {
    jobId: '1', verdictLine: '', matchedSkills: [], missingSkills: [], seniorityRead: '',
    emphasise: [], coverLine: '', raw: 'Deputation to a BFSI client in Pune.',
    analysedAt: 0, profileVersion: 'v',
  };
  const e = companyEvidence(co(), [job({ analysis })]);
  assert.match(String(e.postings[0]?.full_description_notes), /BFSI/);
});
