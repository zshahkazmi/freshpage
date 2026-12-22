// FreshPage backend: resolver for the byline and dashboard, Rovo/MCP
// actions, and a weekly snapshot. CommonJS throughout because
// @forge/resolver and @forge/kvs ship CJS; mixing in ESM broke invokes
// on an earlier app.
//
// Storage (Forge KVS, scoped to the installation):
//   freshpage:thresholds        { agingDays, rottenDays }
//   freshpage:watchlist         string[] of deprecated terms
//   freshpage:page:<id>         { owner, verifiedAt, verifiedBy, review }
//   freshpage:snapshots         [{ date, counts }] newest last, cap 26
//   freshpage:snapshot:latest   legacy single snapshot, read as fallback
// Page content is never copied into storage; titles and dates come from
// Confluence on every load.

const Resolver = require('@forge/resolver').default;
const { kvs } = require('@forge/kvs');
const api = require('@forge/api');
const {
  summarise,
  normaliseThresholds,
  DEFAULT_THRESHOLDS,
} = require('./lib/freshness');
const {
  DEFAULT_WATCHLIST,
  normaliseWatchlist,
  enrichPage,
  rankByRisk,
} = require('./lib/risk');
const { spaceHealth, snapshotTrend, appendSnapshot } = require('./lib/report');
const { cursorFromNext, toPage } = require('./lib/v2map');

const resolver = new Resolver();

const THRESHOLDS_KEY = 'freshpage:thresholds';
const WATCHLIST_KEY = 'freshpage:watchlist';
const SNAPSHOTS_KEY = 'freshpage:snapshots';
const LEGACY_SNAPSHOT_KEY = 'freshpage:snapshot:latest';
const SCAN_PAGE_SIZE = 250; // v2 list limit max
const SCAN_CAP = 500;
const DEMO_TITLE_PREFIX = 'FreshPage demo:';
const pageMetaKey = (id) => `freshpage:page:${id}`;

// Errors carry a category so the UI can say what kind of problem it is
// instead of relaying a bare status code. Categories: permission (the
// viewer cannot see it), not-found, rate-limit, upstream (Confluence
// 5xx), config (FreshPage could not determine context), validation.
class FreshPageError extends Error {
  constructor(category, message) {
    super(message);
    this.category = category;
  }
}

function categoryForStatus(status) {
  if (status === 401 || status === 403) return 'permission';
  if (status === 404) return 'not-found';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'upstream';
  return 'upstream';
}

// UI calls run as the viewing user, so page visibility follows their
// permissions. The scheduled snapshot has no user, and agent actions may
// not either; those run as the app.
//
// Every call site builds its path with the api.route tag and passes the
// result here. Never interpolate a whole built path into api.route:
// Forge URL-encodes interpolations, so the slashes in a built string get
// encoded, Confluence 401/404s, and the platform re-prompts consent
// forever. Only individual values (ids, CQL, limits) are interpolated;
// the route template encodes them.
async function confluence(route, { asApp = false, ...options } = {}) {
  const client = asApp ? api.asApp() : api.asUser();
  let response;
  try {
    response = await client.requestConfluence(route, options);
  } catch (error) {
    // A raw platform/auth error reaching the UI makes Forge re-prompt
    // consent forever ("User consent was required again after
    // consenting"). Every failure leaves here as a controlled error.
    throw new FreshPageError(
      'upstream',
      `Confluence request failed: ${error?.message || 'unknown error'}`,
    );
  }
  if (!response.ok) {
    let detail = '';
    try {
      const body = await response.json();
      // v2 envelope: { errors: [{ title, detail }] }; v1 fields kept as
      // fallback so a stray legacy-shaped body still reads sensibly.
      detail = body.errors?.map((e) => e.detail || e.title).filter(Boolean).join('; ')
        || body.message || body.errorMessage || '';
    } catch {
      // Non-JSON error body; the status code is all we have.
    }
    const category = categoryForStatus(response.status);
    const hint = category === 'permission'
      ? 'You may not have access to this content, or the app scopes need re-approval (forge install --upgrade).'
      : category === 'rate-limit'
        ? 'Confluence is rate-limiting requests; try again in a minute.'
        : '';
    throw new FreshPageError(
      category,
      `Confluence returned ${response.status}${detail ? `: ${detail}` : ''}${hint ? ` ${hint}` : ''}`,
    );
  }
  return response.json();
}

