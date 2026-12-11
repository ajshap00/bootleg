import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOpenOffline, candidates, isHealthy } from '../www/core.js';

test('bare host tries port 8000 first, then plain http and https', () => {
  assert.deepEqual(candidates('my-pc'), ['http://my-pc:8000', 'http://my-pc', 'https://my-pc']);
});

test('tailscale ts.net name tries https first', () => {
  assert.deepEqual(candidates(' my-pc.tail1234.ts.net/ '), ['https://my-pc.tail1234.ts.net', 'http://my-pc.tail1234.ts.net:8000']);
});

test('explicit port or scheme is taken as written, origin only', () => {
  assert.deepEqual(candidates('192.168.1.20:8000'), ['http://192.168.1.20:8000']);
  assert.deepEqual(candidates('http://100.101.102.103:8000/library?x=1'), ['http://100.101.102.103:8000']);
  assert.deepEqual(candidates('HTTPS://My-PC.ts.net'), ['https://my-pc.ts.net']);
});

test('garbage gives no candidates', () => {
  for (const bad of ['', '   ', 'my pc', 'ftp://x', 'http://', 'javascript:alert(1)']) assert.deepEqual(candidates(bad), [], bad);
});

test('health must be 200 with ok === true', () => {
  assert.equal(isHealthy(200, { ok: true }), true);
  assert.equal(isHealthy(200, '{"ok":true}'), true);
  assert.equal(isHealthy(200, { ok: 'yes' }), false);
  assert.equal(isHealthy(200, '<html>'), false);
  assert.equal(isHealthy(500, { ok: true }), false);
  assert.equal(isHealthy(undefined, null), false);
});

test('offline open only for the https origin opened before', () => {
  assert.equal(canOpenOffline('https://pc.tail1.ts.net', 'https://pc.tail1.ts.net'), true);
  assert.equal(canOpenOffline('https://pc.tail1.ts.net', null), false);
  assert.equal(canOpenOffline('https://pc.tail1.ts.net', 'https://other.ts.net'), false);
  assert.equal(canOpenOffline('http://pc:8000', 'http://pc:8000'), false);
  assert.equal(canOpenOffline(null, null), false);
});
