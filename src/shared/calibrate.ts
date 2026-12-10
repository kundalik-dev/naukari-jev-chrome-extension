import type { Colour, JevAnswer, Thresholds } from './types.ts';
import { decideColour } from './verdict.ts';

// ---------------------------------------------------------------------------
// Threshold fitting. Pure: no network, no chrome APIs, no DOM — so the same
// code runs in the extension page, in the Node CLI, and in tests.
//
// Jev returns a fit score from 0 to 3. Something has to decide where green
// stops and orange begins. Rather than guess, fit those cut-offs to labels
// the user assigned to real cards themselves.
// ---------------------------------------------------------------------------

export type Label = 'green' | 'orange' | 'red';

export interface LabelledCard {
  jobId: string;
  label: Label;
  answers: Record<string, JevAnswer>;
}

/**
 * Not all mistakes cost the same, so plain accuracy is the wrong thing to
 * maximise. Calling a job red when the user would apply means they never see
 * it — the worst outcome. Calling a job green when they would skip costs them
 * an application. Being one step out is cheap.
 */
export const MISTAKE_COST: Record<string, number> = {
  'green:green': 0, 'orange:orange': 0, 'red:red': 0,
  'green:orange': 1, 'orange:green': 1, 'orange:red': 1, 'red:orange': 1,
  'red:green': 5,   // predicted red, user would apply -> opportunity missed
  'green:red': 3,   // predicted green, user would skip -> time wasted
};

/**
 * Grey is an abstention, not a wrong answer. Charge it the same as being one
 * step out, so the fitter neither chases grey nor punishes honest doubt.
 */
export const GREY_COST = 1;

export interface Evaluation {
  cost: number;
  exact: number;
  seriousMisses: number;
  total: number;
  /** confusion[predicted][actual] */
  confusion: Record<Colour, Record<Label, number>>;
}

const emptyConfusion = (): Evaluation['confusion'] => ({
  green: { green: 0, orange: 0, red: 0 },
  orange: { green: 0, orange: 0, red: 0 },
  red: { green: 0, orange: 0, red: 0 },
  grey: { green: 0, orange: 0, red: 0 },
});

export function evaluate(cards: LabelledCard[], t: Thresholds): Evaluation {
  const confusion = emptyConfusion();
  let cost = 0, exact = 0, seriousMisses = 0;

  for (const c of cards) {
    const { colour } = decideColour(c.answers, t);
    const key = `${colour}:${c.label}`;
    const mistake = MISTAKE_COST[key] ?? 0;

    cost += colour === 'grey' ? GREY_COST : mistake;
    if (colour === c.label) exact++;
    if (colour !== 'grey' && mistake >= 3) seriousMisses++;
    confusion[colour][c.label]++;
  }
  return { cost, exact, seriousMisses, total: cards.length, confusion };
}

export interface FitResult {
  thresholds: Thresholds;
  tuned: Evaluation;
  baseline: Evaluation;
  /** How much the fit improved on the thresholds it started from. */
  costSaved: number;
}

const CONFIDENCE_STEPS = [0, 0.3, 0.4, 0.5, 0.6];
const DEALBREAKER_STEPS = [0.5, 0.6, 0.7, 0.8];

/**
 * Exhaustive grid search. Roughly 37k combinations over a few hundred cards
 * is a few hundred milliseconds in a browser — fast enough that there is no
 * reason to be cleverer, and an exhaustive search cannot get stuck the way a
 * hill climb can.
 */
export function fitThresholds(cards: LabelledCard[], startFrom: Thresholds): FitResult {
  const baseline = evaluate(cards, startFrom);
  let best: { thresholds: Thresholds; tuned: Evaluation } | null = null;

  for (let g = 0.6; g <= 3.0001; g += 0.05) {
    for (let o = 0.1; o <= g + 0.0001; o += 0.05) {
      for (const minConfidence of CONFIDENCE_STEPS) {
        for (const dealbreaker of DEALBREAKER_STEPS) {
          const thresholds: Thresholds = {
            green: Math.round(g * 100) / 100,
            orange: Math.round(o * 100) / 100,
            minConfidence,
            dealbreaker,
          };
          const tuned = evaluate(cards, thresholds);
          // Tie-break on exact agreement so that, between two equally cheap
          // threshold sets, the sharper one wins.
          if (
            !best ||
            tuned.cost < best.tuned.cost ||
            (tuned.cost === best.tuned.cost && tuned.exact > best.tuned.exact)
          ) {
            best = { thresholds, tuned };
          }
        }
      }
    }
  }

  if (!best) return { thresholds: startFrom, tuned: baseline, baseline, costSaved: 0 };
  return { ...best, baseline, costSaved: baseline.cost - best.tuned.cost };
}

/**
 * How far to trust a fit. Below ~60 labels the thresholds can easily be an
 * artefact of which cards happened to be labelled.
 */
export function confidenceNote(n: number): { level: 'thin' | 'usable' | 'good'; text: string } {
  if (n < 30) return { level: 'thin', text: `${n} labels is too few to fit thresholds. Aim for 60 or more.` };
  if (n < 60) return { level: 'thin', text: `${n} labels is thin — these numbers may be an artefact of the sample.` };
  if (n < 120) return { level: 'usable', text: `${n} labels is a usable sample. More will tighten it.` };
  return { level: 'good', text: `${n} labels is a solid sample.` };
}
