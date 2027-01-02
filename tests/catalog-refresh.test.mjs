import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshCandidate } from '../app/catalog-refresh-selection.js';

test('Refresh favors frequently played stale artists and skips recently checked ones', () => {
  const now = 200_000_000;
  const a = { externalIds: { youtube: 'a' }, plays: [1, 2, 3] };
  const b = { externalIds: { youtube: 'b' }, plays: [1] };
  assert.equal(refreshCandidate([b, a], {}, now), a);
  assert.equal(refreshCandidate([b, a], { a: now }, now), b);
  assert.equal(refreshCandidate([a], { a: now }, now), undefined);
});
