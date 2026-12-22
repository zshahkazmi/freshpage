// Space-level health and snapshot trend, computed from enriched pages
// (see risk.js). Pure functions; the dashboard renders what these return.

function healthBand(health, rottenShare) {
  if (health >= 80 && rottenShare < 0.1) return 'healthy';
  if (health >= 55 && rottenShare < 0.35) return 'watch';
  return 'critical';
}

// One row per space, worst first. Health is 100 minus the mean risk
// score, so a space full of ownerless rotten pages cannot hide behind a
// few fresh ones the way a simple "% fresh" would let it.
function spaceHealth(pages) {
  const bySpace = new Map();
  for (const page of pages || []) {
    const key = page.spaceKey || page.spaceName || 'unknown';
    if (!bySpace.has(key)) {
      bySpace.set(key, {
        spaceKey: page.spaceKey ?? null,
        spaceName: page.spaceName || page.spaceKey || 'Unknown space',
        total: 0,
        fresh: 0,
        aging: 0,
        rotten: 0,
        ownerless: 0,
        overdue: 0,
        scoreTotal: 0,
      });
    }
    const row = bySpace.get(key);
    row.total += 1;
    if (Object.hasOwn(row, page.status)) row[page.status] += 1;
    if (page.ownerless) row.ownerless += 1;
    if (page.review?.state === 'overdue') row.overdue += 1;
    row.scoreTotal += page.riskScore ?? 0;
  }
  return [...bySpace.values()]
    .map((row) => {
      const averageRisk = row.total ? Math.round(row.scoreTotal / row.total) : 0;
      const health = 100 - averageRisk;
      const rottenShare = row.total ? row.rotten / row.total : 0;
      const { scoreTotal, ...rest } = row;
      return {
        ...rest,
        averageRisk,
        health,
        rottenShare: Math.round(rottenShare * 100),
        band: healthBand(health, rottenShare),
      };
    })
    .sort((a, b) => (a.health - b.health) || (b.total - a.total));
}

function rottenShare(counts) {
  return counts?.total ? counts.rotten / counts.total : 0;
}

// Latest snapshot against the one before it. Direction is judged on the
// rotten share, not the raw count, because the scan size can change
// between snapshots and a bigger scan should not read as decay.
function snapshotTrend(snapshots) {
  const history = (snapshots || []).filter((entry) => entry?.counts);
  if (history.length < 2) return null;
  const [previous, latest] = history.slice(-2);
  const shareDelta = rottenShare(latest.counts) - rottenShare(previous.counts);
  const direction = Math.abs(shareDelta) < 0.005
    ? 'flat'
    : shareDelta < 0 ? 'improving' : 'worsening';
  return {
    from: previous.date,
    to: latest.date,
    direction,
    rottenDelta: latest.counts.rotten - previous.counts.rotten,
    rottenShareDeltaPoints: Math.round(shareDelta * 1000) / 10,
    ownerlessDelta: (latest.counts.ownerless ?? 0) - (previous.counts.ownerless ?? 0),
  };
}

// Append a snapshot to the stored history, replacing a same-day entry
// and keeping the most recent `cap` entries. Weekly snapshots plus a
// manual "record now" button share this path.
function appendSnapshot(history, snapshot, cap = 26) {
  const kept = (history || []).filter((entry) => entry?.date !== snapshot.date);
  kept.push(snapshot);
  kept.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return kept.slice(-cap);
}

module.exports = { spaceHealth, snapshotTrend, appendSnapshot, healthBand };
