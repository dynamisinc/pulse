# features/news: the news channel mount

News-network story 02 (#719), with the section pages of story 16 (#733). Participant world. This
folder is the channel's single registration and the thin containers that feed the presentational
pages.

```
index.ts                  registerChannel({ id: 'news', pathPrefix: '/news', ... }) (side effect)
NewsChannel.tsx           root element: focus scope, polite title announcer, route boundary
routeTable.ts             the four route patterns + pure matchNewsRoute() (segment count)
routes.tsx                NewsRouteView: route match -> container
containers/               OutletIndexContainer, OutletHomeContainer, SectionContainer,
                          ArticleContainer, NewsStates (loading / error), useOutletLookup,
                          useHomeArrivals, NewsRouteBoundary, newsPageContext (title + focus)
section/                  SectionPage + sectionModel (story 16)
```

## Wiring (orchestrator-owned seam)

`App.tsx` imports the registration for its side effect, next to Social's:

```ts
import './features/news'
```

Nothing else changes: the registry, the shell and `ChannelRouter` are not edited. Until the
import exists the channel is simply not registered (`/news` is the participant not-found).

## Routes (matched by segment count; no slug is reserved)

| Path | View |
|---|---|
| `/news` | outlet index (0: empty state, 1: redirect to that outlet, n: list) |
| `/news/:outletSlug` | `OutletHome` (story 15) |
| `/news/:outletSlug/section/:category` | `SectionPage` (story 16) |
| `/news/:outletSlug/:contentSlug` | `ArticlePage` (story 04) |

## Rules this mount keeps

- **Skins per subtree.** `themeScope` is a pass-through; every outlet route mounts its own
  `OutletSkinScope`. Not-found, loading-before-outlet and error states, the shell and the alert
  bar sit OUTSIDE any outlet scope (exercise brand).
- **One not-found.** Unknown outlet, unknown / draft / scheduled / other-exercise item and a
  disabled channel all render the same `ChannelNotFound`. The outlet is resolved from the
  exercise's enabled outlets (`useOutlets('news')`), not `useOutletSkin(slug)` (which throws on a
  404, so an unknown outlet would read as an error).
- **No exercise id in any URL.** Links are built from outlet and content slugs only.
- **Scenario time only.** The mount shows no time of its own; pages use `ScenarioDateline`.
- **Container obligations** (`article/README.md`): never a previous item under a new permalink,
  stable `pending`, idempotent `onMergePending`, `onLoadMore` returns the fetch promise, no
  fake `isBreaking`.

## Loading is neutral until a read settles (trade-off)

Every route shows the exercise-brand `NewsLoading` until its outlet AND its read settle, then
either the outlet-skinned page or the one not-found. An unknown article in a known outlet is
therefore indistinguishable from an unknown outlet while it resolves (no outlet skin first).
Cost: a found article no longer swaps in over `ArticleSkeleton`'s reserved head height, and the
page changes from the exercise brand to the outlet skin when it lands (one layout change the
skeleton was designed to avoid). `ArticlePage`'s skeleton is unused by this mount. Spec owner: say
if the skinned skeleton should return for known outlets (it would re-open the not-found tell).

## Live arrivals

`useHomeArrivals` holds back stories that arrive after the first read (baseline taken even when
that list is empty). At scroll top `OutletHome` merges them in place; away from it they wait
behind "N new stories". Known ids are exactly the shown rows. See the hook's header.

## Section pages (story 16)

`/news/:outletSlug/section/:category` lists one outlet category's published stories newest
first, under the outlet's masthead with that section marked `aria-current="page"` in its nav
(weight and underline, never colour alone). The section name is the page's one `h1`; the
masthead name is a `p`. `SectionContainer` follows `OutletHomeContainer` step for step (outlet
lookup, neutral loading, title only in found states, focus on settle, `useHomeArrivals`,
`OutletError` on a stories failure, keyed on exercise id + outlet + section in `routes.tsx`).