async function getThresholds() {
  const stored = await kvs.get(THRESHOLDS_KEY);
  return normaliseThresholds(stored || DEFAULT_THRESHOLDS);
}

async function getWatchlist() {
  const stored = await kvs.get(WATCHLIST_KEY);
  // Undefined means never configured: ship the one default term. An
  // explicitly cleared list is stored as [] and stays empty.
  return stored === undefined || stored === null
    ? [...DEFAULT_WATCHLIST]
    : normaliseWatchlist(stored);
}

async function getSnapshots() {
  const history = await kvs.get(SNAPSHOTS_KEY);
  if (Array.isArray(history) && history.length > 0) return history;
  const legacy = await kvs.get(LEGACY_SNAPSHOT_KEY);
  return legacy ? [legacy] : [];
}

// Chunked so a 500-page scan does not fire 500 simultaneous KVS reads.
async function loadPageMeta(ids) {
  const meta = {};
  for (let start = 0; start < ids.length; start += 50) {
    const chunk = ids.slice(start, start + 50);
    const entries = await Promise.all(
      chunk.map(async (id) => [id, await kvs.get(pageMetaKey(id))]),
    );
    for (const [id, value] of entries) if (value) meta[id] = value;
  }
  return meta;
}

// v2 pages carry only spaceId; names/keys come from the spaces list.
// Failure here must not sink the dashboard: pages render with an
// unknown space instead.
async function fetchSpacesById(asApp) {
  const byId = {};
  try {
    let cursor = null;
    for (let page = 0; page < 4; page += 1) {
      const data = cursor
        ? await confluence(
          api.route`/wiki/api/v2/spaces?limit=250&cursor=${cursor}`,
          { asApp },
        )
        : await confluence(api.route`/wiki/api/v2/spaces?limit=250`, { asApp });
      for (const space of data?.results ?? []) {
        byId[String(space.id)] = { key: space.key ?? null, name: space.name ?? null };
      }
      cursor = cursorFromNext(data?._links?.next);
      if (!cursor) break;
    }
  } catch {
    return {};
  }
  return byId;
}

// One cursor-paginated v2 page list. sort is a fixed literal chosen by
// the caller ('modified-date' oldest first, '-modified-date' newest);
// only limit/cursor values are interpolated into the route template.
async function listPages(sort, limit, asApp, cursor = null) {
  if (sort === '-modified-date') {
    return cursor
      ? confluence(
        api.route`/wiki/api/v2/pages?limit=${limit}&sort=-modified-date&status=current&cursor=${cursor}`,
        { asApp },
      )
      : confluence(
        api.route`/wiki/api/v2/pages?limit=${limit}&sort=-modified-date&status=current`,
        { asApp },
      );
  }
  return cursor
    ? confluence(
      api.route`/wiki/api/v2/pages?limit=${limit}&sort=modified-date&status=current&cursor=${cursor}`,
      { asApp },
    )
    : confluence(
      api.route`/wiki/api/v2/pages?limit=${limit}&sort=modified-date&status=current`,
      { asApp },
    );
}

