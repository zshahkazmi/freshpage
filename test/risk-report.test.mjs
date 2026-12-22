import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  normaliseWatchlist,
  watchlistHits,
  reviewState,
  enrichPage,
  rankByRisk,
} = require('../src/lib/risk.js');
const { spaceHealth, snapshotTrend, appendSnapshot } = require('../src/lib/report.js');

const now = new Date('2026-12-22T00:00:00Z');
const thresholds = { agingDays: 90, rottenDays: 180 };
const watchlist = ['deprecated', 'legacy vpn'];

// Watchlist normalisation: comma string or array, deduped, capped.
assert.deepEqual(normaliseWatchlist(' Deprecated, legacy ,, deprecated '), ['deprecated', 'legacy']);
assert.deepEqual(normaliseWatchlist(['A', 'a', ' B ']), ['a', 'b']);
assert.deepEqual(normaliseWatchlist(''), []);
assert.equal(normaliseWatchlist(Array.from({ length: 40 }, (_, i) => `term${i}`)).length, 25);
assert.deepEqual(watchlistHits('Deprecated VPN setup', watchlist), ['deprecated']);
assert.deepEqual(watchlistHits('Legacy VPN migration', watchlist), ['legacy vpn']);
assert.deepEqual(watchlistHits('Current VPN setup', watchlist), []);
assert.deepEqual(watchlistHits(null, watchlist), []);

// The headline case: a deprecated, ownerless, never-verified page with an
// overdue review must outrank an older page that is owned and verified.
const risky = enrichPage({
  id: 'risky',
  title: 'Deprecated VPN setup',
  updatedAt: '2026-01-01T00:00:00Z',
  orphan: true,
  review: {
    reviewer: 'Sam',
    dueAt: '2026-12-15',
    assignedAt: '2026-12-01T00:00:00Z',
  },
}, thresholds, watchlist, now);
const maintained = enrichPage({
  id: 'maintained',
  title: 'Security policy',
  updatedAt: '2024-01-01T00:00:00Z',
  owner: 'Priya',
  verifiedAt: '2026-12-20T00:00:00Z',
  orphan: false,
}, thresholds, watchlist, now);
assert.equal(risky.status, 'rotten');
assert.equal(maintained.status, 'fresh');
assert.ok(risky.riskScore > maintained.riskScore, `${risky.riskScore} > ${maintained.riskScore}`);
assert.equal(risky.riskLevel, 'critical');
assert.equal(maintained.riskLevel, 'low');
assert.ok(risky.riskScore <= 100);
// Every point is explained, largest first.
const explained = risky.riskReasons.reduce((sum, reason) => sum + reason.points, 0);
assert.equal(Math.min(100, explained), risky.riskScore);
assert.ok(risky.riskReasons[0].points >= risky.riskReasons.at(-1).points);
assert.ok(risky.riskReasons.some((reason) => reason.label.includes('deprecated')));
assert.ok(risky.riskReasons.some((reason) => reason.label.includes('overdue')));

// A clean page scores near zero; unknown age scores something, never zero-risk.
const clean = enrichPage({
  title: 'Runbook', updatedAt: '2026-12-21T00:00:00Z', owner: 'Sam',
  verifiedAt: '2026-12-21T00:00:00Z', orphan: false,
}, thresholds, watchlist, now);
assert.equal(clean.riskScore, 0);
assert.deepEqual(clean.riskReasons, []);
const unknown = enrichPage({ title: 'Mystery' }, thresholds, watchlist, now);
assert.equal(unknown.status, 'unknown');
assert.ok(unknown.riskScore >= 10);

// Demo thresholds: unverified scores full age points, verified today none.
const demo = { agingDays: 0, rottenDays: 0 };
const demoRotten = enrichPage(
  { title: 'Demo', updatedAt: '2026-12-22T00:00:00Z', owner: 'Sam' },
  demo, [], now,
);
assert.equal(demoRotten.riskReasons[0].points, 50);
const demoVerified = enrichPage(
  {
    title: 'Demo', updatedAt: '2026-12-22T00:00:00Z', owner: 'Sam',
    verifiedAt: '2026-12-22T00:00:00Z',
  },
  demo, [], now,
);
assert.equal(demoVerified.riskScore, 0);

