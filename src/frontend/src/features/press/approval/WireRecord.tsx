/**
 * features/press/approval/WireRecord.tsx
 * ---------------------------------------------------------------------------
 * THE WIRE RECORD (press-room story 10; D4-002, D4-007): the append-only trail of a release's
 * approvals and embargo cancellations, by display name and scenario time only. Approvers see it
 * in the review; the author's org sees the same lines under the sheet (`AuthorWireRecord`).
 *
 * `AuthorWireRecord` also FOLLOWS the decision: while a release waits, the record is polled;
 * when an approver decides, the release is re-read and handed to the composer, so the sheet
 * shows the return banner (or the released state) without a reload. The release is read again
 * on every poll until it has caught up with the decision: the server records a decision before
 * it publishes, and a read can fail.
 *
 * World: participant. CSS Module over skin variables, no COBRA, no MUI.
 */

import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseAuthorDto } from '../contract'
import { fetchRelease, pressReleaseKey } from '../data'
import { pressRootKey } from '../data/pressKeys'
import type { ComposerSlotContext } from '../composer/sheet/ReleaseComposer'
import { describeChanges } from '../composer/sheet/draftModel'
import type { ReleaseAuditEntryDto } from './approvalContract'
import { auditText, describeTime } from './approvalText'
import {
  AUTHOR_POLL_MS,
  releaseAuditKey,
  returnedReleasesKey,
  useReleaseAudit,
} from './useApprovals'
import styles from './approval.module.css'

export function WireRecord({ entries }: { readonly entries: readonly ReleaseAuditEntryDto[] }) {
  const { timeZone } = useExerciseContext()
  if (entries.length === 0) return null
  return (
    <section className={styles.record} aria-label="Wire record" data-testid="wire-record">
      <h2 className={styles.kicker}>Wire record</h2>
      <ol className={styles.recordList}>
        {entries.map(entry => (
          <li key={entry.id}>
            <span>{auditText(entry, timeZone)}</span>
            {entry.note === null ? null : <span className={styles.recordNote}>{entry.note}</span>}
          </li>
        ))}
      </ol>
    </section>
  )
}

/**
 * Reads of an approved release still showing as a draft before it is taken as one the publish
 * refused (rather than one not yet published).
 */
export const APPROVED_GRACE_READS = 3

interface Line {
  readonly id: string | null
  readonly kind: ReleaseAuditEntryDto['kind'] | null
  /** The decision the sheet has yet to catch up with. */
  readonly follow: ReleaseAuditEntryDto | null
}

export function AuthorWireRecord({ context }: { readonly context: ComposerSlotContext }) {
  const { release } = context
  const { exerciseId, timeZone } = useExerciseContext()
  const queryClient = useQueryClient()
  const releaseId = release?.id ?? null
  const state = release?.state ?? null
  const version = release?.version ?? null
  const trail = useReleaseAudit(releaseId, state === 'pending_approval')
  const entries = trail.data ?? []
  const latest = entries[entries.length - 1]

  // A submit, a cancel or a save moved the release: its record may have moved too.
  useEffect(() => {
    if (releaseId === null) return
    void queryClient.invalidateQueries({ queryKey: releaseAuditKey(exerciseId, releaseId) })
  }, [queryClient, exerciseId, releaseId, state, version])

  const contextRef = useRef(context)
  useEffect(() => {
    contextRef.current = context
  })

  // A new decision line, on a sheet that was waiting for one, is followed.
  const [line, setLine] = useState<Line>({ id: null, kind: null, follow: null })
  if (latest !== undefined && latest.id !== line.id) {
    const decided = latest.kind !== 'approval_requested'
      && (state === 'pending_approval' || line.kind === 'approval_requested')
    setLine({ id: latest.id, kind: latest.kind, follow: decided ? latest : null })
  }
  const follow = line.follow
  const reads = useRef({ id: '', count: 0 })

  /** Hands the read copy to the sheet. False: not caught up yet, read again. */
  const apply = (entry: ReleaseAuditEntryDto, current: ReleaseAuthorDto): boolean => {
    const now = contextRef.current
    const held = now.release
    if (held === null || held.id !== current.id) return false
    if (reads.current.id !== entry.id) reads.current = { id: entry.id, count: 0 }
    reads.current.count += 1
    const caughtUp = current.state !== 'pending_approval'
      && (entry.kind !== 'approved' || current.state !== 'draft'
        || reads.current.count >= APPROVED_GRACE_READS)
    if (!caughtUp) return false
    if (held.state === current.state && held.version === current.version) return true
    // Never put a copy over a sheet that differs from it: ask, as for any conflict.
    if (describeChanges(now.fields, current, now.org).length > 0) {
      now.reportConflict(current)
      return true
    }
    queryClient.setQueryData(pressReleaseKey(exerciseId, current.id), current)
    void queryClient.invalidateQueries({ queryKey: returnedReleasesKey(exerciseId) })
    now.adoptRelease(current)
    const by = entry.by === null ? '' : ` by ${entry.by.displayName}`
    if (entry.kind === 'returned') {
      now.announce(`Returned for revision${by}.`)
    } else if (current.state === 'published') {
      now.announce(entry.kind === 'approved'
        ? 'Approved. Released to the wire.'
        : 'Released to the wire.')
    } else if (current.state === 'scheduled' && entry.kind === 'approved') {
      now.announce('Approved. The embargo is set.')
    }
    return true
  }

  useQuery({
    queryKey: [...pressRootKey(exerciseId), 'follow', releaseId, follow?.id ?? null],
    queryFn: async () => {
      if (releaseId === null || follow === null) return false
      return apply(follow, await fetchRelease(releaseId))
    },
    enabled: releaseId !== null && follow !== null,
    refetchInterval: query => (query.state.data === true ? false : AUTHOR_POLL_MS),
    staleTime: query => (query.state.data === true ? Infinity : 0),
    gcTime: 0,
    retry: false,
  })

  if (release === null) return null
  // An approval that stands on an unreleased draft (the release was refused after approval).
  const standing = release.state === 'draft' && latest?.kind === 'approved' ? latest : null
  return (
    <>
      {standing === null
        ? null
        : (
          <p className={styles.notice} data-testid="standing-approval">
            {`Approved${standing.by === null ? '' : ` by ${standing.by.displayName}`}, `
              + `${describeTime(standing.scenarioTime, timeZone)}, but not released. The approval `
              + 'covers the release, its timing and its social post exactly as approved: if any '
              + 'of them has changed, releasing it asks for approval again.'}
          </p>
        )}
      <WireRecord entries={entries} />
    </>
  )
}
