import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cursorFromNext, toPage } = require('../src/lib/v2map.js');

// Cursor extraction from _links.next
assert.equal(
  cursorFromNext('/wiki/api/v2/pages?limit=250&cursor=eyJpZCI6IjE1MyJ9'),
  'eyJpZCI6IjE1MyJ9',
);
assert.equal(cursorFromNext('/wiki/api/v2/pages?limit=250'), null);
assert.equal(cursorFromNext(null), null);
assert.equal(cursorFromNext(undefined), null);

// v2 list page: no labels, space resolved from the spaces map,
// updatedAt from version.createdAt, orphan unknown.
const listed = toPage({
  id: '229471',
  title: 'Onboarding',
  spaceId: '65537',
  parentId: null,
  ownerId: '712020:abc',
  createdAt: '2024-01-01T00:00:00.000Z',
  version: { createdAt: '2025-06-01T00:00:00.000Z', number: 7, authorId: '712020:abc' },
  _links: { webui: '/spaces/ENG/pages/229471/Onboarding' },
}, null, { 65537: { key: 'ENG', name: 'Engineering' } });
assert.equal(listed.updatedAt, '2025-06-01T00:00:00.000Z');
assert.equal(listed.spaceKey, 'ENG');
assert.equal(listed.spaceName, 'Engineering');
assert.equal(listed.url, '/wiki/spaces/ENG/pages/229471/Onboarding');
assert.equal(listed.orphan, null);
assert.equal(listed.owner, null);
assert.equal(listed.confluenceOwnerId, '712020:abc');

// Single-page get with labels: orphan decidable both ways.
const orphan = toPage({
  id: '1', title: 'Root', spaceId: '9', parentId: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  labels: { results: [] }, _links: { webui: '/wiki/spaces/X/pages/1' },
}, { owner: 'Sam', verifiedAt: '2026-01-01T00:00:00.000Z', verifiedBy: null }, {});
assert.equal(orphan.orphan, true);
assert.equal(orphan.updatedAt, '2024-01-01T00:00:00.000Z'); // createdAt fallback
assert.equal(orphan.url, '/wiki/spaces/X/pages/1'); // no double /wiki
assert.equal(orphan.owner, 'Sam');
assert.equal(orphan.spaceName, null);

const labelled = toPage({
  id: '2', title: 'Root labelled', spaceId: '9', parentId: null,
  labels: { results: [{ id: '3', name: 'policy' }] },
}, null, {});
assert.equal(labelled.orphan, false);

const child = toPage({
  id: '4', title: 'Child', spaceId: '9', parentId: '1',
  labels: { results: [] },
}, null, {});
assert.equal(child.orphan, false);

console.log('v2map tests passed');
