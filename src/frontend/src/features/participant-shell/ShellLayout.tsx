/**
 * features/participant-shell/ShellLayout.tsx
 * ---------------------------------------------------------------------------
 * The content-region container (feature: participant-shell, story 04;
 * COR-060, COR-053/062, XC-001/002; see
 * docs/features/participant-shell/04-channel-mount-contract.md and
 * docs/design/D7-application-shells/SHELL-CONTRACT.md §1/§3).
 *
 * `ShellLayout` is the ONE place a participant channel mounts. It:
 *
 *  1. Is the SINGLE scenario-time source (AC2, COR-053/062): reads
 *     `scenarioNow` from `@/core/clock`'s `useScenarioTime()` — NEVER
 *     `new Date()` / `Date.now()` (the participant wall-clock lint ban
 *     covers this directory, WAVE0-REVIEW precedent 11/21).
 *  2. Reads the exercise scope via `useExerciseContext()` (AC4, XC-001) —
 *     fail-closed: this component can only ever render inside a resolved
 *     exercise scope (a missing `<ExerciseContextProvider>` ancestor throws,
 *     matching the Wave-0 precedent). The resolved scope is intentionally
 *     NOT used for anything else here: `exerciseId` is read only (inside
 *     `useShellState`) to key that query, never rendered, and no
 *     exercise/admin concept (picker, status badge, "exercise" language)
 *     ever appears in the content region (XC-002).
 *  3. Resolves `variant` via `useShellState()` (the Wave-1 shell-state mock).
 *  4. Renders `children` (the channel) inside a content-region boundary that:
 *     - imposes ZERO inherited styling (AC1, COR-060) — see "The reset
 *       boundary" below.
 *     - carries NO chrome inset of its own: the shell ROOT insets the whole
 *       in-flow stack (alert bar + nav + content) below/above the two fixed
 *       compliance banners by the chrome CSS vars (`SHELL_CHROME_TOP_VAR` /
 *       `SHELL_CHROME_BOTTOM_VAR`, default `0px` so a chrome-off shell, a legal
 *       state D7-008, leaves NO gap), so the nav and alert bar clear the
 *       banners too — not just the content region.
 *     - sits at `SHELL_Z.content` and is its own CSS stacking context, so a
 *       channel's internal `z-index` values are scoped inside it and cannot
 *       escape above the nav / alert-bar / overlay / chrome layers (AC3).
 *  5. Provides `{variant, scenarioNow}` to the mounted channel via
 *     `ShellContextProvider` (`mountContract.ts`).
 *
 * ## The kiosk variant (channels-foundation 22, PP-2; PRT-040 kiosk-lite)
 * `variant === 'kiosk'` (resolved from shell state, or requested by a mounted
 * channel through `useRequestShellKiosk()`, because the kiosk-lite display mounts
 * inside the channel router, below this shell) is the ONLY switch; nothing here
 * knows which channel asked. Under it the shell:
 *   - does NOT mount `<ComplianceChrome>`, `<ChannelNav>` or the sign-out row:
 *     they are absent from the DOM and the a11y tree, not hidden by CSS. With no
 *     chrome mounted the `--pulse-chrome-*` vars are unset and the `0px`
 *     fallbacks leave no gap;
 *   - KEEPS `<AlertBar>` (PRT-010): same component, same severity styling, same
 *     live region; only the emergency band's "+N more" is listed out, since
 *     nobody can press it on a display;
 *   - KEEPS `<OverlayLayer>` (pause / EndEx / break-fiction still cover a kiosk);
 *   - draws the permanent EXERCISE chip (`KioskExerciseChip`, NFR-008/COR-031,
 *     Q-33): with the banners stripped, `isWatermarkRequired(config, 'kiosk')` is
 *     always true, and this chip is the shell's own on-screen signal, so chrome
 *     and watermark are never both off;
 *   - lets the content region grow to fill the viewport below the alert bar.
 * Every other variant renders exactly as before.
 *
 * ## Shell composition (Wave-2 integration)
 * `ShellLayout` is the assembly point for every shell-owned layer. It renders,
 * as siblings AROUND the content region (never inside its reset boundary):
 *   - `<ComplianceChrome>` (story 01) — the two fixed banners; publishes the
 *     `--pulse-chrome-*` inset vars the content region consumes.
 *   - `<AlertBar>` (story 02) — the EAS-analog host, fixed below the top chrome.
 *   - `<ChannelNav>` (story 03) — the desktop strip / mobile tab bar.
 *   - `<ParticipantSignOutControl>` (feature: login, story 04) — the
 *     participant world's minimal sign-out affordance. Kept as its OWN sibling
 *     rather than folded into `ChannelNav` (see that component's own header for
 *     why: it would either grow `ChannelNav.tsx`'s tightly-pinned button-count
 *     assertions or tie sign-out's availability to the channel config).
 *     It is the shell's FALLBACK: a channel that renders its own account
 *     control (social's nav-rail account card) claims it with
 *     `useClaimShellAccountControl()` and the row is not rendered while the
 *     claim stands, so the participant never sees two Sign outs and the channel
 *     does not start 34px lower than it needs to (demo-polish F1). Every channel
 *     that makes no claim keeps the row.
 *   - `<OverlayLayer>` (story 05) — pause/EndEx (below chrome) + break-fiction
 *     (above everything).
 * Each layer is SELF-CONTAINED (reads its own exercise-scoped mock seam), so
 * composition is drop-in with zero prop-threading. The z-order contract
 * (SHELL-CONTRACT §3) is carried by each layer's `SHELL_Z` z-index, not by DOM
 * order. NOTE (Phase-1): the shell root insets the whole in-flow stack
 * below/above the fixed chrome (see `shellRootStyle`), so the nav and alert bar
 * clear the banners. Pinning the mobile tab bar to the viewport bottom edge
 * (vs. its current in-flow position after the content) is still refined when
 * the first real channel (E2 social) mounts content to lay out against — the
 * Wave-2 deliverable is the assembly + z-order + the COBRA-free subtree, and
 * every layer's own ACs are met at the component level.
 *
 * ## The reset boundary
 * The boundary uses `all: initial` — deliberately NOT `all: revert`.
 * `revert` rolls a property back to the user-agent-stylesheet value, but for
 * inherited properties like `color` / `font-family` there is no
 * element-specific UA rule, so "the UA value" IS "inherit from parent" —
 * meaning `revert` would NOT stop a leaked `color`/`font-family` from an
 * ancestor (e.g. a `CssBaseline` mounted above this subtree). `initial`
 * forces the CSS-spec initial value regardless of inheritance or origin,
 * which is what actually guarantees no inherited enterprise styling reaches
 * the channel.
 *
 * Because `initial` also resets `display` to its spec value (`inline`, not
 * the `<div>` UA default of `block`) and `position` to `static`, this
 * component re-asserts the handful of STRUCTURAL properties it intentionally
 * owns (`display`, `position`, `isolation`, `zIndex`, `boxSizing`) immediately
 * after the reset. Those are shell layout/contract concerns (stacking,
 * z-order), not "styling" in the COR-060 sense (typography/color/decoration) —
 * which is left at the reset, spec-initial state for the channel to define
 * entirely on its own. (The compliance-chrome inset lives on the shell root,
 * not here — see `shellRootStyle`.)
 *
 * World: participant. No COBRA, no MUI theme, no default MUI look (D0 §2).
 */

