import test from 'node:test';
import assert from 'node:assert/strict';
import { createSleepTimer } from '../app/sleep-timer.js';
import { Playback } from '../app/playback.js';

test('deadline modification resets the countdown and pauses only once', () => {
  let now = 1, pauses = 0;
  const timer = createSleepTimer({ selected: () => 'q1', pause: () => pauses++, now: () => now });
  timer.set('15');
  now += 60_000;
  timer.set('30');
  now += 30 * 60_000 - 1;
  assert.equal(timer.poll(), false);
  now++;
  assert.equal(timer.poll(), true);
  assert.equal(timer.poll(), false);
  assert.equal(pauses, 1);
});

test('end-of-track sleep runs before repeat-one or the next queue item', () => {
  let selected = 'a';
  const audio = { pauses: 0, pause() { this.pauses++; }, play() { throw Error('Unexpected auto play'); } };
  const timer = createSleepTimer({ selected: () => selected, pause: () => audio.pause() });
  const state = { queue: [{ uid: 'a' }, { uid: 'b' }], currentIndex: 0, repeatMode: 'one' };
  const player = new Playback({ state, audio, view: { updatePlayPauseUI() {} }, beforeTrackEnd: () => timer.poll(true) });
  assert.equal(timer.set('track'), true);
  player.playNext(true);
  assert.equal(audio.pauses, 1);
  assert.equal(state.currentIndex, 0);
  timer.set('track');
  selected = 'b';
  assert.equal(timer.poll(true), false);
  assert.equal(audio.pauses, 1);
});