// Ranking is riskiest first, age breaks ties.
const ranked = rankByRisk([
  { id: 'maintained', title: 'Policy', updatedAt: '2024-01-01T00:00:00Z', owner: 'P', verifiedAt: '2026-12-20T00:00:00Z' },
  { id: 'risky', title: 'Deprecated thing', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'mid', title: 'Guide', updatedAt: '2026-06-01T00:00:00Z', owner: 'S' },
], thresholds, watchlist, now);
assert.deepEqual(ranked.map((page) => page.id), ['risky', 'mid', 'maintained']);

// Review state machine.
assert.equal(reviewState({}, now).state, 'none');
assert.equal(reviewState({ review: { dueAt: '2027-02-01', assignedAt: '2026-12-01T00:00:00Z' } }, now).state, 'scheduled');
assert.equal(reviewState({ review: { dueAt: '2026-12-25', assignedAt: '2026-12-01T00:00:00Z' } }, now).state, 'due-soon');
const overdue = reviewState({ review: { dueAt: '2026-12-15', assignedAt: '2026-12-01T00:00:00Z' } }, now);
assert.equal(overdue.state, 'overdue');
assert.equal(overdue.overdueDays, 7);
// Verification after assignment completes the review; before does not.
assert.equal(reviewState({
  verifiedAt: '2026-12-20T00:00:00Z',
  review: { dueAt: '2026-12-15', assignedAt: '2026-12-01T00:00:00Z' },
}, now).state, 'done');
assert.equal(reviewState({
  verifiedAt: '2026-11-01T00:00:00Z',
  review: { dueAt: '2026-12-15', assignedAt: '2026-12-01T00:00:00Z' },
}, now).state, 'overdue');

// Space health: worst space first, health reflects mean risk.
const spaces = spaceHealth([
  { spaceKey: 'ENG', spaceName: 'Engineering', status: 'rotten', ownerless: true, riskScore: 90, review: { state: 'overdue' } },
  { spaceKey: 'ENG', spaceName: 'Engineering', status: 'aging', ownerless: false, riskScore: 50, review: { state: 'none' } },
  { spaceKey: 'OPS', spaceName: 'Operations', status: 'fresh', ownerless: false, riskScore: 5, review: { state: 'none' } },
  { status: 'fresh', ownerless: false, riskScore: 0, review: { state: 'none' } },
]);
assert.equal(spaces[0].spaceKey, 'ENG');
assert.equal(spaces[0].health, 30);
assert.equal(spaces[0].band, 'critical');
assert.equal(spaces[0].rottenShare, 50);
assert.equal(spaces[0].overdue, 1);
assert.equal(spaces.at(-1).band, 'healthy');
assert.deepEqual(spaceHealth([]), []);

// Trend is judged on rotten share, so a bigger scan is not "decay".
const improving = snapshotTrend([
  { date: '2026-12-01', counts: { total: 100, rotten: 40, ownerless: 30 } },
  { date: '2026-12-08', counts: { total: 200, rotten: 60, ownerless: 25 } },
]);
assert.equal(improving.direction, 'improving');
assert.equal(improving.rottenDelta, 20);
assert.equal(improving.rottenShareDeltaPoints, -10);
assert.equal(snapshotTrend([{ date: '2026-12-01', counts: { total: 1, rotten: 1 } }]), null);
assert.equal(snapshotTrend([
  { date: '2026-12-01', counts: { total: 100, rotten: 40 } },
  { date: '2026-12-08', counts: { total: 100, rotten: 40 } },
]).direction, 'flat');

// Snapshot history: same-day replaces, cap keeps the newest.
let history = appendSnapshot([], { date: '2026-12-01', counts: { total: 1, rotten: 1 } });
history = appendSnapshot(history, { date: '2026-12-01', counts: { total: 2, rotten: 1 } });
assert.equal(history.length, 1);
assert.equal(history[0].counts.total, 2);
for (let day = 2; day <= 40; day += 1) {
  history = appendSnapshot(history, {
    date: `2027-01-${String(day).padStart(2, '0')}`,
    counts: { total: day, rotten: 1 },
  });
}
assert.equal(history.length, 26);
assert.equal(history.at(-1).counts.total, 40);

console.log('risk/report tests: all passed');
