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
breaking/                 BreakingSlot (article), BreakingBanner (shared), LeadBreakingBanner (home)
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

## Breaking (story 07, #724)

`breaking/BreakingSlot` is the article's `breaking` slot; `breaking/BreakingBanner` is the one
banner both it and the home's lead draw (`LeadBreakingBanner`, passed to `OutletHome` as
`renderBreaking`). `breakingTextOf` (`breakingModel.ts`) is the only reader of
`payload.breaking = { text } | null`; anything else (absent, null, `true`, blank) leaves the slot
EMPTY: no element, spacing, landmark or hidden region. Label = `skin.breaking.vocabulary`,
treatment = `skin.breaking.style` (`bar | rule | slug | rotated-flag`, CSS keyed on
`data-breaking-style`), text = the controller's string as a React text node. No platform string,
no animation (the flag's tilt is static), nothing assertive.

**Live change.** `ContentRevised` already refetches the article (`useContentItem`), so the slot
re-renders: appears, changes or clears with no reload. A visually hidden polite `role="status"`
region (inside the slot, only while a banner exists) reads "{label} {text}" once when breaking
appears or changes while the page is open; nothing on first load, nothing on clear. The text is
set 150 ms after the region is inserted (a region inserted already holding text is often not
spoken); a quick A -> B speaks only B. It is NOT `LiveRegionAnnouncer` itself (that component only
says "N new stories"); it follows its contract (polite, atomic, text only, coalesced).

**Breaking on the home.** List rows (`ChannelContentSummaryDto`) and the `ContentPublished` /
`ContentRevised` frames carry `payload`: always an object, the same participant-safe projection the
full read has (`{}` when a kind has none; an article's is `{ breaking: { text } | null, dateline,
slugCode }`). `HomeItem` is now just the summary type. The lead's banner is drawn by
`renderLeadBreaking` -> `LeadBreakingBanner` from `lead.payload`, through the same `BreakingBanner`
the article uses; the section page has no banner by design.

- Live: `applyRevised` (`channels/data/streamMerge.ts`) patches the matching row's `payload` with
  headline / dek / Updated stamp, so a revise that sets, changes or clears breaking updates a
  mounted home with no refetch. A frame without `payload` leaves the row's payload alone.
- Arrivals: a published breaking story follows the home's normal arrival rules (waits behind "N new
  stories" for a scrolled reader) and brings its banner with it when it becomes the lead.
- Announcements: the home banner is SILENT on purpose. The article's `BreakingSlot` owns the
  polite announcement; the home's only live region is the "N new stories" count, so nothing is
  announced twice. A banner that appears on an open home is therefore not spoken (a follow-up if
  wanted; it would need one polite region owned by the home, not a second one per banner).
- Deploy gap (frontend ahead of the API): rows and frames without `payload` are accepted. List
  rows and `ContentPublished` frames are normalised to `payload: {}` once, where they enter
  (`fetchContentPage` and the stream hook, via `normalizeContentList` / `normalizeSummary` in
  `channels/contract/guards.ts`), so nothing downstream sees an optional one. A `ContentRevised`
  frame without `payload` is not turned into `{}` (that would wipe a banner); the merge keeps the
  row's payload. Net effect: no breaking banner on a list-driven home until the API ships, no
  blank home. A present but non-object `payload` (null, string, array) is malformed and fails
  closed like any other bad field.

## Featured (story 07 wiring)

`OutletHome.featured` is NOT passed. Decision: rely on its fallback (first `featured` row in
`items`, else newest). Why:

- `featured=true` is an ORDERING (server: rank order, then every other row), not a filter;
  `channelsMock.ts` treats it as a filter, so mock behaviour already differs from the server's.
  The foundation's stream merge answers every publish on a `featured` list with a revalidating
  refetch, so a second list hook means a second stream subscription and a refetch per publish.
- `selectHomeContent` only honours a featured id that is also in the SHOWN `items`, so a separate
  read can add nothing the home does not already hold; its only effect would be re-ranking the
  lead the moment that read refetches (a rank change, a refetch) with no reader action: the lead
  jumping under someone who has scrolled. `useHomeArrivals` holds new stories back precisely so
  that cannot happen; a parallel ordering read would sidestep it.
- With the fallback the lead can change only through `items`, which only changes through
  `useHomeArrivals` (at scroll top, or on "N new stories"). Tested: a featured story arriving
  while scrolled leaves the lead alone, and no `featured` request is issued.
- Cost (accepted gap): the lead is the NEWEST featured story, not the top-RANKED one (rank is
  staff-only, PRT-004 order is not on the participant wire). A controller who ranks an older
  featured story above a newer one will not see that on the home. Fix when needed: either the
  server sorts the plain outlet list featured-first, or a featured read is added WITH a
  scroll-aware commit like `useHomeArrivals`' (do not just pass it through).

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
- **Fail closed after a stream gap.** On a hub reconnect both hooks re-read. The page stays as it
  is while that read runs, but if it fails, or has no answer in 15 s, the cached rows or published
  article are withheld (`OutletError` / the article error state, `NewsLoading` during the reader's
  retry, which cancels a hung request) until a read succeeds: a story retracted during the gap may
  still be cached. A slow, hidden-tab or offline reader therefore sees the error and retry at 15 s.
  The home and section arrivals baseline is taken again from the recovered list.
- **Fail closed on return to a list.** `useContentList` follows the same rule (the recorded gap is
  closed): a cached home or section list is not exposed until a list read that started after the
  mount (or key change, or recreated query) has succeeded; the page is `NewsLoading` until then,
  and a failed read is `OutletError`, never the cached rows. Confirmation is a read, not a cache
  write: stream merges (publish, revise, retract) also write the list cache, so they cannot
  "confirm" stale rows (`features/channels/data/readConfirmation.ts`, shared with the item hook).
  Once confirmed the list stays on screen through refetches, merges, load-more and bursts.
  **Cost:** every return to a home or section page shows `NewsLoading` first (one read; it
  refetches every page the reader had loaded, so it grows with "Load more" depth) and offline it
  stays loading/error. Arrivals: the page remounts, so `useHomeArrivals` takes its baseline from
  the first confirmed rows, exactly like a first visit: no "N new stories" for rows the reader had
  already seen. Scroll: nothing in the app restores scroll on news pages (no
  `<ScrollRestoration>`, no `history.scrollRestoration` setting). What is known: the rows are no
  longer in the first paint on return, so any native scroll restore that did work will now land
  at the top. Not verified in a browser; no restoration built here.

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
- Breaking slot placement (story 07 / 04): the banner sits between the masthead `header` and
  `<main>`, outside every landmark and before `main`, so "Skip to content" and landmark navigation
  jump past it. The placement is the article page's (story 04, slot 2). Should slot 2 move inside
  `<main>`?

## Not built here (slots left unset)

Correction and tombstone (08), share and discussion
footer (09), Scoop clutter (14), news telemetry callbacks (19; foundation `article_view` /
`content_dwell` ARE wired through `useContentViewTelemetry`), skins 12 and 13.
Wired: the article `hero` slot (`HeroSlot`) and `breaking` slot (`BreakingSlot`, story 07).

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
