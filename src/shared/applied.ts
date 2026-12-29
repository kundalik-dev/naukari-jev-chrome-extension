// ---------------------------------------------------------------------------
// Which jobs you applied to. Pure rules; nothing here touches the DOM.
//
// The evidence is of two strengths and must not be confused. Naukri saying
// "Applied" is a fact. A click on an Apply button is only an intention: the
// questionnaire may be abandoned, and nobody but you knows what happened on a
// company's own site. So a click is stored as a question, never as an answer.
// ---------------------------------------------------------------------------

export interface AppliedRecord {
  jobId: string;
  /**
   * applied   - Naukri says so, or you did.
   * clicked   - an Apply button was pressed; not known to have gone through.
   * dismissed - you said you did not apply.
   */
  status: 'applied' | 'clicked' | 'dismissed';
  via: 'naukri' | 'company' | 'manual';
  /** When you applied (or clicked), epoch ms. 0 when it is not known. */
  at: number;
}

/** Fold newly seen evidence into what is stored. Returns `prev` if it adds nothing. */
export function mergeApplied(prev: AppliedRecord | undefined, next: AppliedRecord): AppliedRecord {
  if (!prev) return next;
  if (next.status === 'applied') {
    // The click that led here knows the time better than a later sighting does.
    if (prev.status === 'applied') return prev.at || !next.at ? prev : { ...prev, at: next.at };
    return { ...next, at: (prev.status === 'clicked' && prev.at) || next.at };
  }
  // Pressing Apply again after saying "no" is a new question. An undated
  // sighting is the same old one, and must not keep asking.
  if (prev.status === 'dismissed' && next.status === 'clicked' && next.at > prev.at) return next;
  if (prev.status === 'clicked' && next.status === 'dismissed') return next;
  return prev;
}

const DAY = 86_400_000;
const UNIT: Record<string, number> = { day: DAY, week: 7 * DAY, month: 30 * DAY };

/**
 * "Application sent 2 days ago" -> a timestamp. Other statuses ("Resume viewed
 * 2 days ago") date something else, so they give 0: applied, date unknown.
 */
export function sentAt(status: string, now: number): number {
  const m = /application sent (?:(today)|(yesterday)|(\d+) (day|week|month)s? ago)/i.exec(status);
  if (!m) return 0;
  if (m[1]) return now;
  if (m[2]) return now - DAY;
  return now - Number(m[3]) * UNIT[m[4]!.toLowerCase()]!;
}
