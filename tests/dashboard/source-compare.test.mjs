import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignSource } from '../../src/dashboard/web/source-compare.js';

const brief = rows => rows.map(({ original, candidate, changed }) => [original?.number ?? null, candidate?.number ?? null, changed]);

test('source comparison aligns retained context after insertion and deletion', () => {
  const result = alignSource('first\r\nmove down\r\ndelete me\r\nend', 'first\nnew\nmove down\nend');
  assert.deepEqual(brief(result.rows), [[1, 1, false], [null, 2, true], [2, 3, false], [3, null, true], [4, 4, false]]);
  assert.equal(result.alignmentLimited, false);
});

test('source comparison preserves literal source and pairs replaced lines', () => {
  const result = alignSource('same\nold\nend', 'same\n<img>\nend');
  assert.deepEqual(brief(result.rows), [[1, 1, false], [2, 2, true], [3, 3, false]]);
  assert.equal(result.rows[1].candidate.text, '<img>');
});

test('large changes stay bounded without losing source lines', () => {
  const original = ['first', ...Array.from({ length: 400 }, (_, i) => `old ${i}`), 'end'];
  const candidate = ['first', ...Array.from({ length: 500 }, (_, i) => `new ${i}`), 'end'];
  const result = alignSource(original.join('\n'), candidate.join('\n'));
  assert.equal(result.alignmentLimited, true);
  assert.deepEqual(result.rows.flatMap(row => row.original?.text ?? []), original);
  assert.deepEqual(result.rows.flatMap(row => row.candidate?.text ?? []), candidate);
  assert.equal(result.rows.at(-1).changed, false);
});
