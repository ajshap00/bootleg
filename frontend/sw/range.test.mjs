// Run: node --test sw/   (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRange, rangeResponse } from './range.js';

const SIZE = 1000;
const BODY = new Uint8Array(SIZE).map((_, i) => i % 251);
const cached = () => new Response(new Blob([BODY], { type: 'audio/mp4' }), { headers: { 'Content-Type': 'audio/mp4' } });

test('parseRange forms', () => {
  assert.equal(parseRange(null, SIZE), null);
  assert.deepEqual(parseRange('bytes=0-1', SIZE), { start: 0, end: 1 });
  assert.deepEqual(parseRange('bytes=500-', SIZE), { start: 500, end: 999 });
  assert.deepEqual(parseRange('bytes=900-5000', SIZE), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=-100', SIZE), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=-5000', SIZE), { start: 0, end: 999 });
  assert.equal(parseRange('bytes=0-1,5-6', SIZE), null);
  assert.equal(parseRange('bytes=-', SIZE), null);
  assert.equal(parseRange('items=0-1', SIZE), null);
  assert.equal(parseRange('bytes=5-1', SIZE), 'unsatisfiable');
  assert.equal(parseRange('bytes=1000-', SIZE), 'unsatisfiable');
  assert.equal(parseRange('bytes=-0', SIZE), 'unsatisfiable');
});

test('Safari bytes=0-1 probe', async () => {
  const r = await rangeResponse(cached(), 'bytes=0-1');
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), `bytes 0-1/${SIZE}`);
  assert.equal(r.headers.get('content-length'), '2');
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.equal(r.headers.get('content-type'), 'audio/mp4');
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), BODY.slice(0, 2));
});

test('mid-file and open-ended ranges return exact bytes', async () => {
  const mid = await rangeResponse(cached(), 'bytes=300-599');
  assert.equal(mid.status, 206);
  assert.equal(mid.headers.get('content-range'), `bytes 300-599/${SIZE}`);
  assert.deepEqual(new Uint8Array(await mid.arrayBuffer()), BODY.slice(300, 600));
  const open = await rangeResponse(cached(), 'bytes=990-');
  assert.deepEqual(new Uint8Array(await open.arrayBuffer()), BODY.slice(990));
  const suffix = await rangeResponse(cached(), 'bytes=-10');
  assert.equal(suffix.headers.get('content-range'), `bytes 990-999/${SIZE}`);
});

test('no Range is a full 200, unsatisfiable is 416', async () => {
  const full = await rangeResponse(cached(), null);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-length'), String(SIZE));
  assert.equal(full.headers.get('content-range'), null);
  assert.equal((await full.arrayBuffer()).byteLength, SIZE);
  const bad = await rangeResponse(cached(), 'bytes=2000-');
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get('content-range'), `bytes */${SIZE}`);
});
