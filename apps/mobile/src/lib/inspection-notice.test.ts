import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectionNotice, type InspectionNoticeInput } from './inspection-notice.ts';

const result = (status: InspectionNoticeInput['status'], warnings: string[] = [], products: unknown[] = []) =>
  inspectionNotice({ status, warnings, products });

test('successful product evidence remains available and receives no failure notice', () => {
  assert.equal(result('ok', ['merchant-reported-snapshot'], [{}]), null);
});

test('temporary inspection failure is not presented as a successfully inspected empty page', () => {
  const notice = result('unavailable', ['source-network-error'])!;
  assert.match(notice.en, /could not be checked.*now/);
  assert.match(notice.ar, /تعذّر فحص.*الآن/);
  assert.doesNotMatch(notice.en, /no .*details.*found/);
});

test('source access limits and robots policies get a source-access explanation', () => {
  for (const warning of ['source-access-limited', 'source-robots-directive', 'robots-blocked']) {
    const notice = result('blocked', [warning])!;
    assert.match(notice.en, /source limits inspection/);
    assert.match(notice.ar, /المصدر يقيّد الفحص/);
  }
});

test('unsafe link rejections never suggest opening the rejected destination', () => {
  for (const warning of ['blocked-address', 'blocked-url', 'invalid-url']) {
    const notice = result('blocked', ['source-access-limited', warning])!;
    assert.match(notice.en, /cannot be checked safely/);
    assert.match(notice.ar, /بأمان/);
    assert.doesNotMatch(notice.en, /open|read the original/);
    assert.doesNotMatch(notice.ar, /افتح|فتح|قراءة المصدر/);
  }
  const unknown = result('blocked', ['new-access-policy'])!;
  assert.doesNotMatch(unknown.en, /open|read the original/);
});

test('unsupported content is distinct from a parsed page with no supported product data', () => {
  for (const warning of ['unsupported-content-type', 'unsupported-content-encoding']) {
    const notice = result('unsupported', [warning])!;
    assert.match(notice.en, /format is not supported/);
    assert.match(notice.ar, /تنسيق.*غير مدعوم/);
  }
  const empty = result('unsupported', ['merchant-reported-snapshot'])!;
  assert.match(empty.en, /page was checked.*could not read product details/);
  assert.match(empty.ar, /فُحصت الصفحة/);
  assert.deepEqual(result('ok'), empty, 'defensive ok-empty wording does not invent product evidence');
});

test('social and unclassified unsupported pages retain honest link-only behavior', () => {
  const social = result('unsupported', ['social-link-only'])!;
  assert.match(social.en, /not inspected as verified product offers/);
  assert.match(social.ar, /لا تُفحص.*مؤكدة/);
  const unsupported = result('unsupported')!;
  assert.match(unsupported.en, /does not support inspecting/);
  assert.doesNotMatch(unsupported.en, /page was checked/);
});

test('unavailable catalog inspection uses a reported wait only for a matching rate-limit response', async () => {
  const { parseInspectResponse } = await import('./api.ts');
  const base = { status: 'unavailable', warnings: ['catalog-detail-rate-limited'],
    observedAt: new Date().toISOString(), sourceUrl: 'https://www.aya.app/products/mwt5284', products: [] };
  for (const seconds of [-1, 1.5, '120', 31536001, null, undefined]) {
    const parsed = parseInspectResponse({ ...base, retryAfterSeconds: seconds });
    assert.equal(parsed.retryAfterSeconds, undefined);
    assert.match(inspectionNotice(parsed)!.en, /limit/i);
    assert.doesNotMatch(inspectionNotice(parsed)!.en, /minute|second|NaN/i);
  }
  const zero = parseInspectResponse({ ...base, retryAfterSeconds: 0 });
  assert.equal(zero.retryAfterSeconds, 0);
  assert.doesNotMatch(inspectionNotice(zero)!.en, /wait|minute|second/i);
  const other = parseInspectResponse({ ...base, warnings: ['source-network-error'], retryAfterSeconds: 120 });
  assert.equal(other.retryAfterSeconds, undefined);
  assert.doesNotMatch(inspectionNotice(other)!.en, /minute|second/i);
});
