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
 * World: participant. CSS module over the portal skin variables; no COBRA, no MUI.
 */

import { useEffect, useRef, type FocusEvent } from 'react'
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

export function PressLatestModule({ moduleId, stream }: PressLatestModuleProps) {
  const { status, releases, arrivals, setHeld } = usePressLatest({ stream })
  const listRef = useRef<HTMLUListElement>(null)

  // A focused row that was retracted (or a list that unmounted) sends no blur: release it.
  useEffect(() => {
    const node = listRef.current
    if (node === null) setHeld('pointer', false)
    if (node === null || !node.contains(document.activeElement)) setHeld('focus', false)
  }, [releases, setHeld])

  const onBlur = (event: FocusEvent<HTMLUListElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setHeld('focus', false)
  }

  return (
    <ModuleFrame
      moduleId={moduleId}
      title={PRESS_LATEST_TITLE}
      status={status}
      announce={{ arrivals, noun: RELEASE_NOUN }}
    >
      <ul
        ref={listRef}
        className={styles.list}
        role="list"
        onPointerEnter={() => setHeld('pointer', true)}
        onPointerLeave={() => setHeld('pointer', false)}
        onFocus={() => setHeld('focus', true)}
        onBlur={onBlur}
      >
        {releases.map(release => (
          <li key={release.id} className={styles.row} data-testid="press-latest-row">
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
  )
}
