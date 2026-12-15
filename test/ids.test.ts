import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IdSource, isElementId, makeElementId, parseElementId } from '../src/client/ids.js';

// Ids shaped like those of the web client (timestamp and tick from captured ids, client identifier replaced).
test('decodes an id: timestamp, client identifier, tick', () => {
  const p = parseElementId('1XeP40TeStCld8');
  assert.equal(p.createdAt.toISOString(), '2026-10-08T14:25:40.000Z');
  assert.equal(p.clientId, 'TeStCl');
  assert.equal(p.tick, 814);
});

test('reproduces the web client algorithm (base62 of seconds + client + 2-character tick)', () => {
  assert.equal(makeElementId('TeStCl', 814, Date.parse('2026-10-08T14:25:40.500Z')), '1XeP40TeStCld8');
  assert.equal(makeElementId('TeStC2', 11, Date.parse('2026-10-08T14:29:05Z')), '1XeP7jTeStC20b');
});

test('IdSource produces valid and distinct ids', () => {
  const src = new IdSource();
  const a = src.nextElementId();
  const b = src.nextElementId();
  assert.ok(isElementId(a) && isElementId(b));
  assert.notEqual(a, b);
  assert.equal(a.slice(6, 12), src.clientId);
});

test('isElementId rejects invalid formats', () => {
  assert.equal(isElementId('abc'), false);
  assert.equal(isElementId('000000TeStCld8'), false); // timestamp earlier than 2016
  assert.equal(isElementId('1XeP40TeStCld8'), true);
});