// The scan covers the oldest-modified pages, which is where rot lives,
// cursor-paginated up to SCAN_CAP. v2 list responses carry no total
// count, so truncation is reported from the presence of a next cursor
// and counts are always labelled as scan counts. Demo pages are merged
// in from the newest-modified list: they are brand new, so on a site
// with more than SCAN_CAP pages they would never appear in the scan
// and the seeded demo would look broken. (v2 has no title-prefix
// search; the title parameter is exact-match only.)
async function fetchPages(asApp) {
  const oldest = [];
  let cursor = null;
  let truncated = false;
  while (oldest.length < SCAN_CAP) {
    const limit = Math.min(SCAN_PAGE_SIZE, SCAN_CAP - oldest.length);
    const data = await listPages('modified-date', limit, asApp, cursor);
    const results = data?.results ?? [];
    oldest.push(...results);
    cursor = cursorFromNext(data?._links?.next);
    if (!cursor || results.length === 0) break;
    if (oldest.length >= SCAN_CAP) truncated = true;
  }
  const newest = await listPages('-modified-date', 25, asApp).catch(() => null);
  const demo = (newest?.results ?? []).filter(
    (result) => String(result.title ?? '').startsWith(DEMO_TITLE_PREFIX),
  );
  const byId = new Map();
  for (const result of [...oldest, ...demo]) byId.set(String(result.id), result);
  const results = [...byId.values()];
  const [meta, spacesById] = await Promise.all([
    loadPageMeta(results.map((result) => String(result.id))),
    fetchSpacesById(asApp),
  ]);
  const warnings = [];
  if (truncated) {
    warnings.push(
      `Scanned the ${oldest.length} oldest-modified pages; the site has more. `
      + 'Counts cover the scan, not the whole site.',
    );
  }
  return {
    pages: results.map((result) => toPage(result, meta[String(result.id)], spacesById)),
    totalAvailable: null,
    warnings,
  };
}

async function dashboard(asApp = false) {
  const [thresholds, watchlist, fetched, snapshots] = await Promise.all([
    getThresholds(),
    getWatchlist(),
    fetchPages(asApp),
    getSnapshots(),
  ]);
  const ranked = rankByRisk(fetched.pages, thresholds, watchlist);
  const counts = summarise(ranked);
  counts.overdue = ranked.filter((page) => page.review.state === 'overdue').length;
  counts.watchlist = ranked.filter((page) => page.watchlistHits.length > 0).length;
  counts.orphan = ranked.filter((page) => page.orphan === true).length;
  return {
    pages: ranked,
    counts,
    thresholds,
    watchlist,
    spaces: spaceHealth(ranked),
    snapshots,
    trend: snapshotTrend(snapshots),
    totalAvailable: fetched.totalAvailable,
    warnings: fetched.warnings,
  };
}

resolver.define('getDashboard', () => dashboard());

resolver.define('setThresholds', async (req) => {
  await kvs.set(THRESHOLDS_KEY, normaliseThresholds(req.payload));
  return dashboard();
});

resolver.define('setWatchlist', async (req) => {
  await kvs.set(WATCHLIST_KEY, normaliseWatchlist(req.payload?.terms));
  return dashboard();
});

resolver.define('recordSnapshot', async () => {
  const result = await dashboard();
  const snapshot = { date: new Date().toISOString().slice(0, 10), counts: result.counts };
  const history = appendSnapshot(result.snapshots, snapshot);
  await kvs.set(SNAPSHOTS_KEY, history);
  return { ...result, snapshots: history, trend: snapshotTrend(history) };
});

function cleanName(value) {
  return String(value ?? '').trim().slice(0, 100);
}

function dueDateFromDays(value) {
  const days = Number(value);
  if (!Number.isFinite(days) || days < 0 || days > 365) {
    throw new FreshPageError('validation', 'Review due must be between 0 and 365 days from now.');
  }
  const due = new Date(Date.now() + Math.floor(days) * 24 * 60 * 60 * 1000);
  return due.toISOString().slice(0, 10);
}

async function updateMeta(id, mutate) {
  const meta = (await kvs.get(pageMetaKey(id))) ?? {};
  mutate(meta);
  await kvs.set(pageMetaKey(id), meta);
  return meta;
}

// Bulk assignment over the pages the dashboard is currently showing.
// Partial failures are counted and returned, never hidden.
resolver.define('bulkAssign', async (req) => {
  const ids = Array.isArray(req.payload?.pageIds)
    ? [...new Set(req.payload.pageIds.map(String))].slice(0, SCAN_CAP)
    : [];
  if (ids.length === 0) {
    throw new FreshPageError('validation', 'No pages selected for bulk assignment.');
  }
  const owner = cleanName(req.payload?.owner);
  const reviewer = cleanName(req.payload?.reviewer);
  if (!owner && !reviewer) {
    throw new FreshPageError('validation', 'Enter an owner, a reviewer, or both.');
  }
  const dueAt = reviewer ? dueDateFromDays(req.payload?.dueInDays ?? 14) : null;
  let updated = 0;
  const failures = [];
  for (let start = 0; start < ids.length; start += 25) {
    const chunk = ids.slice(start, start + 25);
    const outcomes = await Promise.allSettled(chunk.map((id) => updateMeta(id, (meta) => {
      if (owner) meta.owner = owner;
      if (reviewer) {
        meta.review = { reviewer, dueAt, assignedAt: new Date().toISOString() };
      }
    })));
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') updated += 1;
      else failures.push({ id: chunk[index], error: String(outcome.reason?.message || outcome.reason) });
    });
  }
  const result = await dashboard();
  result.bulk = { updated, failed: failures.length, failures: failures.slice(0, 5) };
  return result;
});

