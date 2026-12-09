import assert from 'node:assert/strict';
import { test } from 'node:test';
import { googleOcrDraft } from '../src/lib/googleReceiptOcr.ts';
import type { AppState } from '../src/lib/types.ts';

const state = { persons: [] } as unknown as AppState;
test('only labelled total, unambiguous currency and real date are prefilled', () => {
  const d = googleOcrDraft('商戶：測試商店\n2026年12月07日\nSubtotal HKD 44.00\nTOTAL HKD 49.50', state, 'trip-a');
  assert.equal(d.store, '測試商店');
  assert.equal(d.total, 49.5);
  assert.equal(d.currency, 'HKD');
  assert.equal(d.date, '2026-12-07');
  assert.equal(d.tripId, 'trip-a');
  assert.equal(d.note?.includes('Subtotal'), false);
});
test('competing totals, impossible dates, and only implicit currency leave fields unfilled', () => {
  const d = googleOcrDraft('2026-02-30\n合計 ¥1,000\n合計 ¥1,100', state, 'trip-b');
  assert.ok(Number.isNaN(d.total));
  assert.equal(d.currency, undefined);
  assert.equal(d.store, '');
  assert.equal(d.date, '');
});

test('mixed receipts bind currency to their labelled total, never to a card footer', () => {
  const kr = googleOcrDraft('합계 12,000원\nCard display currency: USD', state, 'kr');
  assert.equal(kr.total, 12000);
  assert.equal(kr.currency, 'KRW');
  const japanese = googleOcrDraft('合計 ¥1,234\nCard display currency: KRW', state, 'jp');
  assert.ok(Number.isNaN(japanese.total));
  assert.equal(japanese.currency, undefined);
  const yen = googleOcrDraft('合計 1,234円\nCard display currency: KRW', state, 'jp');
  assert.equal(yen.total, 1234);
  assert.equal(yen.currency, 'JPY');
  const mixed = googleOcrDraft('TOTAL HKD 100.00\nGRAND TOTAL USD 13.00', state, 'mixed');
  assert.ok(Number.isNaN(mixed.total));
  assert.equal(mixed.currency, undefined);
  const conflicting = googleOcrDraft('TOTAL HKD 100.00 USD', state, 'mixed');
  assert.ok(Number.isNaN(conflicting.total));
  assert.equal(conflicting.currency, undefined);
});
