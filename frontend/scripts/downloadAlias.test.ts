// Unit tests for sameRecording (src/features/search/rank.ts), the match that lets a downloaded copy stand in for another id. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Track } from '../src/api/types.ts';
import { sameRecording } from '../src/features/search/rank.ts';

function t(videoId: string, title: string, artist = 'Kanye West', extra: Partial<Track> = {}): Track {
  return { id: videoId, videoId, source: 'ytmusic', title, originalTitle: title, artist, duration: 312, labels: [], ...extra };
}

test('same song under a playlist id and an album id matches', () => {
  assert.ok(sameRecording(t('2ulp_AMut14', 'Stronger'), t('PsO6ZnUZI0g', 'Stronger')));
});

test('feat. tails, junk brackets and artist order do not block a match', () => {
  assert.ok(sameRecording(t('a', 'Flashing Lights (feat. Dwele)', 'Kanye West', { duration: 238 }), t('b', 'Flashing Lights', 'Kanye West', { originalTitle: 'Kanye West - Flashing Lights (Official Audio)', source: 'youtube', duration: 240 })));
  assert.ok(sameRecording(t('a', 'Otis', 'JAŸ-Z, Kanye West'), t('b', 'Otis', 'Kanye West, JAŸ-Z')));
});

test('remix, live, sped up and instrumental never match the original', () => {
  const og = t('a', 'Stronger');
  assert.ok(!sameRecording(og, t('b', 'Stronger (Remix)')));
  assert.ok(!sameRecording(og, t('b', 'Stronger (Live)')));
  assert.ok(!sameRecording(og, t('b', 'Stronger - Live at Glastonbury')));
  assert.ok(!sameRecording(og, t('b', 'Stronger (Sped Up)')));
  assert.ok(!sameRecording(og, t('b', 'Stronger (Instrumental)')));
});

test('duration over 5 s apart, other artist, clean vs explicit or a mixtape segment do not match', () => {
  assert.ok(!sameRecording(t('a', 'Stronger'), t('b', 'Stronger', 'Kanye West', { duration: 320 })));
  assert.ok(!sameRecording(t('a', 'Stronger'), t('b', 'Stronger', 'Daft Punk')));
  assert.ok(!sameRecording(t('a', 'Stronger', 'Kanye West', { explicit: true }), t('b', 'Stronger', 'Kanye West', { explicit: false })));
  assert.ok(!sameRecording(t('a', 'Stronger'), t('mix', 'Stronger', 'Kanye West', { id: 'mix@600', segmentStart: 600, parentVideoId: 'mix' })));
});
