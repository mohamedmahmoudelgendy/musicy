import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureQueueUids, insertPlayNextOrder, moveShuffleOccurrence, randomizedOrder, reconcileShuffleOrder, restoreUpcomingOrder, sameTrackList } from '../app/playback-queue.js';

test('restore uses queue occurrences, retains appends, and honors Play Next after a skipped item', () => {
  const entries = ['a', 'b', 'c', 'd', 'next', 'added'].map(uid => ({ uid, id: uid === 'c' ? 'a' : uid }));
  const [a,b,c,d,next,added] = entries;
  const original = [a.uid, b.uid, c.uid, d.uid];
  const upcoming = [d,a,b];
  insertPlayNextOrder(original, upcoming, next);
  original.push(added.uid);
  assert.deepEqual(restoreUpcomingOrder([next,d,a,added], original), [next,a,d,added]);
});


test('queue shuffle helpers retain duplicate occurrences and deliberate move order', () => {
  const queue = [{uid:'history', id:'a'}, {uid:'first', id:'a'}, {uid:'later', id:'b'}, {uid:'added', id:'b'}];
  const order = reconcileShuffleOrder(queue, ['missing','first','history','later']);
  assert.deepEqual(order, ['first','history','later','added']);
  const moved = [queue[0],queue[1],queue[3],queue[2]];
  const edited = moveShuffleOccurrence(order,moved,'added',-1);
  assert.deepEqual(restoreUpcomingOrder(moved.slice(1),edited), [queue[1],queue[3],queue[2]]);
  const repaired = [{uid:'x'},{uid:'x'},{}];
  ensureQueueUids(repaired);
  assert.equal(new Set(repaired.map(t=>t.uid)).size,3);
  assert.deepEqual(randomizedOrder(queue,()=>0),[queue[1],queue[2],queue[3],queue[0]]);
  assert.equal(sameTrackList(queue,[queue[1],queue[2],queue[0],queue[3]]),true);
  assert.equal(sameTrackList(queue,[...queue.slice(1),queue[2]]),false);
});
