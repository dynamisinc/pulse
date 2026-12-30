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
 * it publishes, and a read can fail. An approved release still reading as a draft after a few
 * polls is shown as "waiting for it to publish" and read more slowly for about five minutes;
 * only then is it called not released.
 *
 * World: participant. CSS Module over skin variables, no COBRA, no MUI.
 */

import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseAuthorDto } from '../contract'
import { fetchRelease, pressReleaseKey, settleDraft } from '../data'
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

/** Polls of an approved release still reading as a draft before the sheet shows the draft. */
export const APPROVED_GRACE_READS = 3
/** Then it is read this often, this many more times (about five minutes), before giving up. */
export const SLOW_POLL_MS = 30_000
export const SLOW_READS = 10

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
  const [line, setLine] = useState<Line>({ id: null, kind: null, follow: null })
  // The decision line that has been followed to its end.
  const [settled, setSettled] = useState<string | null>(null)
  const following = line.follow !== null && line.follow.id !== settled
  const trail = useReleaseAudit(releaseId, state === 'pending_approval' || following)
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
  if (latest !== undefined && latest.id !== line.id) {
    const decided = latest.kind !== 'approval_requested'
      && (state === 'pending_approval' || line.kind === 'approval_requested')
    setLine({ id: latest.id, kind: latest.kind, follow: decided ? latest : null })
  }
  const follow = line.follow
  const reads = useRef({ id: '', count: 0 })

  /** Puts the copy on the sheet. False: the sheet differs from it, so it asks instead. */
  const hand = (current: ReleaseAuthorDto): boolean => {
    const now = contextRef.current
    // Never put a copy over a sheet that differs from it: ask, as for any conflict.
    if (describeChanges(now.fields, current, now.org).length > 0) {
      now.reportConflict(current)
      return false
    }
    queryClient.setQueryData(pressReleaseKey(exerciseId, current.id), current)
    void queryClient.invalidateQueries({ queryKey: returnedReleasesKey(exerciseId) })
    settleDraft(queryClient, exerciseId, current)
    now.adoptRelease(current)
    return true
  }

  /** Takes one read of the release. False: not caught up yet, read again. */
  const apply = (entry: ReleaseAuditEntryDto, current: ReleaseAuthorDto): boolean => {
    const now = contextRef.current
    const held = now.release
    if (held === null || held.id !== current.id) return false
    if (reads.current.id !== entry.id) reads.current = { id: entry.id, count: 0 }
    reads.current.count += 1
    // The server records an approval before it publishes, so a draft may not be the end.
    if (entry.kind === 'approved'
      && (current.state === 'draft' || current.state === 'pending_approval')) {
      if (current.state === 'draft' && held.state === 'pending_approval'
        && reads.current.count >= APPROVED_GRACE_READS) {
        if (!hand(current)) return true
        now.announce('Approved. Waiting for it to publish.')
      }
      return reads.current.count >= APPROVED_GRACE_READS + SLOW_READS
    }
    if (current.state === 'pending_approval') return false
    if (held.state === current.state && held.version === current.version) return true
    if (!hand(current)) return true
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
      const done = apply(follow, await fetchRelease(releaseId))
      if (done) setSettled(follow.id)
      return done
    },
    enabled: releaseId !== null && follow !== null,
    refetchInterval: query => {
      if (query.state.data === true) return false
      const slow = reads.current.id === follow?.id && reads.current.count >= APPROVED_GRACE_READS
      return slow ? SLOW_POLL_MS : AUTHOR_POLL_MS
    },
    refetchOnWindowFocus: false,
    staleTime: query => (query.state.data === true ? Infinity : 0),
    gcTime: 0,
    retry: false,
  })

  if (release === null) return null
  // An approval that stands on an unreleased draft: not published yet, or refused.
  const publishing = following && line.follow?.kind === 'approved'
  const standing = release.state === 'draft' && latest?.kind === 'approved' ? latest : null
  return (
    <>
      {standing === null
        ? null
        : (
          <p className={styles.notice} data-testid="standing-approval">
            {`Approved${standing.by === null ? '' : ` by ${standing.by.displayName}`}, `
              + describeTime(standing.scenarioTime, timeZone)
              + (publishing
                ? '. Waiting for it to publish\u2026'
                : ', but not released. The approval covers the release, its timing and its '
                  + 'social post exactly as approved: if any of them has changed, releasing it '
                  + 'asks for approval again.')}
          </p>
        )}
      <WireRecord entries={entries} />
    </>
  )
}
