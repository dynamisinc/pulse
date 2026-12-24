/**
 * features/press/release/ReleaseContainer.tsx
 * ---------------------------------------------------------------------------
 * `/press/:outletSlug/:contentSlug`: the release page (press-room story 09; PRS-011, XC-001,
 * XC-010). `useContentItem` (F15, no exercise id) decides:
 *
 *   found      -> the release on its org's letterhead, in the outlet's skin
 *   tombstone  -> "This release has been withdrawn"
 *   not-found  -> `ScheduledPreview`: an org member's own embargoed release, else the ordinary
 *                 not-found (cross-exercise, draft, unknown: all the same)
 *
 * Telemetry (XC-004): `article_view` with `payload.kind = 'release'`, once per session and item,
 * through `useContentViewTelemetry`, only for a release actually shown.
 *
 * World: participant. No COBRA, no MUI.
 */

import {
  ChannelNotFound,
  ScenarioDateline,
  useContentItem,
  useContentViewTelemetry,
  useOutlets,
  type ChannelContentDto,
  type OutletDto,
  type UseContentItemOptions,
} from '@/features/channels'
import { useChannelTitle } from '@/features/channels/routing'
import { ReleaseOwnerTools } from '../composer/revise/ReleaseOwnerTools'
import { isReleaseParticipantPayload } from '../contract'
import { letterheadAddressOf, skinnedOutletFor } from '../shared/outlets'
import { PressFrame } from '../shared/PressFrame'
import { PressError, PressLoading } from '../shared/PressStates'
import { ReleasePaper } from './ReleasePaper'
import { ReleaseTombstone } from './ReleaseTombstone'
import { RevisionMarkers } from './RevisionMarkers'
import { ScheduledPreview } from './ScheduledPreview'

export interface ReleaseContainerProps {
  readonly outletSlug: string
  readonly contentSlug: string
  readonly stream?: UseContentItemOptions['stream']
}

export function ReleaseContainer({ outletSlug, contentSlug, stream }: ReleaseContainerProps) {
  const lookup = useOutlets('press')
  const read = useContentItem('press', outletSlug, contentSlug, { stream })

  if (lookup.status === 'not-found') return <ChannelNotFound />
  if (lookup.status === 'error') return <PressError onRetry={() => void lookup.refetch()} />
  if (read.status === 'error') return <PressError onRetry={() => void read.refetch()} />
  if (lookup.outlets === undefined || read.status === 'loading') return <PressLoading />

  if (read.item !== undefined) return <Published item={read.item} outlets={lookup.outlets} />
  if (read.tombstone !== undefined) {
    return (
      <PressFrame outlet={skinnedOutletFor(lookup.outlets, read.tombstone.outlet)}>
        <Title title="Release withdrawn" />
        <main><ReleaseTombstone item={read.tombstone} /></main>
      </PressFrame>
    )
  }
  return (
    <ScheduledPreview
      permalink={`/press/${outletSlug}/${contentSlug}`}
      outlets={lookup.outlets}
      stream={stream}
      refetchPublic={read.refetch}
    />
  )
}

function Title({ title }: { readonly title: string }) {
  useChannelTitle(title)
  return null
}

function Published({ item, outlets }: {
  readonly item: ChannelContentDto
  readonly outlets: readonly OutletDto[]
}) {
  useChannelTitle(item.headline)
  useContentViewTelemetry(item)
  const outlet = skinnedOutletFor(outlets, item.outlet)
  // Fail closed: a payload out of shape (or carrying a staff key) contributes nothing.
  const raw: unknown = item.payload
  const payload = isReleaseParticipantPayload(raw) ? raw : null
  return (
    <PressFrame outlet={outlet}>
      <main>
        <ReleasePaper
          orgName={item.outlet.name}
          logo={outlet.logo}
          address={letterheadAddressOf(outlet)}
          releaseLine="For immediate release"
          dateline={payload?.dateline ?? null}
          when={<ScenarioDateline scenarioTime={item.publishedScenarioTime} />}
          headline={item.headline}
          revisions={(
            <RevisionMarkers
              publishedScenarioTime={item.publishedScenarioTime}
              revisions={item.revisions}
            />
          )}
          contact={payload?.contact ?? null}
          bodyHtml={item.bodyHtml}
          media={item.media}
          document={payload?.document ?? null}
          pairedPostId={item.pairedPostId}
        />
        <ReleaseOwnerTools item={item} />
      </main>
    </PressFrame>
  )
}
