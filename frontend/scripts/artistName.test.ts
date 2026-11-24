// Unit tests for src/features/home/artistName.ts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { albumIdentity, primaryArtist } from '../src/features/home/artistName.ts';

test('splits real multi-artist credits', () => {
  assert.equal(primaryArtist('Birdman, Lil Wayne'), 'Birdman');
  assert.equal(primaryArtist('Drake & Future'), 'Drake');
  assert.equal(primaryArtist('Skrillex x Diplo'), 'Skrillex');
  assert.equal(primaryArtist('Kanye West feat. Jay-Z'), 'Kanye West');
  assert.equal(primaryArtist('A$AP Rocky ft. Drake'), 'A$AP Rocky');
});

test('keeps one name when an article follows the separator', () => {
  assert.equal(primaryArtist('Tyler, The Creator'), 'Tyler, The Creator');
  assert.equal(primaryArtist('Tyler, The Creator, Kali Uchis'), 'Tyler, The Creator');
  assert.equal(primaryArtist('Bob Marley & The Wailers'), 'Bob Marley & The Wailers');
});

test('a known (cached) artist name wins when the credit starts with it', () => {
  assert.equal(primaryArtist('Earth, Wind & Fire', 'Earth, Wind & Fire'), 'Earth, Wind & Fire');
  assert.equal(primaryArtist('Earth, Wind & Fire, The Emotions', 'Earth, Wind & Fire'), 'Earth, Wind & Fire');
  assert.equal(primaryArtist('Birdman, Lil Wayne', 'Lil Wayne'), 'Birdman');
});

test('album identity folds case, punctuation and featured artists', () => {
  assert.equal(albumIdentity('channel ORANGE', 'Frank Ocean'), albumIdentity('Channel Orange', 'Frank Ocean, Earl Sweatshirt'));
  assert.notEqual(albumIdentity('Blonde', 'Frank Ocean'), albumIdentity('Blonde', 'Someone Else'));
  assert.equal(albumIdentity('Blonde', null), null);
});
