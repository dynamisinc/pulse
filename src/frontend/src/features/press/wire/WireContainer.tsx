/**
 * features/press/wire/WireContainer.tsx
 * ---------------------------------------------------------------------------
 * `/press` (and `/press/wire-room`): THE WIRE (press-room story 09; PRS-010, D4-008). Public to
 * every participant role. The Wire Room masthead, an organization filter (a native select, so a
 * phone gets its bottom sheet; kept in `?org=` so Back returns to the filtered wire), the live
 * list, and, for an org member only, their own returned releases (story 10) and embargoed ones
 * with the SCHEDULED chip (D4-003). The public list never holds them. An approver's
 * "Approvals (n)" badge sits in the header (D4-007). Whoever "New release" shows for also gets
 * "Your drafts" (press fault F3): their org's never-submitted drafts, back into the composer.
 *
 * A disabled channel / unknown outlet list is the participant not-found (F08/F12).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useId } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  ChannelNotFound,
  useOutlets,
  type UseContentListOptions,
} from '@/features/channels'
import { useChannelTitle } from '@/features/channels/routing'
import { ApprovalsBadge } from '../approval/ApprovalsBadge'
import { DESK_POLL_MS, useReturnedReleases } from '../approval/useApprovals'
import { newsroomsOf, wireRoomOf } from '../shared/outlets'
import { PressFrame } from '../shared/PressFrame'
import { PressState } from '../shared/PressStates'
import { useScheduledReleases } from '../shared/scheduledReleases'
import styles from '../shared/press.module.css'
import { DraftReleases } from './DraftReleases'
import { DRAFTS_FAILED_SAID, useDraftReleases } from './useDraftReleases'
import { NewReleaseLink } from './NewReleaseLink'
import { ReleaseList } from './ReleaseList'
import { ReturnedRow, ScheduledRow } from './ReleaseRow'

export interface WireContainerProps {
  readonly stream?: UseContentListOptions['stream']
}

export function WireContainer({ stream }: WireContainerProps) {
  const lookup = useOutlets('press')
  if (lookup.status === 'not-found') return <ChannelNotFound />
  if (lookup.status === 'error') return <PressState onRetry={() => void lookup.refetch()} />
  if (lookup.outlets === undefined) return <PressState />
  return <Wire outlets={lookup.outlets} stream={stream} />
}

function Wire({ outlets, stream }: {
  readonly outlets: NonNullable<ReturnType<typeof useOutlets>['outlets']>
  readonly stream?: UseContentListOptions['stream']
}) {
  useChannelTitle('The Wire Room')
  const [params, setParams] = useSearchParams()
  const selectId = useId()
  const newsrooms = newsroomsOf(outlets)
  const org = newsrooms.find(o => o.slug === params.get('org'))
  const scheduled = useScheduledReleases(stream)
  // Story 10: the author's own releases an approver sent back.
  const returned = useReturnedReleases(DESK_POLL_MS)
  const returnedIds = new Set(returned.map(r => r.id))
  // F3: the author's drafts. A failure is said in the list's region (one polite region).
  const drafts = useDraftReleases()

  return (
    <PressFrame outlet={wireRoomOf(outlets)}>
      <main>
        <header className={styles.masthead}>
          <h1 className={styles.mastheadTitle}>The Wire Room</h1>
          <p className={styles.mastheadLine}>Official releases from area organizations</p>
          <ApprovalsBadge />
        </header>
        <div className={styles.toolbar}>
          <label className={styles.filter} htmlFor={selectId}>
            <span>Organization</span>
            <select
              id={selectId}
              className={styles.select}
              value={org?.slug ?? ''}
              onChange={event => {
                const next = event.target.value
                setParams(next === '' ? {} : { org: next }, { replace: true })
              }}
            >
              <option value="">All organizations</option>
              {newsrooms.map(o => <option key={o.id} value={o.slug}>{o.name}</option>)}
            </select>
          </label>
          <NewReleaseLink />
        </div>
        <DraftReleases drafts={drafts} outletId={org?.id} excludeIds={returnedIds} />
        <ReleaseList
          key={org?.slug ?? ''}
          outletSlug={org?.slug}
          outlets={outlets}
          stream={stream}
          emptyTitle="No releases yet"
          emptyText="Releases appear here as organizations issue them."
          say={drafts.status === 'error' ? DRAFTS_FAILED_SAID : ''}
          lead={publicPermalinks => {
            const rows = scheduled.releases.flatMap(release => {
              const releaseOrg = scheduled.orgs.find(o => o.personaId === release.orgPersonaId)
              if (releaseOrg === undefined) return []
              if (org !== undefined && releaseOrg.outletId !== org.id) return []
              if (release.permalink !== null && publicPermalinks.has(release.permalink)) return []
              return [{ release, releaseOrg }]
            })
            const sentBack = returned.flatMap(release => {
              const releaseOrg = scheduled.orgs.find(o => o.personaId === release.orgPersonaId)
              if (releaseOrg === undefined) return []
              if (org !== undefined && releaseOrg.outletId !== org.id) return []
              return [{ release, releaseOrg }]
            })
            return (
              <>
                {sentBack.length === 0
                  ? null
                  : (
                    <ul className={styles.list} aria-label="Your returned releases">
                      {sentBack.map(({ release, releaseOrg }) => (
                        <li key={release.id}>
                          <ReturnedRow release={release} org={releaseOrg} />
                        </li>
                      ))}
                    </ul>
                  )}
                {rows.length === 0
                  ? null
                  : (
                    <ul className={styles.list} aria-label="Your scheduled releases">
                      {rows.map(({ release, releaseOrg }) => (
                        <li key={release.id}>
                          <ScheduledRow release={release} org={releaseOrg} />
                        </li>
                      ))}
                    </ul>
                  )}
              </>
            )
          }}
        />
      </main>
    </PressFrame>
  )
}
