import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insertionIndex, queueMoveOnDrop } from '../app/queue-reorder.js';

test('the row centers excluding the dragged row give its final insertion index', () => {
  const centers = [50, 160, 280];
  assert.equal(insertionIndex(centers, 0), 0);
  assert.equal(insertionIndex(centers, 50), 0);
  assert.equal(insertionIndex(centers, 85), 1);
  assert.equal(insertionIndex(centers, 215), 2);
  assert.equal(insertionIndex(centers, 320), 3);

  const order = ['duplicate-1', 'duplicate-2', 'third', 'fourth'];
  const drop = (uid, y) => queueMoveOnDrop({
    original: order, current: [...order], uid, destination: insertionIndex(centers, y), inside: true
  });
  assert.deepEqual(drop('duplicate-1', 320), { from: 0, to: 3 });
  assert.deepEqual(drop('fourth', 0), { from: 3, to: 0 });
  assert.deepEqual(drop('duplicate-2', 215), { from: 1, to: 2 });
});

test('no move is submitted on an outside drop, changed order or unchanged position', () => {
  const original = ['a', 'b', 'c'];
  const valid = { original, current: [...original], uid: 'b', destination: 2, inside: true };
  assert.equal(queueMoveOnDrop({ ...valid, inside: false }), null);
  assert.equal(queueMoveOnDrop({ ...valid, current: ['a', 'c', 'b'] }), null);
  assert.equal(queueMoveOnDrop({ ...valid, current: ['a', 'b', 'c', 'd'] }), null);
  assert.equal(queueMoveOnDrop({ ...valid, destination: 1 }), null);
  assert.equal(queueMoveOnDrop({ ...valid, destination: -1 }), null);
  assert.equal(queueMoveOnDrop({ ...valid, uid: 'missing' }), null);
});
