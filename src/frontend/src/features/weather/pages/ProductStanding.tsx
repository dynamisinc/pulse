/**
 * features/weather/pages/ProductStanding.tsx
 * ---------------------------------------------------------------------------
 * The permalink page's state banner (weather-source story 09, #760; WX-001, COR-053, NFR-001).
 * Presentation of one `ProductStanding` (`productPageModel.ts` decides it, by the same rules as
 * the site home):
 *
 *   [IN EFFECT]  [EFFECTIVE IN 2 HR 5 MIN]  [EXPIRED]  [CANCELLED]  [NOT AMONG THE CURRENT ALERTS]
 *   [REPLACED BY A NEWER PRODUCT]  [CANCELLATION NOTICE]  [STATUS NOT CONFIRMED]
 *
 * Every state is an icon AND words (the icon is decorative), with a dashed rule for the ended
 * ones, so none depends on a hue. `not-current` (a confirmed read does not list the product: not
 * in force now) is calm and points at the zone's current alerts. `unconfirmed` says plainly that
 * the page could not place the product, and points at the zone's current alerts when it knows
 * the zone: it never claims the product is in effect. A visually hidden, always-mounted
 * `role="status"` region announces a CHANGE of state once (a cancel arriving while the page is
 * open); the countdown is never announced and the first state is the visible banner's to read.
 *
 * World: participant. CSS Module over skin variables; no COBRA, no MUI.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  faBan,
  faCircleCheck,
  faCircleInfo,
  faCircleQuestion,
  faClock,
  faHourglassEnd,
  faRepeat,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { formatCountdown } from '../components/product'
import type { ProductStanding as Standing, StandingKind } from './productPageModel'
import styles from './productPage.module.css'

interface Presentation {
  readonly label: string
  readonly icon: IconDefinition
  readonly ended: boolean
}

const PRESENTATION: Readonly<Record<StandingKind, Presentation>> = {
  active: { label: 'IN EFFECT', icon: faCircleCheck, ended: false },
  pending: { label: 'NOT YET IN EFFECT', icon: faClock, ended: false },
  expired: { label: 'EXPIRED', icon: faHourglassEnd, ended: true },
  cancelled: { label: 'CANCELLED', icon: faBan, ended: true },
  replaced: { label: 'REPLACED BY A NEWER PRODUCT', icon: faRepeat, ended: true },
  notice: { label: 'CANCELLATION NOTICE', icon: faBan, ended: true },
  'not-current': { label: 'NOT AMONG THE CURRENT ALERTS', icon: faCircleInfo, ended: true },
  unconfirmed: { label: 'STATUS NOT CONFIRMED', icon: faCircleQuestion, ended: false },
}

export interface ProductStandingProps {
  readonly standing: Standing
  /** `/weather/zones/:slug` of the zone to check, offered with `not-current` / `unconfirmed`. */
  readonly zoneHref?: string
}

export function ProductStanding({ standing, zoneHref }: ProductStandingProps) {
  const { kind } = standing
  const presentation = PRESENTATION[kind]
  const label = kind === 'pending' && standing.countdownMs !== null
    ? `EFFECTIVE IN ${formatCountdown(standing.countdownMs)}`
    : presentation.label

  // Announce CHANGES only: the region starts empty, and a flip puts the new state's words in it
  // once (adjusting state while rendering, as the product components do).
  const [announcedFor, setAnnouncedFor] = useState(kind)
  const [announcement, setAnnouncement] = useState('')
  if (kind !== announcedFor) {
    setAnnouncedFor(kind)
    setAnnouncement(presentation.label)
  }

  return (
    <>
      <span role="status" className={styles.srOnly} data-testid="weather-product-standing-region">
        {announcement}
      </span>
      <div
        className={[styles.standing, presentation.ended ? styles.standingEnded : ''].filter(Boolean).join(' ')}
        data-testid="weather-product-standing"
        data-standing={kind}
      >
        <FontAwesomeIcon icon={presentation.icon} className={styles.standingIcon} aria-hidden="true" />
        <span>{label}</span>
        {kind === 'not-current' && (
          <span>
            {' '}
            This is not one of the current alerts for this area.
            {zoneHref !== undefined && (
              <>
                {' '}
                <Link to={zoneHref} className={styles.link}>
                  See the current alerts for this area
                </Link>
              </>
            )}
          </span>
        )}
        {kind === 'unconfirmed' && (
          <span>
            {' '}
            We could not confirm whether this is still in effect.
            {zoneHref !== undefined && (
              <>
                {' '}
                <Link to={zoneHref} className={styles.link}>
                  See the current alerts for this area
                </Link>
              </>
            )}
          </span>
        )}
      </div>
    </>
  )
}
