# Story: Feed pagination ("Load older posts") and windowing

**Feature:** Feeds & discovery  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** In Progress (demo scope built; windowing deferred)
**Requirements:** NFR-002, SOC-071 (SOC-040, SOC-042, SOC-080, SOC-081, SOC-083, COR-001, COR-053, NFR-001)  ·  **Design decisions:** D1-005  ·  **Issue:** #345

## Context
`GET /api/feed` returns at most the newest 200 posts (`PostReadService.FeedTake`) and had no way to ask for
older ones. About 100 players plus the engine pass 200 posts within minutes, so everything older became
unreachable: on the main feed, and on the hashtag page and search, which only filtered that same newest-200 set
in the browser. Participant world (Pulse Social skin).

This story is split. **Part A** is the January demo scope (Jonathan's comment on #345): older posts stay
reachable on the feed, profiles, search and hashtags. **Part B** is real windowing, which can follow.

How each view got its posts before this story:

| View | Source | Gap |
|------|--------|-----|
| All Posts, Following | newest 200, frozen baseline + pill | nothing older reachable |
| Hashtag page | browser filter of the newest 200 | older matches unreachable even if the feed paged |
| Search | browser filter of the live newest-200 Explore baseline | same |
| Profile: Posts, Media | `GET /api/personas/{id}/posts`, paged (#982) | none |
| Profile: Posts & replies, Likes | browser filter of the exercise's newest 200 posts and replies | a persona's older replies and older liked posts unreachable |

## Acceptance Criteria

### Part A: load older (demo scope)
- [x] **Paged read.** `GET /api/feed` takes `take` (1 to 200) and a `(before, beforeId)` cursor. Order is scenario
      time, newest first, then post id. Following a cursor to the end returns every post exactly once, including when
      many posts share one instant. A call with no `take` still returns the newest 200, so existing callers (Trending,
      notifications, the staff live world) are unchanged.
- [x] **Small first load.** The All Posts and Following feeds ask for 50 posts first, and 50 for each older page.
- [x] **Feed.** "Load older posts" under the All Posts and Following feeds adds the next page below what is shown.
      It is absent when there is nothing older (one exception under Known limits).
- [x] **Hashtags.** The hashtag page reads posts carrying that tag from the server (`tag=`), with "Load older posts".
      The server's idea of a hashtag matches the client's (`utils/hashtags.ts`). The count shows "100+ posts" while
      older ones remain, so it never understates silently.
- [x] **Search.** A settled query also searches the server (`q=`), so matches older than the loaded posts appear, with
      "Load older results". "No results" is only said once the server has answered.
- [x] **Profiles.** Posts & replies and Likes page the same way as Posts and Media. Likes are still the viewer's own
      only: the server uses the session's persona and takes no persona id.
- [x] **The pill composes.** Arrivals still wait behind the pill while older pages load, and a post is never shown
      twice. If posts were missed (more than 200 waited behind the pill, or the live connection dropped), tapping the
      pill reads a fresh first page instead of leaving an unreachable hole between the new posts and the old ones.
      Older pages stay when the fresh page reaches them, and are loaded again when it does not.
- [x] **Take-downs.** A taken-down post leaves older pages, the hashtag page and search results at once.
- [x] **No scroll jump (NFR-001).** Older posts are added below the reader. Nothing above moves, and focus is not lost.
- [x] **Failure.** A failed older page says so in words and can be retried. What was already loaded stays.
- [x] Isolation (COR-001): the exercise comes from the session. No view sends an exercise id, and a cursor from another
      exercise returns only the caller's posts.
- [x] Scenario time (COR-053): the cursor and the order use scenario time only.
- [x] Accessibility (NFR-001): a real button with a 44px target. The number of posts added is announced politely, and
      the added posts themselves are not read out.
- [x] Content security (NFR-004): the query is a parameter with its wildcards escaped, and is length-limited.
- [x] No-enterprise-look (D0 §2): Pulse skin, no COBRA, no default MUI look.
- [x] User guide: `docs/guide/participant-guide.md` describes "Load older posts".

### Part B: windowing (deferred)
- [ ] Only the visible rows are in the DOM on a large feed, smooth at the NFR-002 / SOC-071 burst rate.
- [ ] Older pages load on scroll.

## Out of Scope
- Part B in the demo build. Rows vary in height (media, link cards, quotes), and a virtualized list would have to keep
  scroll restoration, the media viewer, focus after a take-down and the pill's jump to the top all working. The first
  page dropping from 200 rows to 50 already cuts the initial DOM by three quarters. That is too much risk for January.
- Server-side ranking for "Top". Top orders the posts that are loaded; loading older posts adds candidates.
- A search index. Search and hashtags scan one exercise's posts.
- Trending, which is a recent-activity view by design and still reads the newest 200.
- Idempotent post creation (#455).

## Technical Notes
- **Backend.** `Features/Social/PostPageCursor.cs` parses `before` / `beforeId` / `take` for both the feed and the
  persona timeline. `PostReadService` applies one shared keyset filter. The id comparison runs in SQL, the same
  comparison `ORDER BY Id` uses.
- **`tag`** compiles to one `LIKE` pattern under a binary collation, so `#water` does not match `#waters`, `C#water` or
  `#wateré` differently from the client.
- **`q`** is a superset filter: every term must appear, or, with a leading `#`, a tag must start with it. The client
  applies its own matcher to the result, so both sources of results follow one rule.
- **No migration.** Reads seek `IX_Posts_ExerciseId` and sort that exercise's posts, as the unpaged read always did. An
  index on `(ExerciseId, CreatedScenarioTime, Id)` would remove the sort and is a follow-up.
- **Frontend.** `hooks/usePostPages.ts` is the one paging hook (first page, older pages, refresh, stale-answer guard).
  `useFeed`, the hashtag page, search and the profile's Posts & replies and Likes tabs use it. The cursor is taken from
  the raw page, not from the shown rows, so a skipped or removed post never shifts it.
- **Two lists.** Older pages render in their own list, because the main feed list is a polite live region and would
  otherwise read out 50 posts.

## Known limits
- When the number of posts is an exact multiple of the page size, the button is offered once more, and pressing it says
  "No older posts".
- After a dropped connection comes back, the pill appears with the next arrival, not at once. Tapping it then reads the
  posts that were missed.

## Dependencies
Stories 01, 02, 04. The persona timeline cursor (persona-management 04, PR #982).

## Tests
- `src/Pulse.WebApi.Tests/Features/Social/FeedPagingEndpointTests.cs`: paging across ties, defaults, bad input, tag and
  text matching, likes, replies on the timeline, isolation.
- `src/frontend/src/features/social/hooks/usePostPages.test.ts`: cursor, end of list, failure and retry, stale answers.
- `src/frontend/src/features/social/pages/Feed.loadOlder.test.tsx`: pill, gap refresh, take-downs, focus, announcement.
- `HashtagFeed.loadOlder.test.tsx`, `SearchBox.older.test.tsx`, `Profile.repliesPaging.test.tsx`.