import { useCallback, useState, type CSSProperties, type ReactNode } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { useScenarioTime } from '@/core/clock'
import {
  SHELL_ALERT_HEIGHT_VAR,
  SHELL_CHROME_BOTTOM_VAR,
  SHELL_CHROME_TOP_VAR,
  SHELL_Z,
  ShellAccountControlClaimProvider,
  ShellContextProvider,
  ShellKioskRequestProvider,
  type ShellMountProps,
  type ShellVariant,
} from './mountContract'
import { useShellState } from './shellState'
import { ComplianceChrome } from './components/ComplianceChrome'
import { AlertBar } from './components/AlertBar/AlertBar'
import { ConnectionNotice } from './components/ConnectionNotice'
import { ChannelNav } from './components/ChannelNav'
import { ParticipantSignOutControl } from './components/ParticipantSignOutControl'
import { OverlayLayer, useExerciseEnded } from './components/OverlayLayer'
import { ExerciseEndedProvider } from './writeGate'

export interface ShellLayoutProps {
  /** The channel mounted into the shell (social now; portal/news/press/weather later). */
  children: ReactNode
}

/**
 * The content-region reset + stacking-context boundary. See the module header
 * ("The reset boundary") for why `all: initial` (not `revert`) is the reset
 * mechanism, and why the properties below are re-asserted immediately after it.
 * The compliance-chrome inset lives on the shell ROOT (see `shellRootStyle`),
 * not here — so the nav / alert bar clear the fixed banners too, and this
 * boundary carries no chrome padding of its own.
 */