**Same rendering system as the home, with a filter.** `SectionPage` uses the home's `StoryList` /
`StoryRow`, `publishedNewestFirst`, and the home's CSS module classes (canvas, well, headings,
buttons). The home's bounded "Load more" and its live-arrival handling were extracted from
`OutletHome` unchanged into `home/useLoadMoreReveal.ts` and `home/useLiveMerge.ts`, which both pages
now call. A section page is one column at every width: no lead, no category blocks, no rail, no
clutter (the story asks for a list). Under the `h1` a "Latest" `h2` keeps the heading order
(rows are `h3`) and is where focus lands after "N new stories".

**Slug -> category** (`section/sectionModel.ts`, `resolveSectionCategory`):

- Links are `newsSectionPath(outlet, category)`: the outlet's own category name, trimmed,
  `encodeURIComponent`-ed as one segment (space `%20`, `/` `%2F`). The router decodes the param.
- The decoded param is matched against the outlet's **configured** categories, trimmed and
  NFC-normalized: an exact match first, else a case-insensitive one (the router matches paths
  case-insensitively and the server's `?category=` filter is case-insensitive). So
  `/section/public%20safety` is the "Public Safety" page.
- The page, the nav's current entry and the `?category=` filter all use the outlet's spelling.
- Before the outlet list settles, the list read uses the trimmed URL spelling (normally the same
  key, so it runs in parallel); if the case differs the key changes once. The arrivals baseline is
  only taken from the resolved key's list, so that second read is never "new stories".

**What is a real section, and why.** A section exists when its name is in `OutletDto.categories`
(the story's AC; the nav lists exactly that set). Not "categories seen in content": a page must
not appear or vanish as stories publish and retract, and a mistyped category on one inject must
not mint a page the outlet does not have. A story whose category is not configured still shows on
the home (Latest, rail); it has no section page.

**Not-found and empty.** An unknown, blank or unconfigured section is the bare `ChannelNotFound`,
the same DOM, title ("Page not found") and focus as an unknown outlet or a disabled channel, and
it never shows the outlet skin while it resolves (neutral loading first). A configured section
with no stories is a found page (title `{Section} | {Outlet}`) with an in-fiction empty state.

## Corrections, the Updated stamp and the retraction tombstone (story 08, #725)

`revisions/` supplies the article page's `correction` slot (`CorrectionSlot`) and `tombstone` slot
(`RetractedTombstone`), wired in `ArticleContainer`.

- **Two renderings, one rule.** A `correction` revision is a visible note: a `section role="note"`
  named "Corrections to this story" (the same in every skin), one list item per correction,
  chronological, label from `ext.news.correctionLabel`, text as TEXT, time through
  `ScenarioDateline`. A `silent_rewrite` has no `revisions[]` entry, so the only trace is the new
  body and the head block's "Updated" stamp. That stamp already lives in `HeadBlock` (via
  `ScenarioDateline`); story 08 adds no second one (so there is no `UpdatedStamp.tsx`).
- **Skin words** (`ext.news`, neutral defaults): `correctionLabel`, `tombstoneNotice`,
  `tombstoneLabel`.
- **Live.** `useContentItem` refetches on `ContentRevised`; the page updates in place. The slot
  announces "Correction added to this story" once per NEW correction number through the news
  page's polite region (`NewsPageContext.announce`); first load and silent rewrites say nothing.
  `useQuietRevisedTitle` keeps `NewsPageTitle` from speaking a headline changed by a revision.
- **Tombstone.** The page owns the `h1`; the slot adds the skin notice and the retraction
  scenario time. Server rule: a permalink answers a tombstone only for a RETRACTED item (retract
  is only legal from published) in the session's exercise under an enabled outlet; a draft,
  scheduled, soft-deleted, other-exercise or unknown item is the one 404.
- **The cache is the source of truth for "retracted"** (`useContentItem`, Gate 1 fix). On
  `ContentRetracted` the hook cancels reads already in flight for that key, then writes the
  tombstone to the cache, so a stale published body can never be written afterwards and a hook
  mounted later renders the tombstone on its first render.
- **Fail closed on re-open.** `useContentItem` never exposes a cached PUBLISHED item this mount
  has not confirmed: a retraction heard by no mounted page (reader on another article, the home,
  another channel) would otherwise show the old article until the revalidation lands. Until a read
  after the mount succeeds the page is `NewsLoading` (a failed read is the error state, never the
  cached article). A cached tombstone renders at once. Consequence: the correction slot only ever
  mounts with confirmed data, so its first-render baseline is safe (no "Correction added" on
  re-open). Corrections are ordered by revision number, not scenario time. Offline, re-opening a
  cached article waits on loading until the network returns (fail closed, intended).
- **Known gap (product decision, not fixed here):** `useContentList` has the same class: a cached
  home/section list shows a retracted story's headline and dek until the list refetch returns.

## Follow-up for the backend validator (skin overrides, story 08 keys)

The client caps the three new `ext.news` keys (`correctionLabel` 40, `tombstoneLabel` 40,
`tombstoneNotice` 120). The server's `SkinOverridesValidator` allows 200 characters and rejects
`! ; @ { } < >`, so an override such as "Withdrawn!" is refused by the server. Align the validator
(length and character set) with the client schema.

## Follow-ups for the orchestrator (shell is out of bounds for this story)

- `NewsChannel.tsx` deep-imports `useChannelSwitchFocus` from
  `@/features/participant-shell/channelRouter/useChannelSwitchFocus` because
  `channelRouter/index.ts` does not export it. Export `useChannelSwitchFocus` (file
  `features/participant-shell/channelRouter/useChannelSwitchFocus.ts`) from a shared module, then
  switch this import.

- (a) `features/channels/skin/SkinScope.tsx` nests an MUI `ThemeProvider` with a FUNCTION theme
  while the participant world has no outer MUI theme, which logs four "no outer theme is present"
  console errors on every news page load in a dev build. Foundation-owned; no visible effect.
- (b) `news` is disabled by default in the mock channel-nav config
  (`participant-shell/channelNavConfig.ts`), so a developer must enable it there to view `/news`
  locally.
- The article page's skip link is hidden with the clip pattern (not an offset) so it cannot draw
  over the shell's nav; it was found in a real-browser check through the shell.

## Questions for the spec owner

- Screen readers may speak the page title twice on a route change: once from focus landing on the
  `h1`, once from the polite title region in `NewsChannel`. Keep both, or drop the region?

## Not built here (slots left unset)

Breaking slot (07), correction and tombstone (08), share and discussion
footer (09), Scoop clutter (14), news telemetry callbacks (19; foundation `article_view` /
`content_dwell` ARE wired through `useContentViewTelemetry`), skins 12 and 13.
Wired: the article `hero` slot (`HeroSlot`).

## Known gaps

- Section pages (16): per-skin empty-state copy is the platform's neutral line (as on the home).
  The story's "axe clean in all four skins" is proven with the two real skins plus fake token files
  for the other two layout enums, until news 12 and 13 land (same caveat as the home's tests).
  No redirect from a non-canonical URL spelling (`/section/local`) to the outlet's own
  (`/section/Local`): both render the same page.
- Section pages (16): a known outlet with an UNKNOWN section still issues one list read with the
  URL's spelling as `?category=` (the read starts before the outlet list settles, so it runs in
  parallel for real sections); a blank segment drops the filter and reads the outlet's whole list
  (the home's own cache key). Exercise-scoped, nothing rendered from it; a foundation `enabled`
  option on `useContentList` would let the container skip it.
- Home vs section category matching: a section page matches a story's category trimmed and
  case-insensitively (the server's rule); the home's category blocks match exactly, so a story
  tagged `local ` shows on the Local section but not in the home's Local block (story 15 rule).
- Browser-checked on mock data (Newsline 7 only, the one mock news outlet) at desktop and 375px;
  other skins only in jsdom. Not verified: screen-reader output.
