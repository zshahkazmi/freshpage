// Risk scoring, watchlist matching and review-queue state.
//
// A page's age alone is a poor triage order: a two-year-old policy that
// was verified last week matters less than a deprecated, ownerless
// runbook nobody has checked. The score below combines the signals
// FreshPage actually has, and every point is accounted for in `reasons`
// so the UI can show its working. No model, no hidden weights: change a
// weight here and the tests say what moved.

const { classify, normaliseThresholds, ageInDays } = require('./freshness');

const MAX_WATCHLIST_TERMS = 25;
const MAX_TERM_LENGTH = 60;
// "Deprecated" in a title is close to a self-declared rot signal, so it
// ships as the one default term. It is editable and clearable in the UI.
const DEFAULT_WATCHLIST = ['deprecated'];

const WEIGHTS = {
  age: 50, // scaled by age relative to the rotten threshold
  ageUnknown: 10,
  ownerless: 15,
  neverVerified: 15,
  verificationStale: 8,
  watchlist: 10,
  orphan: 5,
  reviewOverdue: 10,
  reviewDueSoon: 5,
};

function normaliseWatchlist(input) {
  const raw = Array.isArray(input)
    ? input
    : String(input ?? '').split(/[,\n]/);
  const terms = [];
  for (const entry of raw) {
    const term = String(entry).trim().toLowerCase().slice(0, MAX_TERM_LENGTH);
    if (term && !terms.includes(term)) terms.push(term);
    if (terms.length >= MAX_WATCHLIST_TERMS) break;
  }
  return terms;
}

function watchlistHits(title, watchlist) {
  const haystack = String(title ?? '').toLowerCase();
  return normaliseWatchlist(watchlist).filter((term) => haystack.includes(term));
}

// Review state for a page's FreshPage record. A review is done when the
// page was verified at or after it was assigned; verification is the
// completion signal, there is no separate "close" button to forget.
function reviewState(page, now) {
  const review = page?.review;
  if (!review?.dueAt) return { state: 'none', reviewer: null, dueAt: null, dueInDays: null };
  const dueAge = ageInDays(review.dueAt, now);
  const dueTime = Date.parse(review.dueAt);
  const reference = (now || new Date()).getTime();
  const dueInDays = Number.isFinite(dueTime)
    ? Math.ceil((dueTime - reference) / (24 * 60 * 60 * 1000))
    : null;
  const verifiedAfterAssignment = page.verifiedAt
    && review.assignedAt
    && Date.parse(page.verifiedAt) >= Date.parse(review.assignedAt);
  let state = 'scheduled';
  if (verifiedAfterAssignment) state = 'done';
  else if (dueInDays !== null && dueInDays < 0) state = 'overdue';
  else if (dueInDays !== null && dueInDays <= 7) state = 'due-soon';
  return {
    state,
    reviewer: review.reviewer ?? null,
    dueAt: review.dueAt,
    dueInDays,
    overdueDays: state === 'overdue' && dueAge !== null ? dueAge : 0,
  };
}

function agePoints(page, thresholds) {
  if (page.effectiveAgeDays === null) {
    return { points: WEIGHTS.ageUnknown, label: 'Age unknown' };
  }
  if (thresholds.rottenDays === 0) {
    // Demo thresholds: unverified is rotten by definition.
    if (page.status === 'rotten') return { points: WEIGHTS.age, label: 'Unverified (demo threshold)' };
    if (page.verifiedAgeDays === 0) return { points: 0, label: null };
    return { points: Math.round(WEIGHTS.age / 2), label: 'Not verified today (demo threshold)' };
  }
  const ratio = page.effectiveAgeDays / thresholds.rottenDays;
  const points = Math.min(WEIGHTS.age, Math.round(WEIGHTS.age * ratio));
  return {
    points,
    label: points > 0 ? `${page.effectiveAgeDays} days since ${page.basis === 'verified' ? 'verification' : 'edit'}` : null,
  };
}

function riskLevel(score) {
  if (score >= 70) return 'critical';
  if (score >= 45) return 'high';
  if (score >= 25) return 'medium';
  return 'low';
}

// Takes a raw page record, returns it classified and scored.
function enrichPage(page, thresholds, watchlist, now) {
  const limits = normaliseThresholds(thresholds);
  const classified = classify(page, limits, now);
  const hits = watchlistHits(classified.title, watchlist);
  const review = reviewState(classified, now);
  const reasons = [];
  const add = (points, label) => {
    if (points > 0 && label) reasons.push({ points, label });
  };

  const age = agePoints(classified, limits);
  add(age.points, age.label);
  if (classified.ownerless) add(WEIGHTS.ownerless, 'No owner');
  if (!classified.verifiedAt) add(WEIGHTS.neverVerified, 'Never verified');
  else if (
    limits.rottenDays > 0
    && classified.verifiedAgeDays !== null
    && classified.verifiedAgeDays >= limits.rottenDays
  ) add(WEIGHTS.verificationStale, 'Verification is stale');
  if (hits.length > 0) add(WEIGHTS.watchlist, `Title mentions "${hits.join('", "')}"`);
  if (classified.orphan === true) add(WEIGHTS.orphan, 'No parent page and no labels');
  if (review.state === 'overdue') add(WEIGHTS.reviewOverdue, `Review ${review.overdueDays} day(s) overdue`);
  if (review.state === 'due-soon') add(WEIGHTS.reviewDueSoon, 'Review due within a week');

  const score = Math.min(100, reasons.reduce((sum, reason) => sum + reason.points, 0));
  reasons.sort((a, b) => b.points - a.points);
  return {
    ...classified,
    watchlistHits: hits,
    review,
    riskScore: score,
    riskLevel: riskLevel(score),
    riskReasons: reasons,
  };
}

// Riskiest first; age breaks ties so equally-scored pages stay in the
// order a human would work them.
function rankByRisk(pages, thresholds, watchlist, now) {
  return (pages || [])
    .map((page) => enrichPage(page, thresholds, watchlist, now))
    .sort((a, b) => (b.riskScore - a.riskScore)
      || ((b.effectiveAgeDays ?? -1) - (a.effectiveAgeDays ?? -1)));
}

module.exports = {
  DEFAULT_WATCHLIST,
  WEIGHTS,
  normaliseWatchlist,
  watchlistHits,
  reviewState,
  riskLevel,
  enrichPage,
  rankByRisk,
};
