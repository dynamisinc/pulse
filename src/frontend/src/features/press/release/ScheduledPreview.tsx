/**
 * features/press/release/ScheduledPreview.tsx
 * ---------------------------------------------------------------------------
 * What a permalink shows when the public read is a 404 (press-room story 09; PRS-003, D4-003,
 * FU-6). An ORG MEMBER viewing their own embargoed release sees it with the amber SCHEDULED
 * chip and the "Embargoed: hold until" line, read from the author list. EVERYONE ELSE, and
 * every other case, gets the ordinary `ChannelNotFound` (rendered here, on the final answer).
 * No telemetry: nobody has been shown a published release.
 *
 * EMBARGO LIFT. When the release being previewed leaves the scheduled list, the page stays in
 * its loading state and re-reads the public permalink, so it never flashes not-found on the way
 * to the published page. Only if that read also finds nothing (the embargo was cancelled) is it
 * the not-found.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ChannelNotFound,
  type OutletDto,
  type UseContentListOptions,
} from '@/features/channels'
import { useChannelTitle } from '@/features/channels/routing'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { useExerciseContext } from '@/core/exerciseContext'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import type { ReleaseAuthorDto, ReleaseOrgDto } from '../contract'
import { ScheduledChip } from '../composer/sheet/ScheduledChip'
import { composePath } from '../pages/composePath'
import { PressFrame } from '../shared/PressFrame'
import { PressError, PressLoading } from '../shared/PressStates'
import { useScheduledReleases } from '../shared/scheduledReleases'
import { wireRoomOf } from '../shared/outlets'
import styles from '../shared/press.module.css'
import { ReleasePaper } from './ReleasePaper'

export interface ScheduledPreviewProps {
  readonly permalink: string
  readonly outlets: readonly OutletDto[]
  readonly stream?: UseContentListOptions['stream']
  /** Re-reads the public permalink (`useContentItem().refetch`). */
  readonly refetchPublic: () => Promise<unknown>
}

function foundByRead(result: unknown): boolean {
  return (result as { data?: { status?: unknown } } | null)?.data?.status === 'found'
}

export function ScheduledPreview(props: ScheduledPreviewProps) {
  const { permalink, outlets, stream, refetchPublic } = props
  const scheduled = useScheduledReleases(stream)
  const release = scheduled.releases.find(r => r.permalink === permalink)
  const [previewed, setPreviewed] = useState(false)
  const [gone, setGone] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  if (release !== undefined && (!previewed || gone || failed)) {
    setPreviewed(true)
    setGone(false)
    setFailed(false)
  }
  const left = previewed && release === undefined && scheduled.status === 'ready'
  useEffect(() => {
    if (!left) return
    let live = true
    // A found read switches the page; an error is retried; nothing public is the not-found.
    void refetchPublic().then(result => {
      if (!live) return
      if ((result as { isError?: boolean } | null)?.isError === true) setFailed(true)
      else if (!foundByRead(result)) setGone(true)
    })
    return () => {
      live = false
    }
    // `refetch` is stable for one permalink.
  }, [left, attempt, refetchPublic])

  if (scheduled.status === 'none') return <ChannelNotFound />
  if (scheduled.status === 'loading') return <PressLoading />
  if (scheduled.status === 'error') {
    // Membership itself unknown: the ordinary not-found. A member's failed list: retry.
    return scheduled.orgs.length === 0
      ? <ChannelNotFound />
      : <PressError onRetry={() => void scheduled.refetch()} />
  }
  if (left && failed) {
    return (
      <PressError
        onRetry={() => {
          setFailed(false)
          setAttempt(value => value + 1)
        }}
      />
    )
  }
  if (left && !gone) return <PressLoading />
  // A member's list may be a cached copy that does not hold it yet: wait for the FIRST read only.
  // A later background re-read must not remount the not-found (screen readers would repeat it).
  if (release === undefined && !previewed && !scheduled.isFetchedAfterMount) {
    return <PressLoading />
  }
  const org = scheduled.orgs.find(o => o.personaId === release?.orgPersonaId)
  if (release === undefined || org === undefined) return <ChannelNotFound />
  return <Preview release={release} org={org} outlets={outlets} />
}

function Preview({ release, org, outlets }: {
  readonly release: ReleaseAuthorDto
  readonly org: ReleaseOrgDto
  readonly outlets: readonly OutletDto[]
}) {
  useChannelTitle(release.headline)
  const { timeZone } = useExerciseContext()
  const canWrite = useCanWrite()
  const at = release.scheduledScenarioTime ?? ''
  const formatted = createScenarioTimeFormatter(at, timeZone, () => '')
  const until = `${formatted.shortDate()}, ${formatted.time()}`
  const outlet = outlets.find(o => o.id === org.outletId) ?? wireRoomOf(outlets)
  return (
    <PressFrame outlet={outlet}>
      <main>
        <div className={styles.banner} data-testid="scheduled-banner">
          <ScheduledChip scheduledScenarioTime={at} />
          <p>Only people who release for {org.name} can see this until then.</p>
          {canWrite
            ? (
              <Link className={styles.action} to={composePath(release.id)}>
                Open the release sheet
              </Link>
            )
            : null}
        </div>
        <ReleasePaper
          orgName={org.name}
          logo={org.letterhead.logo}
          address={org.letterhead.address}
          releaseLine={`Embargoed \u2014 hold until ${until}`}
          dateline={release.payload.dateline}
          when={<time dateTime={at}>{formatted.dateline()}</time>}
          headline={release.headline}
          contact={release.payload.contact}
          bodyHtml={release.bodyHtml}
          media={release.media}
          document={release.payload.document}
        />
      </main>
    </PressFrame>
  )
}
