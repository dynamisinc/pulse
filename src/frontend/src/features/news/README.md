# features/news: the news channel mount

News-network story 02 (#719). Participant world. This folder is the channel's single
registration and the thin containers that feed the already-merged presentational pages.

```
index.ts                  registerChannel({ id: 'news', pathPrefix: '/news', ... }) (side effect)
NewsChannel.tsx           root element: focus scope, polite title announcer, route boundary
routeTable.ts             the four route patterns + pure matchNewsRoute() (segment count)
routes.tsx                NewsRouteView: route match -> container
containers/               OutletIndexContainer, OutletHomeContainer, ArticleContainer,
                          NewsStates (loading / error), useOutletLookup, useHomeArrivals,
                          NewsRouteBoundary, newsPageContext (title + focus helpers)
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
| `/news/:outletSlug/section/:category` | registered, renders `ChannelNotFound` until story 16 |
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

## Not built here (slots left unset)

Section pages (16), breaking slot (07), correction and tombstone (08), share and discussion
footer (09), Scoop clutter (14), news telemetry callbacks (19; foundation `article_view` /
`content_dwell` ARE wired through `useContentViewTelemetry`), skins 12 and 13.
Wired: the article `hero` slot (`HeroSlot`).

## Known gaps

- The masthead's section nav and each home category block link to the section route, which is a
  not-found until story 16.
- Not verified in a browser (jsdom only): layout, real focus rings, screen-reader output.