const contentRegionStyle: CSSProperties = {
  all: 'initial',
  display: 'block',
  position: 'relative',
  isolation: 'isolate',
  zIndex: SHELL_Z.content,
  boxSizing: 'border-box',
}

/**
 * The shell root. `position: relative` + `minHeight: 100vh` gives the shell a
 * full-viewport container for its content flow. It deliberately sets NO
 * `transform`/`filter`/`will-change`: any of those would make it a containing
 * block for `position: fixed`, which would break the chrome / alert-bar /
 * overlay layers' viewport anchoring.
 *
 * It owns the compliance-chrome inset for the whole in-flow stack: top/bottom
 * padding = the `--pulse-chrome-*` vars `ComplianceChrome` publishes (default
 * `0px` when chrome is off, so no reserved-gap artifact), so the alert bar,
 * nav, and content region all clear the two fixed banners — not just the
 * content region. `border-box` keeps that padding inside the `100vh`
 * min-height, so it reserves banner clearance without adding scroll overflow.
 *
 * The top padding ALSO adds the fixed alert bar's published height
 * (`SHELL_ALERT_HEIGHT_VAR`, `0px` / unset with no active alert). The bar is
 * `position: fixed` and so reserves no space itself; without this the in-flow
 * channel nav (and, below it, the content region) started at the chrome inset
 * and slid UNDER an active alert -- on a phone, the wrapped ticker covered the
 * "Social" tab. The bar sits at the chrome inset, so chrome + alert height is
 * exactly where in-flow content may begin.
 */
const shellRootStyle: CSSProperties = {
  position: 'relative',
  minHeight: '100vh',
  boxSizing: 'border-box',
  paddingTop: `calc(var(${SHELL_CHROME_TOP_VAR}, 0px) + var(${SHELL_ALERT_HEIGHT_VAR}, 0px))`,
  paddingBottom: `var(${SHELL_CHROME_BOTTOM_VAR}, 0px)`,
}

/**
 * Kiosk only: the root becomes a column so the content region (its only in-flow
 * child once nav and sign-out are gone) grows to fill the viewport below the
 * alert bar. The fixed layers are out of flow and unaffected.
 */
const kioskShellRootStyle: CSSProperties = {
  ...shellRootStyle,
  display: 'flex',
  flexDirection: 'column',
}

/** Channel nav and Sign out side by side, one strip high. */
const topBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'stretch',
  background: '#fafafa',
  // One line under the whole strip; the nav's own line stops where Sign out starts.
  boxShadow: 'inset 0 -1px 0 #e3e3e3',
}

const topBarNavStyle: CSSProperties = { flex: '1 1 auto', minWidth: 0 }

const kioskContentRegionStyle: CSSProperties = {
  ...contentRegionStyle,
  flex: '1 0 auto',
}

/**
 * The kiosk's permanent EXERCISE chip (NFR-008, COR-031, Q-33). Bottom-right,
 * fixed, at the chrome layer (it stands in for the banners), so channel content
 * cannot cover it; break-fiction (above chrome) still can, by design.
 * `pointer-events: none` so it never takes a tap. Fixed white on near-black
 * (`#ffffff` on `#111418`, about 18:1), the same pair as the media
 * `WatermarkSlot`; skins cannot reach it (inline style, outside any brand scope).
 * The size scales with the viewport for the back of the room, with a 14px floor,
 * and the offsets clear a device's safe area. The content region reserves no space
 * for it: a full-screen frame lays out around the bottom-right corner.
 */
const kioskChipStyle: CSSProperties = {
  position: 'fixed',
  right: 'max(12px, 1.25vw, env(safe-area-inset-right, 0px))',
  bottom: 'max(12px, 1.25vw, env(safe-area-inset-bottom, 0px))',
  zIndex: SHELL_Z.chrome,
  pointerEvents: 'none',
  padding: '0.35em 0.75em',
  borderRadius: '4px',
  color: '#ffffff',
  background: '#111418',
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  fontSize: 'max(14px, 1.1vw)',
  fontWeight: 700,
  letterSpacing: '0.12em',
  lineHeight: 1.2,
}

/** The chip's text. Fixed copy (the media `WatermarkSlot` uses the same word). */
const KIOSK_CHIP_TEXT = 'EXERCISE'

/**
 * Supplementary context to assistive tech, like `ComplianceChrome`'s banners
 * (`role="note"`), not a live region: it never changes.
 */
