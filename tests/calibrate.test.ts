import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, fitThresholds, confidenceNote, MISTAKE_COST } from '../src/shared/calibrate.ts';
import type { LabelledCard, Label } from '../src/shared/calibrate.ts';
import { DEFAULT_THRESHOLDS } from '../src/shared/types.ts';
import type { JevAnswer } from '../src/shared/types.ts';

const T = DEFAULT_THRESHOLDS;

/** A card whose Jev answers are a given fit score, with no dealbreaker. */
const card = (jobId: string, score: number, label: Label, confidence = 0.9): LabelledCard => ({
  jobId, label,
  answers: {
    fit: { type: 'score', score, probabilities: {}, confidence } as JevAnswer,
    seniority: { type: 'choice', choice: 'match', probabilities: {} } as JevAnswer,
    dealbreaker: { type: 'noul', noul: 0 } as JevAnswer,
  },
});

test('a perfect agreement costs nothing', () => {
  const r = evaluate([card('1', 2.9, 'green'), card('2', 1.5, 'orange'), card('3', 0.3, 'red')], T);
  assert.equal(r.cost, 0);
  assert.equal(r.exact, 3);
  assert.equal(r.seriousMisses, 0);
});

test('missing a job the user would apply to is the most expensive mistake', () => {
  // Predicted red, user said green.
  const missed = evaluate([card('1', 0.2, 'green')], T);
  // Predicted green, user said red.
  const wasted = evaluate([card('2', 2.9, 'red')], T);
  assert.equal(missed.cost, MISTAKE_COST['red:green']);
  assert.equal(wasted.cost, MISTAKE_COST['green:red']);
  assert.ok(missed.cost > wasted.cost, 'never seeing a good job beats wasting an application');
  assert.equal(missed.seriousMisses, 1);
  assert.equal(wasted.seriousMisses, 1);
});

test('being one step out is cheap and is not a serious miss', () => {
  const r = evaluate([card('1', 1.5, 'green')], T); // orange vs green
  assert.equal(r.cost, 1);
  assert.equal(r.seriousMisses, 0);
});

test('grey costs the same as a near miss, never a full one', () => {
  const r = evaluate([card('1', 2.9, 'red', 0.1)], T); // low confidence -> grey
  assert.equal(r.cost, 1, 'an honest abstention must not be punished like a wrong call');
  assert.equal(r.seriousMisses, 0);
});

test('the confusion matrix counts predicted against actual', () => {
  const r = evaluate([card('1', 2.9, 'green'), card('2', 2.9, 'red'), card('3', 0.1, 'red')], T);
  assert.equal(r.confusion.green.green, 1);
  assert.equal(r.confusion.green.red, 1);
  assert.equal(r.confusion.red.red, 1);
});

// --- fitting --------------------------------------------------------------

test('the fit recovers cut-offs that the defaults get wrong', () => {
  // The user applies to anything at 1.5+. The 2.2 default would call those
  // orange, so the fitter should pull the green line down.
  const cards: LabelledCard[] = [
    card('a', 1.6, 'green'), card('b', 1.8, 'green'), card('c', 2.0, 'green'),
    card('d', 2.5, 'green'), card('e', 1.0, 'orange'), card('f', 1.2, 'orange'),
    card('g', 0.4, 'red'), card('h', 0.1, 'red'),
  ];
  const r = fitThresholds(cards, T);
  assert.ok(r.thresholds.green <= 1.6, `expected green cut-off at or below 1.6, got ${r.thresholds.green}`);
  assert.ok(r.tuned.cost < r.baseline.cost, 'the fit must beat the defaults here');
  assert.ok(r.costSaved > 0);
});

test('the fit never does worse than the thresholds it started from', () => {
  const cards = [card('a', 2.9, 'green'), card('b', 1.5, 'orange'), card('c', 0.2, 'red')];
  const r = fitThresholds(cards, T);
  assert.ok(r.tuned.cost <= r.baseline.cost);
  assert.ok(r.costSaved >= 0);
});

test('the fitted thresholds keep green at or above orange', () => {
  const cards = [card('a', 2.0, 'green'), card('b', 1.0, 'red'), card('c', 2.5, 'green')];
  const r = fitThresholds(cards, T);
  assert.ok(r.thresholds.green >= r.thresholds.orange,
    'a green cut-off below orange would make orange unreachable');
});

test('a dealbreaker forces red whatever the fitted cut-offs are', () => {
  const blocked: LabelledCard = {
    jobId: 'x', label: 'red',
    answers: {
      fit: { type: 'score', score: 3, probabilities: {}, confidence: 0.99 },
      seniority: { type: 'choice', choice: 'match', probabilities: {} },
      dealbreaker: { type: 'noul', noul: 0.95 },
    },
  };
  const r = fitThresholds([blocked, card('b', 2.5, 'green')], DEFAULT_THRESHOLDS);
  assert.equal(evaluate([blocked], r.thresholds).confusion.red.red, 1);
});

test('fitting an empty set does not crash', () => {
  const r = fitThresholds([], T);
  assert.equal(r.tuned.total, 0);
  assert.equal(r.costSaved, 0);
});

test('confidenceNote escalates with sample size', () => {
  assert.equal(confidenceNote(10).level, 'thin');
  assert.equal(confidenceNote(45).level, 'thin');
  assert.equal(confidenceNote(80).level, 'usable');
  assert.equal(confidenceNote(200).level, 'good');
  assert.match(confidenceNote(10).text, /10 labels/);
});
