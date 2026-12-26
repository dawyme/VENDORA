import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyticsWindow } from '../lib/analytics/window.ts';

test('analytics windows use exact ranges and never include future events', () => {
  const now = Date.parse('2026-12-25T12:00:00.000Z');
  assert.deepEqual(analyticsWindow('7', now), {
    from: '2026-12-18T12:00:00.000Z',
    to: '2026-12-25T12:00:00.000Z',
  });
  assert.deepEqual(analyticsWindow('30', now), {
    from: '2026-11-25T12:00:00.000Z',
    to: '2026-12-25T12:00:00.000Z',
  });
  assert.deepEqual(analyticsWindow('90', now), {
    from: '2026-09-26T12:00:00.000Z',
    to: '2026-12-25T12:00:00.000Z',
  });
});

test('analytics windows reject unsupported ranges and invalid clocks', () => {
  assert.throws(() => analyticsWindow('1'), /Unsupported analytics range/);
  assert.throws(() => analyticsWindow('30', Number.NaN), /Invalid analytics window/);
});
