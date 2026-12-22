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
 * FOCUS. Only keyboard focus (`:focus-visible`) holds the list. A focused row
 * that is removed hands focus on (`rehomeFocus`), so it never drops to the body.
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

/**
 * The focused row left the list: focus the next row, else the previous, else the module
 * heading; if the whole module hid, the next focusable element after it.
 */
function rehomeFocus(anchor: HTMLElement, lost: string, before: readonly string[]) {
  const section = anchor.previousElementSibling
  if (section === null) {
    const next = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).find(element =>
      (anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      && element.closest('[hidden]') === null)
    next?.focus()
    return
  }
  const at = before.indexOf(lost)
  for (const id of [...before.slice(at + 1), ...before.slice(0, at).reverse()]) {
    const link = Array.from(section.querySelectorAll<HTMLElement>('[data-release-id]'))
      .find(row => row.dataset.releaseId === id)
      ?.querySelector('a')
    if (link) {
      link.focus()
      return
    }
  }
  const heading = section.querySelector('h2')
  heading?.setAttribute('tabindex', '-1')
  heading?.focus()
}

export function PressLatestModule({ moduleId, stream }: PressLatestModuleProps) {
  const { status, releases, arrivals, setHeld } = usePressLatest({ stream })
  // Stays in the DOM when the frame hides, to say where the module was.
  const anchorRef = useRef<HTMLSpanElement>(null)
  const focusedRef = useRef<string | null>(null)
  const shownRef = useRef<readonly string[]>([])

  // A removed row (or an unmounted list) sends no blur: release the hold and rehome focus.
  useLayoutEffect(() => {
    const before = shownRef.current
    const shown = releases.map(release => release.id)
    shownRef.current = shown
    if (shown.length === 0) setHeld('pointer', false)
    const lost = focusedRef.current
    if (lost === null || shown.includes(lost)) return
    focusedRef.current = null
    setHeld('focus', false)
    const active = document.activeElement
    if (anchorRef.current && (active === null || active === document.body)) {
      rehomeFocus(anchorRef.current, lost, before)
    }
  }, [releases, setHeld])

  const onFocus = (event: FocusEvent<HTMLUListElement>) => {
    const row = event.target.closest<HTMLElement>('[data-release-id]')
    focusedRef.current = row?.dataset.releaseId ?? null
    setHeld('focus', isFocusVisible(event.target))
  }

  const onBlur = (event: FocusEvent<HTMLUListElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return
    focusedRef.current = null
    setHeld('focus', false)
  }

  return (
    <>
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
          onFocus={onFocus}
          onBlur={onBlur}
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
      <span ref={anchorRef} hidden />
    </>
  )
}
