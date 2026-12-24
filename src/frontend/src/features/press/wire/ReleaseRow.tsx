/**
 * features/press/wire/ReleaseRow.tsx
 * ---------------------------------------------------------------------------
 * One release in a press list (press-room story 09; PRS-010): the publishing org's letterhead
 * (`outlet.name` IS the publishing org, R-P1), the headline link, the derived dek when the
 * server sent one, and the SCENARIO-time dateline (no Updated stamp here: a silent rewrite
 * must show no marker). `ScheduledRow` is the author-only embargoed row (D4-003) and
 * `ReturnedRow` the author-only row of a release an approver sent back (story 10).
 *
 * World: participant. Skin variables, FontAwesome, no COBRA, no MUI.
 */

import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenToSquare, faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import {
  ScenarioDateline,
  type ChannelContentSummaryDto,
  type ContentMediaDto,
} from '@/features/channels'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../contract'
import { UpdateReleaseLink } from '../composer/revise/UpdateReleaseLink'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { ScheduledChip } from '../composer/sheet/ScheduledChip'
import { composePath } from '../pages/composePath'
import { Letterhead } from '../shared/Letterhead'
import styles from '../shared/press.module.css'

export interface ReleaseRowProps {
  readonly item: ChannelContentSummaryDto
  readonly logo: ContentMediaDto | null
}

export function ReleaseRow({ item, logo }: ReleaseRowProps) {
  const dek = item.dek?.trim() ?? ''
  return (
    <article className={styles.row} data-testid="release-row">
      <Letterhead name={item.outlet.name} logo={logo} compact />
      <h2 className={styles.rowHeadline}>
        <Link to={item.permalink}>{item.headline}</Link>
      </h2>
      {dek === '' ? null : <p className={styles.dek}>{dek}</p>}
      <p className={styles.meta}>
        <ScenarioDateline scenarioTime={item.publishedScenarioTime} />
      </p>
      <UpdateReleaseLink releaseId={item.id} outletId={item.outlet.id} headline={item.headline} />
    </article>
  )
}

/** A row only the author sees: embargoed or returned. */
export interface HeldRowProps {
  readonly release: ReleaseAuthorDto
  readonly org: ReleaseOrgDto
}

export function ScheduledRow({ release, org }: HeldRowProps) {
  // The row stays readable after EndEx; only the way into the sheet goes.
  const canWrite = useCanWrite()
  return (
    <article className={`${styles.row} ${styles.heldRow}`} data-testid="scheduled-row">
      <Letterhead name={org.name} logo={org.letterhead.logo} compact />
      <h2 className={styles.rowHeadline}>
        {release.permalink === null
          ? release.headline
          : <Link to={release.permalink}>{release.headline}</Link>}
      </h2>
      <p className={styles.meta}>
        {release.scheduledScenarioTime === null
          ? null
          : <ScheduledChip scheduledScenarioTime={release.scheduledScenarioTime} />}
      </p>
      {canWrite
        ? (
          <p className={styles.meta}>
            <Link className={styles.action} to={composePath(release.id)}>
              <FontAwesomeIcon icon={faPenToSquare} aria-hidden="true" />
              <span>Open the release sheet</span>
              <span className={styles.srOnly}>: {release.headline}</span>
            </Link>
          </p>
        )
        : null}
    </article>
  )
}

export function ReturnedRow({ release, org }: HeldRowProps) {
  // As for a scheduled row: after EndEx it stays readable, without the way into the sheet.
  const canWrite = useCanWrite()
  return (
    <article className={`${styles.row} ${styles.heldRow}`} data-testid="returned-row">
      <Letterhead name={org.name} logo={org.letterhead.logo} compact />
      <h2 className={styles.rowHeadline}>
        {canWrite
          ? <Link to={composePath(release.id)}>{release.headline}</Link>
          : release.headline}
      </h2>
      <p className={styles.meta}>
        <FontAwesomeIcon icon={faRotateLeft} aria-hidden="true" />{' '}
        Returned for revision
      </p>
    </article>
  )
}
