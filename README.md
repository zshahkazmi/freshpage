# FreshPage

Built for [Codegeist 2026](https://devpost.com/software/freshpage-j9k7s1). [59-second demo video](https://youtu.be/nxXAW5rTryI). Judges: use the Forge installation link in the Devpost submission, install on any Confluence Cloud site, then Apps → FreshPage → Seed demo pages.

Content audits keep finding the same thing: 35–41% of Confluence pages
have not been touched in six months or more. Atlassian's own
developer-experience research puts "finding information" at the top of
developer friction — and part of that friction is trust. Search returns
the stale page anyway, and AI assistants quote it with confidence.
Nothing on the page says whether it is still true, who owns it, or who
last checked.

FreshPage closes that loop on the page itself:

- **Byline badge on every page** — FRESH, AGING or ROTTEN from the last
  edit or last verification, whichever is newer, plus a 0–100 rot risk
  score with its reasons ("No owner · Never verified · Title mentions
  'deprecated'").
- **Verify still true** — one click records who checked the page and
  when, and completes any assigned review.
- **Owner and review queue** — a named owner per page, reviews assigned
  to a person with a due date, overdue reviews flagged in the byline
  and on the dashboard.
- **Dashboard ranked by risk, not just age** — a deprecated, ownerless
  runbook with an overdue review outranks an old policy that was
  verified last week. Filters compose (Rotten + Ownerless + overdue),
  with title/space/owner search.
- **Bulk assignment** — assign an owner and/or reviewer to every page
  matching the current filters, behind a two-step confirm, with
  partial failures reported.
- **Space health** — per-space health score, rotten share, ownerless
  and overdue counts, worst space first.
- **Deprecated-terms watchlist** — configurable terms matched in page
  titles (default: `deprecated`). Titles only; page content is never
  copied into storage.
- **Snapshot trend** — weekly snapshots plus a manual "Record
  snapshot"; the dashboard shows whether the rotten share is improving
  or worsening since the previous snapshot.
- **Agent tools** — Rovo actions, also exposed over MCP:
  `list-rotten-pages` and `get-space-health`, so agents answer from the
  same scored data instead of guessing.

Built for Codegeist 2026. Runs entirely on Atlassian Forge; there is
no external server and no paid API.

## How it works

- `confluence:contentBylineItem` — badge, risk score, verify button,
  owner and review assignment on each page.
- `confluence:globalPage` — dashboard over the 500 oldest-modified
  pages (CQL `order by lastmodified asc`, paginated), plus any seeded
  demo pages. When the site has more pages than the scan cap, the UI
  says so and counts are labelled as scan counts.
- `action` + `rovo:mcp` — the two agent tools above.
- `scheduledTrigger` — weekly snapshot appended to a 26-entry history.

Pure logic lives in three modules, unit-tested with plain Node
(`npm test`):

- `src/lib/freshness.js` — classification (fresh/aging/rotten) from
  edit and verification dates.
- `src/lib/risk.js` — the risk score and its weights, watchlist
  matching, review state. Every point is explained in `riskReasons`;
  there is no model deciding whether a page is stale.
- `src/lib/report.js` — space health, snapshot trend, history upkeep.

`src/index.js` is orchestration only: Confluence REST through
`@forge/api`, KVS reads/writes, error categorisation
(permission / not-found / rate-limit / upstream / config / validation)
so the UI can say what kind of problem occurred. UI calls run as the
viewing user, so page visibility follows their permissions; the weekly
snapshot runs as the app because a scheduled trigger has no user, and
agent actions fall back to the app identity when invoked without one.

Storage (Forge KVS, scoped to the installation): thresholds, watchlist,
per-page records (owner, verification, review assignment), and snapshot
history. Page content is never stored.

## Deploy (Windows, PowerShell)

Prerequisites: Node 20+, Forge CLI, `forge login` done.

1. Clone this repository and open the folder.
2. ```powershell
   cd freshpage
   npm install
   ```
3. Register the app. This writes the real app ID into `manifest.yml`;
   after this step, never overwrite `manifest.yml`.
   ```powershell
   forge register
   ```
   Name it `freshpage` if asked, and register a new app rather than
   picking an existing one.
4. ```powershell
   forge deploy
   forge install --site <your-site>.atlassian.net --product confluence
   ```
   Approve the scopes when asked. If it says already installed, add
   `--upgrade`.
5. Open https://<your-site>.atlassian.net/wiki — FreshPage is in
   the Apps menu, and every page gets a Freshness byline.
6. Smoke test: dashboard → "Seed demo pages" (four pages: unverified,
   owned, verified, and a deprecated page with an overdue review that
   should top the risk ranking) → set "Rotten after" to `0`, save,
   pages turn ROTTEN → open one, "Verify still true" in the byline,
   badge goes FRESH → reset thresholds to 90 / 180.
7. Production and the judges' installation link:
   ```powershell
   forge deploy -e production
   ```
   Then Developer Console → the app → Distribution → Edit → Sharing
   with anyone → Company `Zaigham Abbas`, support
   `zshahkazmi@gmail.com`, privacy policy
   `https://github.com/zshahkazmi/freshpage/blob/main/PRIVACY.md`
   (create the repo first), stores personal data: No → Save → select
   Confluence → copy the installation link for Devpost.

## Scopes

| Scope | Why |
|---|---|
| `storage:app` | Thresholds, watchlist, verification/review records, owners, snapshots in KVS |
| `read:confluence-content.all` | List pages, dates, ancestors and labels for scoring |
| `read:confluence-space.summary` | Space names and keys for labels and seeding |
| `write:confluence-content` | Only the labelled "Seed demo pages" button |

## Limitations, stated plainly

- The dashboard scans the 500 oldest-modified pages, not the whole
  site. That is the right end to look at, but counts are scan counts
  and the UI labels them as such, with a warning when truncated.
- The owner and reviewer are FreshPage records (names entered by
  users), not Confluence's native page owner or a user picker. That
  keeps the app free of directory scopes; it also means no
  notifications are sent. Overdue reviews surface in FreshPage, not in
  anyone's inbox.
- Verifying resets the freshness clock in FreshPage only; it does not
  edit the page.
- The watchlist matches titles only, by design: scanning bodies would
  mean copying content into the app's reach for a marginal gain.
- Orphan detection (no parent, no labels) is a weak signal and is
  weighted accordingly; space home pages can trip it.
- The MCP tools need Rovo enabled on the site before an agent can
  invoke them. The actions deploy either way.

## Roadmap

Owner nudges when a page crosses a threshold, per-space thresholds,
Teamwork Graph signals so pages linked from active Jira work rank
first, and a Marketplace listing once the review queue has real users
behind it.
