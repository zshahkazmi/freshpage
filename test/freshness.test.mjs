import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  classify,
  rankPages,
  summarise,
  filterPages,
  normaliseThresholds,
  ageInDays,
} = require('../src/lib/freshness.js');

const now = new Date('2026-12-22T00:00:00Z');
const thresholds = { agingDays: 90, rottenDays: 180 };
const demoThresholds = { agingDays: 0, rottenDays: 0 };

// Basic classification against the default-style thresholds.
assert.equal(classify({ updatedAt: '2026-12-20T00:00:00Z' }, thresholds, now).status, 'fresh');
assert.equal(classify({ updatedAt: '2026-09-01T00:00:00Z' }, thresholds, now).status, 'aging');
assert.equal(classify({ updatedAt: '2026-01-01T00:00:00Z' }, thresholds, now).status, 'rotten');

// Boundaries: exactly at a threshold counts as past it.
assert.equal(classify({ updatedAt: '2026-09-23T00:00:00Z' }, thresholds, now).status, 'aging');
assert.equal(classify({ updatedAt: '2026-06-25T00:00:00Z' }, thresholds, now).status, 'rotten');

// Verification rescues a rotten page, and the basis says why it is fresh.
const rescued = classify(
  { updatedAt: '2026-01-01T00:00:00Z', verifiedAt: '2026-12-21T00:00:00Z' },
  thresholds,
  now,
);
assert.equal(rescued.status, 'fresh');
assert.equal(rescued.basis, 'verified');
assert.equal(rescued.effectiveAgeDays, 1);

// A newer edit beats an older verification.
const edited = classify(
  { updatedAt: '2026-12-20T00:00:00Z', verifiedAt: '2026-01-01T00:00:00Z' },
  thresholds,
  now,
);
assert.equal(edited.basis, 'updated');
assert.equal(edited.effectiveAgeDays, 2);

// Demo thresholds: unverified is rotten immediately, verifying today
// brings the page back to fresh, verifying yesterday only to aging.
assert.equal(classify({ updatedAt: '2026-12-22T00:00:00Z' }, demoThresholds, now).status, 'rotten');
assert.equal(
  classify(
    { updatedAt: '2026-12-22T00:00:00Z', verifiedAt: '2026-12-22T00:00:00Z' },
    demoThresholds,
    now,
  ).status,
  'fresh',
);
assert.equal(
  classify(
    { updatedAt: '2026-01-01T00:00:00Z', verifiedAt: '2026-12-21T00:00:00Z' },
    demoThresholds,
    now,
  ).status,
  'aging',
);

// Missing or unusable dates are unknown, never silently fresh.
assert.equal(classify({}, thresholds, now).status, 'unknown');
assert.equal(classify({ updatedAt: 'not a date' }, thresholds, now).status, 'unknown');
assert.equal(ageInDays('not a date', now), null);
assert.equal(ageInDays('2027-01-01T00:00:00Z', now), 0); // future dates clamp to today

assert.equal(classify({ updatedAt: '2026-12-20T00:00:00Z' }, thresholds, now).ownerless, true);
assert.equal(
  classify({ updatedAt: '2026-12-20T00:00:00Z', owner: 'Sam' }, thresholds, now).ownerless,
  false,
);

// Ranking is stalest first, unknown ages last.
const ranked = rankPages(
  [
    { id: 'fresh', updatedAt: '2026-12-20T00:00:00Z', owner: 'A' },
    { id: 'rotten', updatedAt: '2025-01-01T00:00:00Z' },
    { id: 'aging', updatedAt: '2026-08-01T00:00:00Z', owner: 'B' },
    { id: 'unknown' },
  ],
  thresholds,
  now,
);
assert.deepEqual(ranked.map((page) => page.id), ['rotten', 'aging', 'fresh', 'unknown']);

const counts = summarise(ranked);
assert.deepEqual(counts, {
  fresh: 1, aging: 1, rotten: 1, unknown: 1, ownerless: 2, total: 4,
});
assert.equal(filterPages(ranked, 'ownerless').length, 2);
assert.equal(filterPages(ranked, 'rotten').length, 1);
assert.equal(filterPages(ranked, 'all').length, 4);
assert.equal(filterPages(ranked, 'nonsense').length, 4); // unknown filter shows everything
assert.deepEqual(summarise([]), {
  fresh: 0, aging: 0, rotten: 0, unknown: 0, ownerless: 0, total: 0,
});

// Threshold normalisation: inverted, blank, junk and absurd inputs.
assert.deepEqual(
  normaliseThresholds({ agingDays: 10, rottenDays: 5 }),
  { agingDays: 10, rottenDays: 10 },
);
assert.deepEqual(normaliseThresholds({}), { agingDays: 90, rottenDays: 180 });
assert.deepEqual(
  normaliseThresholds({ agingDays: '', rottenDays: null }),
  { agingDays: 90, rottenDays: 180 },
);
assert.deepEqual(
  normaliseThresholds({ agingDays: -5, rottenDays: 'abc' }),
  { agingDays: 90, rottenDays: 180 },
);
assert.deepEqual(
  normaliseThresholds({ agingDays: 0, rottenDays: 0 }),
  { agingDays: 0, rottenDays: 0 },
);
assert.deepEqual(
  normaliseThresholds({ agingDays: 30.9, rottenDays: 99999 }),
  { agingDays: 30, rottenDays: 3650 },
);

console.log('freshness tests: all passed');