function KioskExerciseChip() {
  return (
    <div
      role="note"
      aria-label="Exercise watermark"
      data-testid="pulse-shell-kiosk-exercise-chip"
      style={kioskChipStyle}
    >
      {KIOSK_CHIP_TEXT}
    </div>
  )
}

export function ShellLayout({ children }: ShellLayoutProps) {
  // Fail-closed exercise scoping (COR-001/XC-001) — see module header point 2.
  // The resolved scope is deliberately unused beyond this call: exerciseId is
  // read (inside useShellState) only to key that query, never rendered here.
  useExerciseContext()

  const { variant: resolvedVariant, pending: variantPending } = useShellState()
  const { now: scenarioNow } = useScenarioTime()
  // Exercise ended (read-only review): published to the write affordances; never remounts.
  const ended = useExerciseEnded()

  // Kiosk requests from the mounted channel (`useRequestShellKiosk`, PP-2). A count,
  // like the account-control claims below, so overlapping requests (a route swap)
  // cannot release each other's.
  const [kioskRequests, setKioskRequests] = useState(0)
  const requestKiosk = useCallback(() => {
    setKioskRequests(count => count + 1)
    return () => setKioskRequests(count => Math.max(0, count - 1))
  }, [])
  const variant: ShellVariant = kioskRequests > 0 ? 'kiosk' : resolvedVariant
  const isKiosk = variant === 'kiosk'

  // How many mounted channels currently render their own account control (see the
  // module header). A count, not a boolean, so overlapping claims (a channel swap)
  // cannot release each other's.
  const [accountClaims, setAccountClaims] = useState(0)
  const claimAccountControl = useCallback(() => {
    setAccountClaims(count => count + 1)
    return () => setAccountClaims(count => Math.max(0, count - 1))
  }, [])

  const mountProps: ShellMountProps = { variant, scenarioNow, variantPending }

  return (
    <ExerciseEndedProvider ended={ended}>
      <div
        data-testid="pulse-shell-root"
        data-shell-variant={variant}
        style={isKiosk ? kioskShellRootStyle : shellRootStyle}
      >
        {/* Fixed compliance banners (z=chrome). Publishes the --pulse-chrome-*
            inset vars the content region below consumes. Not mounted in kiosk:
            the EXERCISE chip replaces them (Q-33). */}
        {isKiosk ? <KioskExerciseChip /> : <ComplianceChrome />}

        {/* EAS-analog alert host — fixed just below the top chrome (z=alertBar).
            Persists across every channel; renders a zero-height empty live
            region when there are no active alerts. */}
        <AlertBar expandStack={isKiosk} />

        {/* Tells a participant that new posts have stopped arriving. Not in kiosk: nobody at the
            display could act on it. */}
        {!isKiosk && <ConnectionNotice />}

        {/* Shell-owned channel nav: desktop strip + mobile tab bar. A SIBLING of
            the content region (never inside its reset boundary) — it is shell
            chrome, not channel content (COR-060). Not mounted in kiosk.
            Sign out shares its row: a row of its own took a sixth of a phone screen. */}

        {/* Participant sign-out (feature: login, story 04). Its own sibling —
            see the module header for why this is not folded into ChannelNav.
            Absent while a mounted channel has claimed the account control
            (it renders its own Sign out), and in kiosk (a display has no
            operator at it, and no focusable control). */}
        {!isKiosk && (
          <div style={topBarStyle} data-testid="pulse-shell-top-bar">
            <div style={topBarNavStyle}>
              <ChannelNav />
            </div>
            {accountClaims === 0 && <ParticipantSignOutControl />}
          </div>
        )}

        {/* The ONE place a channel mounts: zero-styling reset boundary, chrome
            inset, own stacking context at SHELL_Z.content (AC1/AC3). */}
        <div
          data-testid="pulse-shell-content-region"
          style={isKiosk ? kioskContentRegionStyle : contentRegionStyle}
        >
          <ShellContextProvider value={mountProps}>
            <ShellAccountControlClaimProvider value={claimAccountControl}>
              <ShellKioskRequestProvider value={requestKiosk}>
                {children}
              </ShellKioskRequestProvider>
            </ShellAccountControlClaimProvider>
          </ShellContextProvider>
        </div>

        {/* Overlay layer: pause/EndEx (z=overlay, below chrome) + break-fiction
            (z=breakFiction, above everything incl. chrome). Renders null when
            overlayState is 'none'. Kept last so its paint order matches its
            z-order for equal-context layers. */}
        <OverlayLayer />
      </div>
    </ExerciseEndedProvider>
  )
}
