# features/news/article

The article page (news-network story 04, #721): grid, head block, slot assembly, states.
Participant world. Skin CSS variables only; no COBRA, no MUI components.

## Slot contract and hand-off to the story-02 container

- Every injectable slot (`breaking`, `share`, `hero`, `correction`, `rail`, `footer`) takes
  `{ item, skin }` and nothing else; `tombstone` takes `{ item: ChannelContentTombstoneDto, skin }`.
- Slots render no `h1`, no `main` or other page landmark, and no portals. Each is wrapped in a
  `SlotBoundary`; a slot that throws renders nothing.
- Because slots only get `{ item, skin }`, the container must CLOSE OVER the telemetry callbacks
  story 19 needs (hero `onPlayProgress`, share `onShare`) when it builds the slot components.
  Keep those component identities stable (memoise them) so slots do not remount.
- Story 09's footer component must NOT render its own `footer`: the page wraps it in the
  page's `<footer>` (contentinfo).
- `useViewTelemetry` is foundation 15's `useContentViewTelemetry`, supplied by the container.
  It is mounted in a child keyed on the item id and pinned per instance.
- An `item` in hand always wins over `isLoading` / `isError` (a failed background refetch never
  replaces an article).

## Container obligations (story 02 mount, test it there)

- The container must NEVER pass a previous item while a different permalink is loading: no
  `placeholderData` / `keepPreviousData` across slugs. Because an `item` in hand beats
  `isLoading` / `isError`, article A would otherwise show under URL B and the view would be
  attributed to A. Key the page on the slug, or clear the item when the slug changes.
  The mount story must include a test for this (navigate A -> B: no A content, no A view).
- A retracted read renders the page's own `h1` ("This story is no longer available"); the
  injected tombstone (08) renders beneath it and must not render an `h1`. If it throws, the
  `h1` stays and `main` is non-empty.
- Every injected slot, and the telemetry hook, sits in a `SlotBoundary` keyed on the item id: a
  throw renders nothing (logged in development only) and resets when the item changes.
- The boundary contains a throw during render or in an effect body. It does NOT contain a throw
  in an effect CLEANUP that runs while the item is being swapped (A -> B), because the keyed
  boundary is itself unmounting; that error goes to the nearest boundary above the page. So the
  telemetry hook and every slot must not throw from a cleanup: wrap a dwell flush, a player
  teardown and the like in their own try/catch. The mount story should test an A -> B swap with
  a cleanup that throws.
- The tombstone's "no `h1`" rule is a documented contract, not enforced: story 08 should assert
  one `h1` on a retracted page with the real tombstone.

## Static scan

`article.static.test.ts` bans wall-clock spellings in `features/news/**`. It is a tripwire, not a
proof: it does not catch aliasing such as `const D = Date`.

## Grid deviation (M4)

The rail sits beside the body from 1116px, not the AC's literal 1024px: 680 + 340 + 48 gap +
2 x 24 padding = 1116. From 1024 to 1115 the rail stays folded below the body so the 680px body is
never squeezed. To be raised with the spec owner.

## MANUAL real-browser checks (NOT test-proven)

jsdom does no layout or painting. These are verified by hand until a Playwright test lands with the
channel mount (story 02):

- no horizontal scroll at 320px;
- the measured 680px body and 340px rail widths;
- the skeleton's head block causing no layout shift when the article swaps in;
- colour contrast (axe runs with `color-contrast` off).

The tests pin the CSS text (grid-template-areas per breakpoint, no `order`, no fixed min-width),
which guards against regressions but does not prove the rendered layout.

## Known moderate a11y notes (settle when a story owns rail content)

- The rail `aside` sits inside `main` (inside the `article`).
- The breaking slot sits between `header` and `main`, outside a landmark.
