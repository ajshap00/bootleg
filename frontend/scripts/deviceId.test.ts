// Connect device id per tab (ensureUniqueDeviceId in src/player/connect.ts). Run: npm test
import './env/player.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const CHANNEL = 'bootleg-connect-device';

/** Another live tab that holds `id` and answers claims for it, as connect.ts does. */
function otherTab(id: string): BroadcastChannel {
  const ch = new BroadcastChannel(CHANNEL);
  ch.onmessage = (e: MessageEvent<{ type: string; id: string }>) => {
    if (e.data.type === 'claim' && e.data.id === id) ch.postMessage({ type: 'taken', id });
  };
  return ch;
}

test('a duplicated tab whose id a live tab holds takes a new id and saves it', async () => {
  const { useConnect, ensureUniqueDeviceId } = await import('../src/player/connect.ts');
  useConnect.setState({ deviceId: 'copiedid1234' });
  const other = otherTab('copiedid1234');
  const mine = new BroadcastChannel(CHANNEL);
  try {
    await ensureUniqueDeviceId(mine, 500);
    const id = useConnect.getState().deviceId;
    assert.notEqual(id, 'copiedid1234');
    assert.equal(sessionStorage.getItem('bootleg-connect-device'), id);
  } finally {
    other.close();
    mine.close();
  }
});

test('with no other tab holding it (a reload), the id is kept', async () => {
  const { useConnect, ensureUniqueDeviceId } = await import('../src/player/connect.ts');
  useConnect.setState({ deviceId: 'reloadedid99' });
  const other = otherTab('someoneelse1');
  const mine = new BroadcastChannel(CHANNEL);
  try {
    await ensureUniqueDeviceId(mine, 100);
    assert.equal(useConnect.getState().deviceId, 'reloadedid99');
  } finally {
    other.close();
    mine.close();
  }
});

test('the first tab answers a later claim and keeps its own id', async () => {
  const { useConnect, ensureUniqueDeviceId } = await import('../src/player/connect.ts');
  useConnect.setState({ deviceId: 'firsttab0001' });
  const mine = new BroadcastChannel(CHANNEL);
  const dup = new BroadcastChannel(CHANNEL);
  try {
    await ensureUniqueDeviceId(mine, 50);
    const answer = new Promise<unknown>((r) => (dup.onmessage = (e) => r(e.data)));
    dup.postMessage({ type: 'claim', id: 'firsttab0001' });
    assert.deepEqual(await answer, { type: 'taken', id: 'firsttab0001' });
    assert.equal(useConnect.getState().deviceId, 'firsttab0001');
  } finally {
    dup.close();
    mine.close();
  }
});
