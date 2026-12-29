import assert from 'node:assert/strict';
import { FIT, MAX_ZOOM, movePhoto, photoFrame, readFromTop, safePhotoUrl } from '../../contracts/receipt-view';
import { readPrivatePhoto } from '../../contracts/private-photo';
import type { Receipt } from '../../contracts/ledger-types';

const plain = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6ZKAAAAAASUVORK5CYII=';
const png = 'data:image/png;base64,' + plain;
assert.equal(safePhotoUrl('data:image/jpeg;base64,\n' + png), png);
assert.equal(safePhotoUrl(plain), 'data:image/jpeg;base64,' + plain);
assert.equal(safePhotoUrl('https://photos.example.invalid/roll 4.jpg'), 'https://photos.example.invalid/roll%204.jpg');
for (const unsafe of ['', '/me', './images', '//unsafe.example.invalid', 'https://user:secret@example.invalid/image',
  'http://example.invalid', 'https://examp\nle.invalid/', 'file:///a.png', 'data:image/svg+xml;base64,' + plain,
  'data:text/html;base64,' + plain, 'javascript:void(0)', 'blob:internal', 'A'.repeat(5_000_001)]) {
  assert.equal(safePhotoUrl(unsafe), '');
  assert.equal(safePhotoUrl(unsafe, png), png);
}
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.00001);
let count = 0;
for (const [vw, vh] of [[270, 180], [320, 444], [393, 644], [704, 259], [1260, 890]]) {
  for (const [width, height] of [[480, 3130], [240, 890], [1800, 720], [800, 800], [1, 1], [5, 15000]]) {
    const box = { viewport: { width: vw, height: vh }, image: { width, height } };
    for (const turns of [0, 1, 2, 3]) {
      const first = { ...FIT, turns };
      const frame = photoFrame(box, turns);
      close(Math.max(frame.width / vw, frame.height / vh), 1);
      const reading = readFromTop(box, turns);
      close(reading.scale, Math.min(MAX_ZOOM, vw / frame.width));
      close(reading.y, Math.max(0, reading.scale * frame.height - vh) / 2);
      for (let i = 0; i < 50; i++) {
        const moved = movePhoto(box, first, i / 5, { x: 0, y: 0 }, { x: Math.sin(i) * 4000, y: Math.cos(i) * 4000 });
        assert.ok(moved.scale >= 1 && moved.scale <= MAX_ZOOM);
        assert.ok(Math.abs(moved.x) <= Math.max(0, frame.width * moved.scale - vw) / 2);
        assert.ok(Math.abs(moved.y) <= Math.max(0, frame.height * moved.scale - vh) / 2);
        const fit = movePhoto(box, moved, 1);
        close(fit.x, 0); close(fit.y, 0);
        count++;
      }
    }
  }
}
const point = { x: 10, y: -20 };
const box = { viewport: { width: 320, height: 320 }, image: { width: 100, height: 100 } };
assert.deepEqual(movePhoto(box, FIT, 2, point), { x: -10, y: 20, turns: 0, scale: 2 });

const receipt = { id: 'local', supabaseId: 'entry', ownerId: 'owner', supabasePhotoPath: 'owner/file.jpg' } as Receipt;
const row = { receipt_id: 'entry', owner_id: 'owner', storage_path: 'owner/file.jpg', storage_bucket: 'receipt-photos' };
const origin = 'https://fixture.supabase.co';
const base = origin + '/storage/v1/object/sign/receipt-photos/';
let signed = 0, fetched = 0;
const data = (value: unknown) => Promise.resolve({ data: value, error: null });
const gateway = {
  origin, lookup: () => data(row),
  sign: async () => {
    signed++;
    return { data: { signedUrl: base + 'owner/file.jpg?token=demo' }, error: null };
  },
};
const signal = new AbortController().signal;
const old = globalThis.fetch;
try {
  globalThis.fetch = async () => { fetched++; throw new Error('Unexpected I/O'); };
  for (const changed of [null, [], {}, { ...row, owner_id: 'other' }, { ...row, receipt_id: 'another' },
    { ...row, storage_bucket: 'other' }, ...['owner2/file.jpg', 'owner/../file.jpg', 'owner/file.jpg#hash',
      'owner/%2e%2e/file.jpg', 'owner/other.jpg'].map(storage_path => ({ ...row, storage_path }))]) {
    await assert.rejects(readPrivatePhoto({ ...gateway, lookup: () => data(changed) }, receipt, signal));
  }
  const abort = new AbortController();
  const read = readPrivatePhoto({ ...gateway, lookup: () => new Promise(() => {}) }, receipt, abort.signal);
  abort.abort();
  await assert.rejects(read, { name: 'AbortError' });
  assert.equal(signed, 0);
  for (const signedUrl of ['https://example.invalid/image.jpg', base + 'owner/file.jpg', base + 'owner/another.jpg?token=demo',
    base.replace('fixture', 'other') + 'owner/file.jpg?token=demo']) {
    await assert.rejects(readPrivatePhoto({ ...gateway, sign: async () => ({ data: { signedUrl }, error: null }) }, receipt, signal));
  }
  assert.equal(fetched, 0);
} finally { globalThis.fetch = old; }
console.log('Photo contracts passed: ' + count + ' viewport, rotation and pan cases; invalid URLs, leases, metadata and cancellation.');
