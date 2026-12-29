import test from 'node:test';
import assert from 'node:assert/strict';
import { insertPlayNextOrder, restoreUpcomingOrder } from '../app/playback-queue.js';

test('restore uses queue occurrences, retains appends, and honors Play Next after a skipped item', () => {
  const entries = ['a', 'b', 'c', 'd', 'next', 'added'].map(uid => ({ uid, id: uid === 'c' ? 'a' : uid }));
  const [a,b,c,d,next,added] = entries;
  const original = [a.uid, b.uid, c.uid, d.uid];
  const upcoming = [d,a,b];
  insertPlayNextOrder(original, upcoming, next);
  original.push(added.uid);
  assert.deepEqual(restoreUpcomingOrder([next,d,a,added], original), [next,a,d,added]);
});
