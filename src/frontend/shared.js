// Presentation constants and predicates shared by the byline and the
// dashboard. Filtering happens client-side over the fetched scan so
// toggles compose instantly; the flags themselves come from the backend.

export const STATUS_APPEARANCE = {
  fresh: 'success',
  aging: 'moved',
  rotten: 'removed',
  unknown: 'default',
};

export const STATUS_LABEL = {
  fresh: 'FRESH',
  aging: 'AGING',
  rotten: 'ROTTEN',
  unknown: 'UNKNOWN AGE',
};

export const RISK_APPEARANCE = {
  critical: 'removed',
  high: 'moved',
  medium: 'inprogress',
  low: 'success',
};

export const BAND_LABEL = {
  healthy: 'Healthy',
  watch: 'Watch',
  critical: 'Critical',
};

export const BAND_APPEARANCE = {
  healthy: 'success',
  watch: 'moved',
  critical: 'removed',
};

// UI Kit Textfield onChange passes the new value in some versions and a
// DOM-like event in others; accept both.
export const valueFromChange = (event) =>
  (typeof event === 'string' ? event : event?.target?.value ?? '');

export const errorText = (error) => String(error?.message || error);

// "Updated 214 days ago" / "Verified today" — the basis matters, because
// a page can be old but recently checked.
export function ageText(page) {
  if (page.effectiveAgeDays === null) return 'Age unknown';
  const verb = page.basis === 'verified' ? 'Verified' : 'Updated';
  if (page.effectiveAgeDays === 0) return `${verb} today`;
  if (page.effectiveAgeDays === 1) return `${verb} yesterday`;
  return `${verb} ${page.effectiveAgeDays} days ago`;
}

export function reviewText(page) {
  const review = page.review;
  if (!review || review.state === 'none') return null;
  const who = review.reviewer ? ` (${review.reviewer})` : '';
  if (review.state === 'done') return `Review done${who}`;
  if (review.state === 'overdue') {
    return `Review ${review.overdueDays} day${review.overdueDays === 1 ? '' : 's'} overdue${who}`;
  }
  if (review.state === 'due-soon') return `Review due ${review.dueAt}${who}`;
  return `Review scheduled ${review.dueAt}${who}`;
}

// Top scoring reasons, e.g. "No owner · Never verified · Title mentions
// "deprecated"". The full breakdown stays in the payload.
export function reasonsText(page, limit = 3) {
  return (page.riskReasons || [])
    .slice(0, limit)
    .map((reason) => reason.label)
    .join(' · ');
}

// filters: { status, ownerless, overdue, watchlist, orphan, query }
export function pageMatches(page, filters) {
  if (filters.status !== 'all' && page.status !== filters.status) return false;
  if (filters.ownerless && !page.ownerless) return false;
  if (filters.overdue && page.review?.state !== 'overdue') return false;
  if (filters.watchlist && !(page.watchlistHits?.length > 0)) return false;
  if (filters.orphan && page.orphan !== true) return false;
  if (filters.query) {
    const haystack = `${page.title} ${page.spaceName || ''} ${page.owner || ''}`.toLowerCase();
    if (!haystack.includes(filters.query.toLowerCase())) return false;
  }
  return true;
}
