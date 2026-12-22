import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  BAND_APPEARANCE,
  BAND_LABEL,
  RISK_APPEARANCE,
  STATUS_APPEARANCE,
  STATUS_LABEL,
  ageText,
  errorText,
  pageMatches,
  reasonsText,
  reviewText,
  valueFromChange,
} from './shared';

const STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'rotten', label: 'Rotten' },
  { key: 'aging', label: 'Aging' },
  { key: 'fresh', label: 'Fresh' },
];

const TOGGLES = [
  { key: 'ownerless', label: 'Ownerless' },
  { key: 'overdue', label: 'Review overdue' },
  { key: 'watchlist', label: 'Watchlist hit' },
  { key: 'orphan', label: 'Orphan' },
];

const PAGE_SIZE = 50;

function parseDays(value, label, { allowZero = true } = {}) {
  const days = Number(value);
  const minimum = allowZero ? 0 : 1;
  if (value.trim() === '' || !Number.isInteger(days) || days < minimum) {
    throw new Error(`${label} must be a whole number of days, ${minimum} or more.`);
  }
  return days;
}

function trendText(trend) {
  if (!trend) return null;
  const points = Math.abs(trend.rottenShareDeltaPoints);
  if (trend.direction === 'flat') {
    return `Rotten share unchanged since ${trend.from}.`;
  }
  const verb = trend.direction === 'improving' ? 'down' : 'up';
  return `Rotten share ${verb} ${points} points since ${trend.from} `
    + `(${trend.rottenDelta >= 0 ? '+' : ''}${trend.rottenDelta} rotten pages).`;
}

