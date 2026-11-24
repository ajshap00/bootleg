// Unit tests for the nav highlight rules in src/layout/nav.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAV_ITEMS, SECONDARY_NAV_ITEMS, activeSidebarTo, activeTabTo } from '../src/layout/nav.ts';

const all = [...NAV_ITEMS, ...SECONDARY_NAV_ITEMS];

test('mobile: a deep link before any tab lights nothing; pushed screens keep the tab they came from', () => {
  assert.equal(activeTabTo(NAV_ITEMS, '/album/x'), null);
  assert.equal(activeTabTo(NAV_ITEMS, '/library'), '/library');
  assert.equal(activeTabTo(NAV_ITEMS, '/playlist/3'), '/library');
  assert.equal(activeTabTo(NAV_ITEMS, '/search'), '/search');
  assert.equal(activeTabTo(NAV_ITEMS, '/artist/y'), '/search');
});

test('desktop: most specific match, else the tab the user came from; playlist rows light alone', () => {
  assert.equal(activeSidebarTo(all, '/'), '/');
  assert.equal(activeSidebarTo(all, '/album/x'), '/');
  assert.equal(activeSidebarTo(all, '/playlist/3', true), null);
  assert.equal(activeSidebarTo(all, '/stats/artist/abc'), '/stats');
  assert.equal(activeSidebarTo(all, '/artist/y'), '/stats');
  assert.equal(activeSidebarTo(all, '/statsx'), '/stats');
  assert.equal(activeSidebarTo(all, '/library'), '/library');
  assert.equal(activeSidebarTo(all, '/settings', true), null);
  assert.equal(activeSidebarTo(all, '/album/z'), '/library');
});
