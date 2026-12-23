# Top Stories board (`/staff/top-stories`)

STAFF world (COBRA). Exercise-portal story 22 (#785), PRT-004.

One place to see and order what the portal's Top Stories module leads with, across all news
outlets. Controllers pin, unpin and reorder; planners read. Pin / unpin / reorder are F07
`feature` and `feature/reorder`; the server audits each one.

| File | What |
|---|---|
| `boardModel.ts` | The participant ordering, mirrored: rank, then recency; lead; slot count |
| `useTopStoriesBoard.ts` | Published news list, live retraction, commands, stale-view check |
| `reorderService.ts` | The one call the authoring seam lacks: `feature/reorder` |
| `TopStoriesBoard.tsx`, `BoardStoryRow.tsx` | The surface |
| `TopStoriesBoardRoute.tsx` | Staff shell composition |

The registry entry exists only while the `portal` channel is offered
(`core/config/offeredFeatures.ts`), so with Portal hidden there is no nav item and no route.

**Tie-break difference.** Two stories with the same rank (or both unpinned) and the same publish
instant are ordered by id. The board compares the id as a string; SQL Server orders
`uniqueidentifier` by byte groups in a different sequence, so such a pair can appear the other way
round on the portal.

Not built: "Preview as participant" of the portal. The staff preview stage mounts only Social, and
the portal module and mount (stories 09, 17) are not merged.
