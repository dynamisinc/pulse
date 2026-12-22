/**
 * features/press/release/ReleaseTombstone.tsx
 * ---------------------------------------------------------------------------
 * A retracted release's permalink (press-room story 09; XC-010, Q1): the Wire Room tombstone.
 * The tombstone DTO carries no headline and no body, and nothing here reaches for one. "This
 * release has been withdrawn" plus the SCENARIO time. Focus moves to the heading when the
 * retraction happens under the reader. Icon, words and border, never colour alone.
 *
 * World: participant.
 */

import { useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faFileCircleXmark } from '@fortawesome/free-solid-svg-icons'
import { ScenarioDateline, type ChannelContentTombstoneDto } from '@/features/channels'
import styles from '../shared/press.module.css'

export function ReleaseTombstone({ item }: { readonly item: ChannelContentTombstoneDto }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    const active = document.activeElement
    const stranded = active === null || active === document.body
      || active.hasAttribute('data-press-channel')
    if (stranded) heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <article className={`${styles.paper} ${styles.tombstone}`} data-testid="release-tombstone">
      <p className={styles.kicker}>{item.outlet.name}</p>
      <h1 ref={heading} tabIndex={-1} className={styles.headline}>
        <FontAwesomeIcon icon={faFileCircleXmark} aria-hidden="true" />{' '}
        This release has been withdrawn
      </h1>
      <p className={styles.meta}>
        Withdrawn <ScenarioDateline scenarioTime={item.retractedScenarioTime} />
      </p>
      <p><Link className={styles.action} to="/press">The Wire Room</Link></p>
    </article>
  )
}
