import type { Colour, JevAnswer, JevResponse, Thresholds, Verdict } from './types.ts';

// ---------------------------------------------------------------------------
// Pure verdict logic. No network, no chrome APIs - so it is directly testable,
// which matters because these thresholds are the whole product.
// ---------------------------------------------------------------------------

/** Number of levels in the `fit` score question. Jev indexes them from 0. */
export const FIT_LEVELS = 4;
export const FIT_MAX = FIT_LEVELS - 1; // 3

function asScore(a: JevAnswer | undefined) {
  return a && a.type === 'score' ? a : null;
}
function asChoice(a: JevAnswer | undefined) {
  return a && a.type === 'choice' ? a : null;
}
function asNoul(a: JevAnswer | undefined) {
  return a && a.type === 'noul' ? a : null;
}

/**
 * Map Jev's three answers onto a border colour.
 *
 * Order matters:
 *   1. A violated hard constraint is red regardless of how good the fit is -
 *      a perfect job in a city you will not move to is still not a job.
 *   2. Low confidence is GREY, never a colour. A confident-looking green that
 *      the model was unsure about costs a wasted application; an honest grey
 *      costs nothing. Jev also returns {type:'refusal'}, treated the same way.
 *   3. Otherwise the fit score decides, with a floor: never green while the
 *      candidate is under-experienced for the role.
 */
export function decideColour(
  answers: Record<string, JevAnswer>,
  t: Thresholds,
): { colour: Colour; reason: string } {
  const fit = asScore(answers['fit']);
  const seniority = asChoice(answers['seniority']);
  const deal = asNoul(answers['dealbreaker']);

  if (deal && deal.noul > t.dealbreaker) {
    return { colour: 'red', reason: `Hard constraint violated (${Math.round(deal.noul * 100)}% likely)` };
  }
  if (!fit) {
    return { colour: 'grey', reason: 'Model gave no fit score' };
  }
  if (fit.confidence != null && fit.confidence < t.minConfidence) {
    return { colour: 'grey', reason: `Low confidence (${Math.round(fit.confidence * 100)}%) - read it yourself` };
  }

  const s = fit.score;
  const pct = `fit ${s.toFixed(2)}/${FIT_MAX}`;

  if (s >= t.green) {
    if (seniority?.choice === 'under') {
      return { colour: 'orange', reason: `Strong skills (${pct}) but you are under the experience bar` };
    }
    return { colour: 'green', reason: `Strong match (${pct})` };
  }
  if (s >= t.orange) {
    const tail = seniority?.choice === 'over' ? ', and likely a step down' : '';
    return { colour: 'orange', reason: `Partial match (${pct})${tail}` };
  }
  return { colour: 'red', reason: `Poor match (${pct})` };
}

/** Build a Verdict from a raw Jev response. */
export function toVerdict(
  jobId: string,
  res: JevResponse,
  t: Thresholds,
  profileVersion: string,
): Verdict {
  const { colour, reason } = decideColour(res.answers, t);
  const fit = asScore(res.answers['fit']);
  const seniority = asChoice(res.answers['seniority']);
  const deal = asNoul(res.answers['dealbreaker']);

  return {
    jobId,
    colour,
    fitScore: fit ? fit.score : null,
    confidence: fit?.confidence ?? null,
    seniority: (seniority?.choice as Verdict['seniority']) ?? null,
    dealbreakerProb: deal ? deal.noul : null,
    reason,
    scoredAt: Date.now(),
    profileVersion,
    model: res.model,
    costUsd: res.usage?.cost,
  };
}

/** A verdict standing in for a failure, so the UI always has something to show. */
export function errorVerdict(jobId: string, profileVersion: string, reason: string): Verdict {
  return {
    jobId, colour: 'grey', fitScore: null, confidence: null,
    seniority: null, dealbreakerProb: null,
    reason, scoredAt: Date.now(), profileVersion,
  };
}
