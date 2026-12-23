/**
 * features/portal/modules/pressLatest/PressLatestModule.tsx
 * ---------------------------------------------------------------------------
 * The portal's Press Room latest module (exercise-portal story 11, #775;
 * PRT-003, PRT-006, COR-053, NFR-001; D2-005): up to five public releases,
 * newest first, each with the publishing organization (text), headline, dek and
 * scenario dateline, linking to the release page. Data and the hold-under-focus
 * rule: `usePressLatest`.
 *
 * LETTERHEAD RESTRAINT. Text rows only: no logo, letterhead art or media (those
 * belong on the release page), and no platform label of any kind (nothing says
 * a release is checked or authoritative). Hidden entirely when there is nothing
 * to show; `ModuleFrame` shows "See all" only while `press` is enabled.
 *
 * FOCUS. Only keyboard focus (`:focus-visible`) holds the list. Any focus is
 * handed on (`rehomeFocus`) when the focused row, or the whole module with "See
 * all" focused, is removed: a screen reader's virtual cursor is not reliably
 * `:focus-visible` (WCAG 2.4.3). Without it the page is never scrolled.
 *
 * World: participant. CSS module over the portal skin variables; no COBRA, no MUI.
 */

import { useLayoutEffect, useRef, type FocusEvent } from 'react'
import { ScenarioDateline, type UseContentListOptions } from '@/features/channels'
import { ModuleFrame, ModuleLink, type PortalModuleProps } from '../../layout'
import { usePressLatest } from './usePressLatest'
import styles from './PressLatestModule.module.css'

export const PRESS_LATEST_TITLE = 'Press Releases'
const RELEASE_NOUN = { one: 'release', other: 'releases' } as const

export interface PressLatestModuleProps extends PortalModuleProps {
  /** Test seam: an injected stream connection (stable references). */
  readonly stream?: UseContentListOptions['stream']
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), '
  + 'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** A keyboard user's focus (a Ctrl/Cmd-click focuses a link without it). */
function isFocusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return true // unknown selector: hold rather than move rows under a keyboard reader
  }
}

interface Focused {
  /** The focused row's release id; null elsewhere in the module ("See all", the heading). */
  readonly row: string | null
  readonly visible: boolean
}

/**
 * The focused element left: focus the next row, else the previous, else the module heading;
 * if the whole module hid, the next focusable element after it. `root` holds only this module.
 */
function rehomeFocus(
  root: HTMLElement,
  lost: string | null,
  before: readonly string[],
  options: FocusOptions,
) {
  const section = root.querySelector('section')
  if (section === null) {
    const next = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).find(element =>
      (root.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      && element.closest('[hidden]') === null)
    next?.focus(options)
    return
  }
  const at = lost === null ? -1 : before.indexOf(lost)
  for (const id of [...before.slice(at + 1), ...before.slice(0, Math.max(at, 0)).reverse()]) {
    const link = Array.from(section.querySelectorAll<HTMLElement>('[data-release-id]'))
      .find(row => row.dataset.releaseId === id)
      ?.querySelector('a')
    if (link) {
      link.focus(options)
      return
    }
  }
  const heading = section.querySelector('h2')
  heading?.setAttribute('tabindex', '-1')
  heading?.focus(options)
}

export function PressLatestModule({ moduleId, stream }: PressLatestModuleProps) {
  const { status, releases, arrivals, setHeld } = usePressLatest({ stream })
  // Stays in the DOM when the frame hides, to say where the module was.
  const rootRef = useRef<HTMLDivElement>(null)
  const focusedRef = useRef<Focused | null>(null)
  const shownRef = useRef<readonly string[]>([])

  // A removed row (or an unmounted list) sends no blur: release the hold and rehome focus.
  useLayoutEffect(() => {
    const before = shownRef.current
    const shown = releases.map(release => release.id)
    shownRef.current = shown
    if (shown.length === 0) setHeld('pointer', false)
    const focused = focusedRef.current
    const root = rootRef.current
    if (focused === null || root === null) return
    const gone = focused.row === null
      ? root.querySelector('section') === null
      : !shown.includes(focused.row)
    if (!gone) return
    focusedRef.current = null
    setHeld('focus', false)
    const active = document.activeElement
    if (active === null || active === document.body) {
      rehomeFocus(root, focused.row, before, { preventScroll: !focused.visible })
    }
  }, [releases, status, setHeld])

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const row = event.target.closest<HTMLElement>('[data-release-id]')?.dataset.releaseId ?? null
    const visible = isFocusVisible(event.target)
    focusedRef.current = { row, visible }
    setHeld('focus', row !== null && visible)
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    // The window lost focus: the element keeps it, and will have it on return.
    if (document.activeElement === event.target) return
    if (event.currentTarget.contains(event.relatedTarget)) return
    focusedRef.current = null
    setHeld('focus', false)
  }

  return (
    <div ref={rootRef} className={styles.root} onFocus={onFocus} onBlur={onBlur}>
      <ModuleFrame
        moduleId={moduleId}
        title={PRESS_LATEST_TITLE}
        status={status}
        announce={{ arrivals, noun: RELEASE_NOUN }}
      >
        <ul
          className={styles.list}
          role="list"
          onPointerEnter={() => setHeld('pointer', true)}
          onPointerLeave={() => setHeld('pointer', false)}
        >
          {releases.map(release => (
            <li
              key={release.id}
              className={styles.row}
              data-release-id={release.id}
              data-testid="press-latest-row"
            >
              <p className={styles.org}>{release.outlet.name}</p>
              <h3 className={styles.headline}>
                <ModuleLink
                  moduleId={moduleId}
                  to={release.permalink}
                  clickTarget={{ contentId: release.id }}
                  className={styles.link}
                >
                  {release.headline}
                </ModuleLink>
              </h3>
              {release.dek?.trim() && <p className={styles.dek}>{release.dek}</p>}
              <p className={styles.meta}>
                <ScenarioDateline
                  scenarioTime={release.publishedScenarioTime}
                  updatedScenarioTime={release.updatedScenarioTime}
                  format="relative"
                />
              </p>
            </li>
          ))}
        </ul>
      </ModuleFrame>
    </div>
  )
}
