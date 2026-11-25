// Unit tests for the nav highlight rules in src/layout/nav.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAV_ITEMS, SECONDARY_NAV_ITEMS, activeSidebarTo, activeTabTo, popSlide, pushSlide } from '../src/layout/nav.ts';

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

test('pushSlide: detail screens push, section roots and same-path changes do not, links up the hierarchy go back', () => {
  assert.equal(pushSlide('/library', '/playlist/3', false), 'push');
  assert.equal(pushSlide('/album/a', '/artist/b', false), 'push');
  assert.equal(pushSlide('/playlist/3', '/library', false), 'none');
  assert.equal(pushSlide('/library', '/library', false), 'none');
  assert.equal(pushSlide('/', '/search', true), 'none');
  // Stats and Settings: pushed screens on mobile, sidebar sections on desktop.
  assert.equal(pushSlide('/library', '/stats', false), 'push');
  assert.equal(pushSlide('/library', '/stats', true), 'none');
  assert.equal(pushSlide('/', '/settings', false), 'push');
  assert.equal(pushSlide('/', '/settings', true), 'none');
  assert.equal(pushSlide('/stats/artist/x', '/stats', false), 'back');
  assert.equal(pushSlide('/library/liked', '/library', false), 'none');
  assert.equal(pushSlide('/library', '/login', false), 'none');
});

test('popSlide: only history entries that slid in slide on back/forward', () => {
  assert.equal(popSlide(true, true), 'back');
  assert.equal(popSlide(false, true), 'push');
  assert.equal(popSlide(true, false), 'none');
});