function contentIdFromContext(context) {
  const extension = context?.extension ?? {};
  const id = extension.content?.id ?? extension.contentId;
  if (!id) {
    throw new FreshPageError('config', 'FreshPage could not tell which page this is.');
  }
  return String(id);
}

async function pageFreshness(context) {
  const id = contentIdFromContext(context);
  const [page, meta, thresholds, watchlist] = await Promise.all([
    confluence(api.route`/wiki/api/v2/pages/${id}?include-labels=true`),
    kvs.get(pageMetaKey(id)),
    getThresholds(),
    getWatchlist(),
  ]);
  let spacesById = {};
  if (page.spaceId != null) {
    const space = await confluence(
      api.route`/wiki/api/v2/spaces/${page.spaceId}`,
    ).catch(() => null);
    if (space) {
      spacesById = {
        [String(space.id)]: { key: space.key ?? null, name: space.name ?? null },
      };
    }
  }
  return {
    page: enrichPage(toPage({ ...page, id }, meta, spacesById), thresholds, watchlist),
    thresholds,
  };
}

resolver.define('getPageFreshness', (req) => pageFreshness(req.context));

// REST v2 has no user lookup endpoint, and the v1 user endpoint is
// gone, so a verifier name cannot be resolved. verifiedBy stays null
// and the byline shows the verification date alone — never a raw
// account ID dressed up as a name.
async function verifierName() {
  return null;
}

resolver.define('verifyPage', async (req) => {
  const id = contentIdFromContext(req.context);
  const verifiedBy = await verifierName(req.context?.accountId);
  await updateMeta(id, (meta) => {
    meta.verifiedAt = new Date().toISOString();
    meta.verifiedBy = verifiedBy;
    // Verification completes any assigned review; keep the record so the
    // byline can show it was done rather than never assigned.
    if (meta.review) meta.review = { ...meta.review, completedAt: meta.verifiedAt };
  });
  return pageFreshness(req.context);
});

resolver.define('setOwner', async (req) => {
  const id = contentIdFromContext(req.context);
  const owner = cleanName(req.payload?.owner);
  await updateMeta(id, (meta) => {
    meta.owner = owner || null;
  });
  return pageFreshness(req.context);
});

resolver.define('assignReview', async (req) => {
  const id = contentIdFromContext(req.context);
  const reviewer = cleanName(req.payload?.reviewer);
  if (!reviewer) {
    throw new FreshPageError('validation', 'Enter who should review this page.');
  }
  const dueAt = dueDateFromDays(req.payload?.dueInDays ?? 14);
  await updateMeta(id, (meta) => {
    meta.review = { reviewer, dueAt, assignedAt: new Date().toISOString() };
  });
  return pageFreshness(req.context);
});

const DEMO_PAGES = [
  {
    title: `${DEMO_TITLE_PREFIX} onboarding guide`,
    body: 'Pretend this page was written two years ago and nobody has checked it since. '
      + 'On the FreshPage dashboard, set "Rotten after" to 0 days and save: this page '
      + 'turns ROTTEN. Then come back here and click "Verify still true" in the FreshPage byline.',
    meta: {},
  },
  {
    title: `${DEMO_TITLE_PREFIX} release process`,
    body: 'This page has an owner but has never been verified. FreshPage scores those '
      + 'signals separately, so the dashboard can explain exactly why a page ranks where it does.',
    meta: { owner: 'Demo owner' },
  },
  {
    title: `${DEMO_TITLE_PREFIX} API reference`,
    body: 'This page was verified when it was seeded, so its badge starts FRESH with a '
      + 'name and date attached. Verification, not editing, is what resets the clock.',
    meta: { verified: true },
  },
  {
    title: `${DEMO_TITLE_PREFIX} deprecated VPN setup`,
    body: 'The title says deprecated, nobody owns it, and its assigned review is already '
      + 'overdue. That combination is what the risk score is for: this page should sit '
      + 'at the top of the FreshPage dashboard.',
    meta: { overdueReview: true },
  },
];

