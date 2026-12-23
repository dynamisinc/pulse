/**
 * features/press/composer/revise/PreviousVersions.tsx
 * ---------------------------------------------------------------------------
 * "Previous versions" on the release page, for members of the publishing org only (press-room
 * story 11). The public sees the "Updated" marker and nothing else.
 *
 * WHAT THE SERVER SERVES (story 05): the author view carries `revisions[]` (number, kind,
 * scenario time, note) and `lastEditedBy` (a display name for the LATEST change only). There
 * is no route for earlier wording or for who made each earlier change, so neither is shown
 * here and nothing is guessed. See the story 11 doc (contract gap).
 *
 * World: participant. Scenario time only (COR-053). No COBRA, no MUI.
 */

import { useId, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClockRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ContentRevisionDto } from '@/features/channels/contract'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { useRelease, useReleaseOrgs } from '../../data'
import styles from './revise.module.css'

export interface PreviousVersionsProps {
  readonly releaseId: string
  readonly outletId: string
  readonly publishedScenarioTime: string
  readonly revisions: readonly ContentRevisionDto[]
}

export function PreviousVersions(props: PreviousVersionsProps) {
  const membership = useReleaseOrgs()
  const [open, setOpen] = useState(false)
  const listId = useId()
  if (
    props.revisions.length === 0 || membership.status !== 'ready'
    || !membership.orgs.some(o => o.outletId === props.outletId)
  ) {
    return null
  }
  return (
    <div>
      <button
        type="button"
        className={styles.secondary}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(value => !value)}
      >
        <FontAwesomeIcon icon={faClockRotateLeft} aria-hidden="true" />
        <span>Previous versions</span>
      </button>
      {open ? <Versions id={listId} {...props} /> : null}
    </div>
  )
}

function Versions({ id, releaseId, publishedScenarioTime, revisions }: PreviousVersionsProps & {
  readonly id: string
}) {
  const { timeZone } = useExerciseContext()
  const release = useRelease(releaseId)
  const when = (iso: string) => {
    const at = createScenarioTimeFormatter(iso, timeZone, () => '')
    return `${at.shortDate()}, ${at.time()}`
  }
  const entries = [
    { key: 0, label: 'First published', time: publishedScenarioTime, note: null },
    ...revisions.map(r => ({
      key: r.number,
      label: r.kind === 'correction' ? 'Corrected' : 'Updated',
      time: r.scenarioTime,
      note: r.note,
    })),
  ]
  // The name belongs to the latest change, so only once that change is the one listed.
  const latest = revisions[revisions.length - 1]?.number
  const editor = release.data !== undefined
    && release.data.revisions[release.data.revisions.length - 1]?.number === latest
    ? release.data.lastEditedBy?.displayName ?? null
    : null
  return (
    <div id={id}>
      <ol className={styles.versions} aria-label="Versions of this release">
        {entries.map((entry, at) => (
          <li key={entry.key} className={styles.version} data-testid="release-version">
            <strong>{entry.label}</strong> <time dateTime={entry.time}>{when(entry.time)}</time>
            {at === entries.length - 1 ? <span>{' (on this page now)'}</span> : null}
            {at === entries.length - 1 && editor !== null
              ? <div>{`Last edited by ${editor}`}</div>
              : null}
            {entry.note === null ? null : <div>{entry.note}</div>}
          </li>
        ))}
      </ol>
      <p className={styles.hint}>Earlier wording cannot be opened from this page.</p>
    </div>
  )
}
