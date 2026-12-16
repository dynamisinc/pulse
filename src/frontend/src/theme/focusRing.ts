/**
 * theme/focusRing.ts
 * ---------------------------------------------------------------------------
 * The ONE staff-world keyboard focus ring (#932, JD-03; Section 508 (c), WCAG 2.4.7 and
 * 1.4.11). STAFF world only: participant surfaces never mount the COBRA theme or the
 * staff shell, so nothing here reaches them.
 *
 * No single colour reaches 3:1 against every staff surface. Cobalt is about 10:1 on the
 * white staff pages but 1.6:1 on the dark console cards. The console blue is 5.4:1 on those
 * cards but 2.97:1 on the light-grey work area. On the navy header only white passes. So
 * the ring reads ONE custom property, `--staff-focus-ring`, and each kind of surface sets it:
 *
 *   - light COBRA surfaces: nothing to set; the fallback is cobalt;
 *   - the dark console chrome (`features/controller/consoleChrome.ts`): spread
 *     `darkChromeFocusScope` into the surface's `sx`;
 *   - the navy header and navy title bars: spread `navyFocusScope`.
 *
 * A custom property inherits, so setting it on a surface covers everything inside it. A
 * portal (a MUI Menu, Popover or Dialog) renders under `<body>`, outside the surface, so
 * it falls back to cobalt: correct for the light paper those portals use, and a portal
 * with a dark or navy ground sets the scope on its own paper.
 *
 * Plain HTML controls (not MUI) get the ring from the staff shell's scoped rule
 * (`StaffShellFrame`), which reaches only elements under `[data-staff-focus-scope]`. A staff
 * portal that holds plain controls spreads `staffFocusScopeProps` onto its root or paper.
 *
 * `theme/focusRing.test.tsx` computes every colour on every surface it serves.
 */

/** The custom property every staff focus ring reads. */
export const STAFF_FOCUS_RING_VAR = '--staff-focus-ring'

/** The attribute that marks a staff subtree (the shell frame, a staff portal) for the rule. */
export const STAFF_FOCUS_SCOPE_ATTR = 'data-staff-focus-scope'

/** Spread onto a staff portal's root or paper so its plain controls get the ring. */
export const staffFocusScopeProps = { [STAFF_FOCUS_SCOPE_ATTR]: '' } as const

/**
 * The plain controls the staff shell's rule rings: buttons, links, `[role="button"]`s,
 * `<summary>`s and native checkboxes and radios under a staff scope, but never inside a
 * participant skin (`[data-skin-scope]`) or the "Preview as participant" frame
 * (`[data-participant-preview]`). Everything but `:focus-visible` sits in `:where()`, so the
 * selector weighs one pseudo-class (0,1,0) and a component's own focus rule always wins.
 */
export const STAFF_FOCUS_SELECTOR =
  `:where([${STAFF_FOCUS_SCOPE_ATTR}] :is(` +
  'button, a[href], [role="button"], summary, input[type="checkbox"], input[type="radio"])' +
  ':not(:where([data-skin-scope], [data-skin-scope] *,' +
  ' [data-participant-preview], [data-participant-preview] *))):focus-visible'

/** The ring's colour for each kind of staff surface. */
export const staffFocusRingColors = {
  /** Light COBRA surfaces (white panels, the #f8f8f8 work area, grid tints): cobalt. */
  light: '#0020c2',
  /** The dark console chrome: the console's own accent (`consoleChrome.blue`). */
  darkChrome: '#4d97d1',
  /** The navy header (`staffShellTokens.header.background`) and navy title bars. */
  navy: '#ffffff',
} as const

/** The ring's width and its gap from the control, in px. */
export const STAFF_FOCUS_RING_WIDTH_PX = 2
export const STAFF_FOCUS_RING_OFFSET_PX = 2

/** The `outline` value: the scoped colour, cobalt when no surface has set one. */
export const staffFocusOutline =
  `${STAFF_FOCUS_RING_WIDTH_PX}px solid var(${STAFF_FOCUS_RING_VAR}, ${staffFocusRingColors.light})`

/** The ring as style properties, for a `:focus-visible` / `.Mui-focusVisible` rule. */
export const staffFocusRingSx = {
  outline: staffFocusOutline,
  outlineOffset: `${STAFF_FOCUS_RING_OFFSET_PX}px`,
} as const

/**
 * The ring drawn INSIDE the control's box, for controls that fill a clipped container edge
 * to edge (menu items, list rows, tabs) where an outer ring would be cut off.
 */
export const staffFocusRingInsetSx = {
  outline: staffFocusOutline,
  outlineOffset: `-${STAFF_FOCUS_RING_WIDTH_PX}px`,
} as const

/** Spread into the `sx` of a dark console-chrome surface. */
export const darkChromeFocusScope = {
  [STAFF_FOCUS_RING_VAR]: staffFocusRingColors.darkChrome,
} as const

/** Spread into the `sx` of a navy surface (the staff header, navy title bars). */
export const navyFocusScope = {
  [STAFF_FOCUS_RING_VAR]: staffFocusRingColors.navy,
} as const
