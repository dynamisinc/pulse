/**
 * features/press/composer/revise/PreviousVersions.tsx
 * ---------------------------------------------------------------------------
 * "Previous versions" on the release page, for members of the publishing org only (press-room
 * story 11). The public sees the "Updated" marker and nothing else.
 *
 * One entry per revision in the author view, each opening the wording that revision REPLACED,
 * read-only. So `revisedBy` is who replaced it, never who wrote it: the entry reads "Before
 * the update of {time} by {name}". A null `revisedBy` (staff or a controller) is "the
 * newsroom". The body goes through `SanitizedBody` only (NFR-004); an attachment is named,
 * not linked (the version carries no URL).
 *
 * World: participant. Scenario time only (COR-053). No COBRA, no MUI.
 */

import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faClockRotateLeft, faFilePdf } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { SanitizedBody, type ContentRevisionDto } from '@/features/channels'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import type { ReleaseRevisionDto } from '../../contract'
import { fetchRelease, PressApiError, useReleaseOrgs } from '../../data'
import { pressRootKey } from '../../data/pressKeys'
import { formatBytes } from '../sheet/draftModel'
import { fetchRevisionVersion } from './versionApi'
import styles from './revise.module.css'

/** The label for a revision made by staff or a controller. */
export const UNNAMED_REVISER = 'the newsroom'
export const VERSIONS_UNAVAILABLE = 'Earlier versions are not available.'
export const VERSION_UNAVAILABLE = 'That earlier version is not available.'

export interface PreviousVersionsProps {
  readonly releaseId: string
  readonly outletId: string
  /** The public markers: when there are none, there is nothing earlier to show. */
  readonly revisions: readonly ContentRevisionDto[]
}

const isMissing = (error: unknown) => error instanceof PressApiError && error.status === 404

const retry = (count: number, error: unknown) => count < 2 && !isMissing(error)

export function PreviousVersions({ releaseId, outletId, revisions }: PreviousVersionsProps) {
  const membership = useReleaseOrgs()
  const [open, setOpen] = useState(false)
  const panelId = useId()
  if (
    revisions.length === 0 || membership.status !== 'ready'
    || !membership.orgs.some(o => o.outletId === outletId)
  ) {
    return null
  }
  return (
    <div>
      <button
        type="button"
        className={styles.secondary}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(value => !value)}
      >
        <FontAwesomeIcon icon={faClockRotateLeft} aria-hidden="true" />
        <span>Previous versions</span>
      </button>
      {open
        ? <VersionList id={panelId} releaseId={releaseId} latest={revisions.length} />
        : null}
    </div>
  )
}

function VersionList({ id, releaseId, latest }: {
  readonly id: string
  readonly releaseId: string
  /** How many markers the page shows: a new one re-reads the list. */
  readonly latest: number
}) {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: [...pressRootKey(exerciseId), 'versions', releaseId, latest],
    queryFn: ({ signal }) => fetchRelease(releaseId, signal),
    retry,
  })
  return (
    <div id={id}>
      {query.data !== undefined
        ? (
          <ol className={styles.versions} aria-label="Previous versions of this release">
            {query.data.revisions.map(revision => (
              <VersionEntry key={revision.number} releaseId={releaseId} revision={revision} />
            ))}
          </ol>
        )
        : query.isError
          ? (
            <Unread
              missing={isMissing(query.error)}
              gone={VERSIONS_UNAVAILABLE}
              failed="Earlier versions did not load."
              onRetry={() => void query.refetch()}
            />
          )
          : <p role="status" className={styles.hint}>Opening earlier versions</p>}
    </div>
  )
}

function Unread({ missing, gone, failed, onRetry }: {
  readonly missing: boolean
  readonly gone: string
  readonly failed: string
  readonly onRetry: () => void
}) {
  return (
    <>
      <p role="status" className={styles.hint}>{missing ? gone : failed}</p>
      {missing
        ? null
        : <button type="button" className={styles.secondary} onClick={onRetry}>Try again</button>}
    </>
  )
}

function VersionEntry({ releaseId, revision }: {
  readonly releaseId: string
  readonly revision: ReleaseRevisionDto
}) {
  const { timeZone } = useExerciseContext()
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const at = createScenarioTimeFormatter(revision.scenarioTime, timeZone, () => '')
  const what = revision.kind === 'correction' ? 'correction' : 'update'
  const who = revision.revisedBy?.displayName ?? UNNAMED_REVISER
  return (
    <li className={styles.version} data-testid="release-version">
      <button
        type="button"
        className={styles.entry}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(value => !value)}
      >
        <span>
          {`Before the ${what} of `}
          <time dateTime={revision.scenarioTime}>{`${at.shortDate()}, ${at.time()}`}</time>
          {` by ${who}`}
        </span>
      </button>
      {revision.note === null ? null : <p className={styles.hint}>{revision.note}</p>}
      {open
        ? <VersionWording id={panelId} releaseId={releaseId} number={revision.number} />
        : null}
    </li>
  )
}

function VersionWording({ id, releaseId, number }: {
  readonly id: string
  readonly releaseId: string
  readonly number: number
}) {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: [...pressRootKey(exerciseId), 'version', releaseId, number],
    queryFn: ({ signal }) => fetchRevisionVersion(releaseId, number, signal),
    // An earlier version never changes.
    staleTime: Infinity,
    retry,
  })
  const version = query.data
  if (version === undefined) {
    return (
      <div id={id}>
        {query.isError
          ? (
            <Unread
              missing={isMissing(query.error)}
              gone={VERSION_UNAVAILABLE}
              failed="That earlier version did not load."
              onRetry={() => void query.refetch()}
            />
          )
          : <p role="status" className={styles.hint}>Opening that version</p>}
      </div>
    )
  }
  const { contact, document: file } = version
  return (
    <div id={id} className={styles.wording} data-testid="version-wording">
      <h2 className={styles.title}>{version.headline}</h2>
      <SanitizedBody bodyHtml={version.bodyHtml} />
      {file === null
        ? null
        : (
          <p className={styles.hint}>
            <FontAwesomeIcon icon={faFilePdf} aria-hidden="true" />{' '}
            {`Attachment: ${file.fileName}, ${formatBytes(file.sizeBytes)}`}
          </p>
        )}
      {contact === null
        ? null
        : (
          <p className={styles.hint}>
            {['Media contact: ' + contact.name, contact.title, contact.phone, contact.email]
              .filter(part => part !== null)
              .join(', ')}
          </p>
        )}
    </div>
  )
}