// Creates clearly labelled pages in the first space the user can write
// to, each pre-loaded with a different FreshPage record so the dashboard
// shows the full signal range immediately. Partial success is reported,
// not hidden: if one create fails, the dashboard still returns with
// what was made.
resolver.define('seedDemo', async (req) => {
  const spaces = await confluence(api.route`/wiki/api/v2/spaces?limit=1&status=current`);
  const space = spaces?.results?.[0];
  if (!space) {
    throw new FreshPageError(
      'config',
      'No Confluence space found. Create a space first, then seed again.',
    );
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const created = [];
  const failures = [];
  for (const demo of DEMO_PAGES) {
    try {
      const page = await confluence(api.route`/wiki/api/v2/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spaceId: String(space.id),
          status: 'current',
          title: `${demo.title} [${stamp}]`,
          body: { representation: 'storage', value: `<p>${demo.body}</p>` },
        }),
      });
      const meta = {};
      if (demo.meta.owner) meta.owner = demo.meta.owner;
      if (demo.meta.verified) {
        meta.verifiedAt = new Date().toISOString();
        meta.verifiedBy = await verifierName(req.context?.accountId);
      }
      if (demo.meta.overdueReview) {
        const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
        meta.review = {
          reviewer: 'Demo reviewer',
          dueAt: yesterday.toISOString().slice(0, 10),
          assignedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
        };
      }
      if (Object.keys(meta).length > 0) await kvs.set(pageMetaKey(page.id), meta);
      created.push(page.title);
    } catch (error) {
      failures.push(error.message);
    }
  }
  if (created.length === 0) {
    throw new FreshPageError(
      'upstream',
      `Could not create demo pages. ${failures[0] ?? ''}`.trim(),
    );
  }
  const result = await dashboard();
  result.seeded = created;
  if (failures.length > 0) result.seedFailures = failures;
  return result;
});

exports.handler = resolver.getDefinitions();

async function dashboardForAgent() {
  try {
    return await dashboard();
  } catch {
    // No user context (agent invocation); fall back to the app identity.
    return dashboard(true);
  }
}

// Rovo action, also exposed as an MCP tool: which pages are rotten?
exports.listRottenPages = async (payload) => {
  const requested = Number(payload?.limit);
  const limit = Number.isFinite(requested)
    ? Math.min(Math.max(Math.floor(requested), 1), 50)
    : 20;
  const result = await dashboardForAgent();
  return {
    counts: result.counts,
    thresholds: result.thresholds,
    rottenPages: result.pages
      .filter((page) => page.status === 'rotten')
      .slice(0, limit)
      .map((page) => ({
        title: page.title,
        space: page.spaceName,
        ageDays: page.effectiveAgeDays,
        riskScore: page.riskScore,
        riskReasons: page.riskReasons.map((reason) => reason.label),
        owner: page.owner,
        lastVerified: page.verifiedAt,
        review: page.review.state === 'none' ? null : page.review,
        watchlistHits: page.watchlistHits,
      })),
  };
};

// Rovo action, also exposed as an MCP tool: how healthy is each space?
exports.getSpaceHealth = async () => {
  const result = await dashboardForAgent();
  return {
    counts: result.counts,
    spaces: result.spaces,
    trend: result.trend,
    warnings: result.warnings,
  };
};

// Weekly rot counts, appended to the snapshot history the dashboard
// trends against.
exports.weeklySnapshot = async () => {
  const result = await dashboard(true);
  const snapshot = { date: new Date().toISOString().slice(0, 10), counts: result.counts };
  const history = appendSnapshot(result.snapshots, snapshot);
  await kvs.set(SNAPSHOTS_KEY, history);
  return snapshot;
};
