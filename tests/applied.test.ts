import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { mergeApplied, sentAt, type AppliedRecord } from '../src/shared/applied.ts';
import { readHistory } from '../src/content/extract.ts';

const rec = (over: Partial<AppliedRecord> = {}): AppliedRecord =>
  ({ jobId: '1', status: 'clicked', via: 'naukri', at: 100, ...over });

test('a click becomes applied once Naukri confirms, keeping the time of the click', () => {
  assert.deepEqual(mergeApplied(rec(), rec({ status: 'applied', at: 0 })), rec({ status: 'applied', at: 100 }));
});

test('nothing seen later downgrades an application', () => {
  const done = rec({ status: 'applied' });
  assert.equal(mergeApplied(done, rec({ at: 999 })), done);
  assert.equal(mergeApplied(done, rec({ status: 'applied', at: 999 })), done);
  assert.equal(mergeApplied(rec({ status: 'applied', at: 0 }), rec({ status: 'applied', at: 50 })).at, 50);
});

test('"no" sticks until you press Apply again or Naukri says otherwise', () => {
  const no = rec({ status: 'dismissed', via: 'manual', at: 200 });
  assert.equal(mergeApplied(no, rec({ at: 0 })), no);
  assert.equal(mergeApplied(no, rec({ at: 300 })).status, 'clicked');
  assert.equal(mergeApplied(no, rec({ status: 'applied', at: 0 })).status, 'applied');
});

test('only an "application sent" status dates the application', () => {
  const now = 100 * 86_400_000;
  assert.equal(sentAt('Application sent today', now), now);
  assert.equal(sentAt('Application sent 2 days ago', now), 98 * 86_400_000);
  assert.equal(sentAt('Resume viewed 2 days ago', now), 0);
});

test('the status page yields job ids, and company-site rows stay a question', () => {
  const row = (id: string, status: string) => `<div class="ot__jdTupleContainer jdTupleContainer ">
    ${status ? `<section class="apply-status green-text"><span class="title">${status}</span></section>` : ''}
    <a href="/mock-interview-questions/test?flowType=JD&amp;flowId=${id}&amp;skipRole=true">Mock</a></div>`;
  const { document } = parseHTML(`<body>${row('110926018239', 'Application sent today')}${row('110926018240', '')}
    <div class="jdTupleContainer">no id</div></body>`);
  assert.deepEqual(readHistory(document as unknown as ParentNode, 5), [
    { jobId: '110926018239', status: 'applied', via: 'naukri', at: 5 },
    { jobId: '110926018240', status: 'clicked', via: 'company', at: 0 },
  ]);
});
