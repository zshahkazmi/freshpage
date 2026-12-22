// Freshness classification. Pure functions, no Forge imports, so the
// rules can be unit-tested with plain Node. CommonJS because the Forge
// resolver bundles @forge/resolver and @forge/kvs, which ship CJS.

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_THRESHOLDS = { agingDays: 90, rottenDays: 180 };
const MAX_THRESHOLD_DAYS = 3650;

function thresholdDays(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const days = Number(value);
  if (!Number.isFinite(days) || days < 0) return fallback;
  return Math.min(Math.floor(days), MAX_THRESHOLD_DAYS);
}

function normaliseThresholds(input) {
  const source = input || {};
  const agingDays = thresholdDays(source.agingDays, DEFAULT_THRESHOLDS.agingDays);
  const rottenDays = Math.max(
    thresholdDays(source.rottenDays, DEFAULT_THRESHOLDS.rottenDays),
    agingDays,
  );
  return { agingDays, rottenDays };
}

function ageInDays(dateString, now) {
  const time = Date.parse(dateString);
  if (!Number.isFinite(time)) return null;
  const reference = (now || new Date()).getTime();
  return Math.max(0, Math.floor((reference - time) / DAY_MS));
}

// A page is as fresh as its newest signal: last edit or last verification,
// whichever is later. Thresholds of 0 exist for demos, where page dates
// cannot be backdated: with rottenDays = 0 every unverified page is rotten,
// and verifying a page today always brings it back to fresh.
function classify(page, thresholds, now) {
  const { agingDays, rottenDays } = normaliseThresholds(thresholds);
  const updatedAgeDays = ageInDays(page.updatedAt, now);
  const verifiedAgeDays = page.verifiedAt ? ageInDays(page.verifiedAt, now) : null;

  let effectiveAgeDays = null;
  let basis = null;
  if (updatedAgeDays !== null && (verifiedAgeDays === null || updatedAgeDays <= verifiedAgeDays)) {
    effectiveAgeDays = updatedAgeDays;
    basis = 'updated';
  } else if (verifiedAgeDays !== null) {
    effectiveAgeDays = verifiedAgeDays;
    basis = 'verified';
  }

  let status;
  if (effectiveAgeDays === null) status = 'unknown';
  else if (verifiedAgeDays === 0) status = 'fresh';
  else if (rottenDays === 0 ? verifiedAgeDays === null : effectiveAgeDays >= rottenDays) status = 'rotten';
  else if (effectiveAgeDays >= agingDays) status = 'aging';
  else status = 'fresh';

  return {
    ...page,
    updatedAgeDays,
    verifiedAgeDays,
    effectiveAgeDays,
    basis,
    status,
    ownerless: !page.owner,
  };
}

// Stalest first. Pages with no usable date sink to the bottom.
function rankPages(pages, thresholds, now) {
  return (pages || [])
    .map((page) => classify(page, thresholds, now))
    .sort((a, b) => (b.effectiveAgeDays ?? -1) - (a.effectiveAgeDays ?? -1));
}

function summarise(pages) {
  const counts = { fresh: 0, aging: 0, rotten: 0, unknown: 0, ownerless: 0, total: 0 };
  for (const page of pages || []) {
    counts.total += 1;
    if (Object.hasOwn(counts, page.status)) counts[page.status] += 1;
    if (page.ownerless) counts.ownerless += 1;
  }
  return counts;
}

const FILTERS = ['all', 'fresh', 'aging', 'rotten', 'ownerless'];

function filterPages(pages, filter) {
  if (!FILTERS.includes(filter) || filter === 'all') return pages;
  if (filter === 'ownerless') return pages.filter((page) => page.ownerless);
  return pages.filter((page) => page.status === filter);
}

module.exports = {
  DEFAULT_THRESHOLDS,
  FILTERS,
  normaliseThresholds,
  ageInDays,
  classify,
  rankPages,
  summarise,
  filterPages,
};
