// Mapping from Confluence REST API v2 page objects to FreshPage's page
// record. Pure functions, no Forge imports, so they are unit-tested with
// plain Node. v2 page shape (developer.atlassian.com/cloud/confluence/
// rest/v2/api-group-page): { id, status, title, spaceId, parentId,
// authorId, ownerId, createdAt, version: { createdAt, number, authorId },
// labels?: { results: [...] }, _links: { webui } }. There is no space
// key/name, no ancestors and no labels on list responses, and no user
// endpoint at all — those degrade to null/unknown, never to a guess.

// Cursor for the next page of a v2 list response. _links.next is a
// relative URL carrying ?cursor=...; only the cursor value is extracted
// and interpolated into a literal api.route template by the caller.
// Interpolating the whole URL would get its slashes URL-encoded by
// Forge, which is how the old code broke.
function cursorFromNext(next) {
  if (!next || typeof next !== 'string') return null;
  try {
    return new URL(next, 'https://placeholder.invalid').searchParams.get('cursor');
  } catch {
    return null;
  }
}

function toPage(result, meta, spacesById) {
  const space = spacesById?.[String(result.spaceId)] ?? null;
  const labels = result.labels?.results;
  const webui = result._links?.webui ?? null;
  return {
    id: String(result.id),
    title: result.title,
    spaceId: result.spaceId != null ? String(result.spaceId) : null,
    spaceKey: space?.key ?? null,
    spaceName: space?.name ?? null,
    // Last edit is the current version's creation time; page createdAt
    // is only a fallback for a malformed version object.
    updatedAt: result.version?.createdAt ?? result.createdAt ?? null,
    createdAt: result.createdAt ?? null,
    url: webui ? (webui.startsWith('/wiki') ? webui : `/wiki${webui}`) : null,
    // FreshPage's own owner record. Confluence's ownerId is an account
    // ID with no v2 name lookup, so it is kept separate and never shown
    // as a name; ownerless scoring stays about the FreshPage record.
    owner: meta?.owner ?? null,
    confluenceOwnerId: result.ownerId ?? null,
    verifiedAt: meta?.verifiedAt ?? null,
    verifiedBy: meta?.verifiedBy ?? null,
    review: meta?.review ?? null,
    // Orphan means no parent page and no labels. List responses carry
    // no labels, so orphan is only decidable when labels were fetched
    // (single-page get with include-labels); otherwise null = unknown,
    // and unknown never scores as orphaned.
    orphan: Array.isArray(labels)
      ? !result.parentId && labels.length === 0
      : null,
  };
}

module.exports = { cursorFromNext, toPage };