const App = () => {
  const [pages, setPages] = useState([]);
  const [counts, setCounts] = useState(null);
  const [spaces, setSpaces] = useState([]);
  const [trend, setTrend] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [watchlist, setWatchlist] = useState([]);
  const [watchlistInput, setWatchlistInput] = useState('');
  const [filters, setFilters] = useState({
    status: 'all', ownerless: false, overdue: false,
    watchlist: false, orphan: false, query: '',
  });
  const [sort, setSort] = useState('risk');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [agingDays, setAgingDays] = useState('90');
  const [rottenDays, setRottenDays] = useState('180');
  const [bulkOwner, setBulkOwner] = useState('');
  const [bulkReviewer, setBulkReviewer] = useState('');
  const [bulkDueDays, setBulkDueDays] = useState('14');
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [note, setNote] = useState(null);

  const apply = (result) => {
    if (!result) return;
    if (Array.isArray(result.pages)) setPages(result.pages);
    if (result.counts) setCounts(result.counts);
    if (Array.isArray(result.spaces)) setSpaces(result.spaces);
    if (result.trend !== undefined) setTrend(result.trend);
    if (Array.isArray(result.warnings)) setWarnings(result.warnings);
    if (Array.isArray(result.watchlist)) {
      setWatchlist(result.watchlist);
      setWatchlistInput(result.watchlist.join(', '));
    }
    if (result.thresholds) {
      setAgingDays(String(result.thresholds.agingDays));
      setRottenDays(String(result.thresholds.rottenDays));
    }
    if (result.seeded) {
      const failures = result.seedFailures?.length
        ? ` ${result.seedFailures.length} page(s) could not be created.`
        : '';
      setNote(`Created ${result.seeded.length} demo pages in your first space.${failures}`);
    }
    if (result.bulk) {
      setNote(
        `Bulk assignment updated ${result.bulk.updated} page(s)`
        + (result.bulk.failed ? `; ${result.bulk.failed} failed and were left unchanged.` : '.'),
      );
    }
    setConfirmBulk(false);
    setVisible(PAGE_SIZE);
  };

  const run = async (action) => {
    setBusy(true);
    setError(null);
    try {
      apply(await action());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    invoke('getDashboard')
      .then(apply)
      .catch((err) => setError(errorText(err)))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const matches = pages.filter((page) => pageMatches(page, filters));
    if (sort === 'stalest') {
      return [...matches].sort(
        (a, b) => (b.effectiveAgeDays ?? -1) - (a.effectiveAgeDays ?? -1),
      );
    }
    return matches; // Backend order is riskiest first.
  }, [pages, filters, sort]);

  const setFilter = (patch) => {
    setFilters((current) => ({ ...current, ...patch }));
    setConfirmBulk(false);
    setVisible(PAGE_SIZE);
  };

  const saveThresholds = () => run(async () => invoke('setThresholds', {
    agingDays: parseDays(agingDays, 'Aging after'),
    rottenDays: parseDays(rottenDays, 'Rotten after'),
  }));

  const saveWatchlist = () => run(
    () => invoke('setWatchlist', { terms: watchlistInput }),
  );

  const bulkAssign = () => {
    if (!confirmBulk) {
      setConfirmBulk(true);
      return;
    }
    run(async () => invoke('bulkAssign', {
      pageIds: filtered.map((page) => page.id),
      owner: bulkOwner,
      reviewer: bulkReviewer,
      dueInDays: bulkReviewer.trim()
        ? parseDays(bulkDueDays, 'Review due in', { allowZero: false })
        : undefined,
    }));
  };

  const emptySite = !loading && counts?.total === 0;

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h2">FreshPage</Heading>
        <Text>
          Content audits keep finding 35–41% of Confluence pages untouched
          for six months or more, and Atlassian's own research puts finding
          information at the top of developer friction. Pages below are
          ranked by rot risk — age, ownership, verification, deprecated
          terms, overdue reviews — with the reasons shown. Work the top
          of the list.
        </Text>
      </Stack>

      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {note && (
        <SectionMessage appearance="success">
          <Text>{note}</Text>
        </SectionMessage>
      )}
      {warnings.map((warning) => (
        <SectionMessage key={warning} appearance="warning">
          <Text>{warning}</Text>
        </SectionMessage>
      ))}

      {/* Seed stays reachable when the first load fails or the site is
          empty (counts null), so it lives outside the counts block. */}
      {!loading && (
        <Inline space="space.100">
          <Button isDisabled={busy} onClick={() => run(() => invoke('seedDemo'))}>
            Seed demo pages
          </Button>
          {counts && (
            <Button isDisabled={busy} onClick={() => run(() => invoke('recordSnapshot'))}>
              Record snapshot
            </Button>
          )}
        </Inline>
      )}

      {loading ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner />
          <Text>Scanning the oldest-modified pages…</Text>
        </Inline>
      ) : counts && (
        <Stack space="space.100">
          <Inline space="space.100">
            <Lozenge appearance="removed">{`Rotten ${counts.rotten}`}</Lozenge>
            <Lozenge appearance="moved">{`Aging ${counts.aging}`}</Lozenge>
            <Lozenge appearance="success">{`Fresh ${counts.fresh}`}</Lozenge>
            <Lozenge appearance="default">{`Ownerless ${counts.ownerless}`}</Lozenge>
            <Lozenge appearance="default">{`Review overdue ${counts.overdue ?? 0}`}</Lozenge>
            <Lozenge appearance="default">{`Watchlist ${counts.watchlist ?? 0}`}</Lozenge>
          </Inline>
          <Text>
            {`Scanned ${counts.total} page${counts.total === 1 ? '' : 's'} `
              + '(oldest-modified first, up to 500, plus any FreshPage demo pages).'}
            {trendText(trend) ? ` ${trendText(trend)}` : ''}
          </Text>
        </Stack>
      )}

      {emptySite && (
        <Stack space="space.100">
          <Heading as="h3">Nothing to scan yet</Heading>
          <Text>
            This site has no pages FreshPage can see. Seed the demo pages to
            see the full loop in a minute: a rotten page, an owned page, a
            verified page, and a deprecated page with an overdue review.
            Then set "Rotten after" to 0 below and watch the badges move.
          </Text>
        </Stack>
      )}

      {!loading && spaces.length > 0 && (
        <Stack space="space.100">
          <Heading as="h3">Space health</Heading>
          {spaces.slice(0, 6).map((space) => (
            <Inline key={space.spaceKey || space.spaceName} space="space.100" alignBlock="center">
              <Lozenge appearance={BAND_APPEARANCE[space.band]}>
                {`${BAND_LABEL[space.band]} ${space.health}`}
              </Lozenge>
              <Text>
                {`${space.spaceName} — ${space.total} scanned, ${space.rotten} rotten `
                  + `(${space.rottenShare}%), ${space.ownerless} ownerless`
                  + (space.overdue ? `, ${space.overdue} review(s) overdue` : '')}
              </Text>
            </Inline>
          ))}
          {spaces.length > 6 && (
            <Text>{`Plus ${spaces.length - 6} healthier space(s) not shown.`}</Text>
          )}
        </Stack>
      )}

      {!loading && !emptySite && (
        <Stack space="space.150">
          <Heading as="h3">Review queue</Heading>
          <Inline space="space.100">
            {STATUS_FILTERS.map(({ key, label }) => (
              <Button
                key={key}
                appearance={filters.status === key ? 'primary' : 'default'}
                isDisabled={busy}
                onClick={() => setFilter({ status: key })}
              >
                {label}
              </Button>
            ))}
            {TOGGLES.map(({ key, label }) => (
              <Button
                key={key}
                appearance={filters[key] ? 'primary' : 'default'}
                isDisabled={busy}
                onClick={() => setFilter({ [key]: !filters[key] })}
              >
                {label}
              </Button>
            ))}
            <Button
              appearance={sort === 'risk' ? 'primary' : 'default'}
              isDisabled={busy}
              onClick={() => setSort('risk')}
            >
              Riskiest first
            </Button>
            <Button
              appearance={sort === 'stalest' ? 'primary' : 'default'}
              isDisabled={busy}
              onClick={() => setSort('stalest')}
            >
              Stalest first
            </Button>
          </Inline>
          <Label labelFor="freshpage-search">Search title, space or owner</Label>
          <Textfield
            id="freshpage-search"
            value={filters.query}
            onChange={(event) => setFilter({ query: valueFromChange(event) })}
            placeholder="e.g. onboarding"
          />
          <Text>
            {`${filtered.length} page${filtered.length === 1 ? '' : 's'} match. `
              + 'Filters compose: Rotten + Ownerless means both.'}
          </Text>

          <Stack space="space.100">
            <Heading as="h4">Assign to all matching pages</Heading>
            <Label labelFor="freshpage-bulk-owner">Owner (optional)</Label>
            <Textfield
              id="freshpage-bulk-owner"
              value={bulkOwner}
              onChange={(event) => { setBulkOwner(valueFromChange(event)); setConfirmBulk(false); }}
              placeholder="Who keeps these pages true?"
            />
            <Label labelFor="freshpage-bulk-reviewer">Reviewer (optional)</Label>
            <Textfield
              id="freshpage-bulk-reviewer"
              value={bulkReviewer}
              onChange={(event) => { setBulkReviewer(valueFromChange(event)); setConfirmBulk(false); }}
              placeholder="Who should check them?"
            />
            <Label labelFor="freshpage-bulk-due">Review due in (days)</Label>
            <Textfield
              id="freshpage-bulk-due"
              value={bulkDueDays}
              onChange={(event) => { setBulkDueDays(valueFromChange(event)); setConfirmBulk(false); }}
            />
            <Button
              appearance={confirmBulk ? 'danger' : 'primary'}
              isDisabled={busy || filtered.length === 0}
              onClick={bulkAssign}
            >
              {confirmBulk
                ? `Confirm: assign to ${filtered.length} page(s)`
                : `Assign to ${filtered.length} matching page(s)`}
            </Button>
          </Stack>
        </Stack>
      )}

      {!loading && !emptySite && filtered.length === 0 && (
        <Text>
          Nothing matches these filters. That is either good news, or the
          thresholds below are too generous.
        </Text>
      )}

      <Stack space="space.150">
        {filtered.slice(0, visible).map((page) => (
          <Stack key={page.id} space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance={RISK_APPEARANCE[page.riskLevel]}>
                {`Risk ${page.riskScore}`}
              </Lozenge>
              <Lozenge appearance={STATUS_APPEARANCE[page.status]}>
                {STATUS_LABEL[page.status]}
              </Lozenge>
              {page.url
                ? <Link href={page.url}>{page.title}</Link>
                : <Text>{page.title}</Text>}
            </Inline>
            <Text>
              {[
                page.spaceName || page.spaceKey || 'Unknown space',
                ageText(page),
                page.owner ? `Owner: ${page.owner}` : 'No owner',
                page.verifiedAt
                  ? `Verified ${page.verifiedAt.slice(0, 10)}`
                  : 'Never verified',
                reviewText(page),
              ].filter(Boolean).join(' · ')}
            </Text>
            {reasonsText(page) && (
              <Text>{`Why: ${reasonsText(page)}`}</Text>
            )}
          </Stack>
        ))}
      </Stack>
      {filtered.length > visible && (
        <Button isDisabled={busy} onClick={() => setVisible(visible + PAGE_SIZE)}>
          {`Show more (${filtered.length - visible} remaining)`}
        </Button>
      )}

      <Stack space="space.100">
        <Heading as="h3">Settings</Heading>
        <Label labelFor="freshpage-aging">Aging after (days)</Label>
        <Textfield
          id="freshpage-aging"
          value={agingDays}
          onChange={(event) => setAgingDays(valueFromChange(event))}
        />
        <Label labelFor="freshpage-rotten">
          Rotten after (days) — 0 makes every unverified page rotten, for demos
        </Label>
        <Textfield
          id="freshpage-rotten"
          value={rottenDays}
          onChange={(event) => setRottenDays(valueFromChange(event))}
        />
        <Button appearance="primary" isDisabled={busy} onClick={saveThresholds}>
          Save thresholds
        </Button>
        <Label labelFor="freshpage-watchlist">
          Deprecated terms watchlist (comma-separated, matched in titles)
        </Label>
        <Textfield
          id="freshpage-watchlist"
          value={watchlistInput}
          onChange={(event) => setWatchlistInput(valueFromChange(event))}
          placeholder="deprecated, legacy, old process"
        />
        <Text>
          {watchlist.length
            ? `Watching for: ${watchlist.join(', ')}. Titles only — FreshPage never copies page content.`
            : 'Watchlist is empty. Add terms your team has retired, e.g. a renamed product.'}
        </Text>
        <Button appearance="primary" isDisabled={busy} onClick={saveWatchlist}>
          Save watchlist
        </Button>
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
