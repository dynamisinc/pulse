/**
 * features/portal/resources/ResourceDetail.tsx
 * ---------------------------------------------------------------------------
 * One opened resource (`/portal/resources/{id}`): title, summary, optional
 * image (or download-only document) through `ContentMedia`, and the body
 * through `SanitizedBody` only, with outbound links removed (NFR-004, FC-9.3).
 * Emits `resource_view` (PC-6). No date or time of the platform's own (C-4).
 *
 * World: participant, out of fiction.
 */

import { useMemo } from 'react'
import { Link, useParams } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons'
import { ContentMedia, SanitizedBody } from '@/features/channels/primitives'
import { ChannelPending, useChannelTitle } from '@/features/channels/routing'
import type { PortalResourceDto } from '../contract'
import { RESOURCES_PATH } from './paths'
import { ShelfFrame, ShelfHeading } from './ShelfFrame'
import { ShelfError, ShelfNotFound } from './ShelfStates'
import { stripOutboundLinks } from './stripOutboundLinks'
import { useResource } from './useResources'
import { useResourceViewTelemetry } from './useResourceViewTelemetry'
import styles from './resources.module.css'

export function ResourceDetail() {
  const { resourceId = '' } = useParams<{ resourceId: string }>()
  // Keyed: another resource is another view (fresh read, heading focus).
  return <Resource key={resourceId} id={resourceId} />
}

function Resource({ id }: { readonly id: string }) {
  const { status, resource, retry } = useResource(id)
  useResourceViewTelemetry(resource?.id)
  if (status === 'loading') return <ChannelPending />
  if (status === 'error') return <ShelfError onRetry={retry} />
  if (resource === undefined) return <ShelfNotFound />
  return <Opened resource={resource} />
}

function Opened({ resource }: { readonly resource: PortalResourceDto }) {
  useChannelTitle(`${resource.title} - Exercise materials`)
  const body = useMemo(
    () => (resource.bodyHtml === null ? null : stripOutboundLinks(resource.bodyHtml)),
    [resource.bodyHtml],
  )
  return (
    <ShelfFrame>
      <Link to={RESOURCES_PATH} className={styles.back}>
        <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" /> All materials
      </Link>
      <article>
        <ShelfHeading>{resource.title}</ShelfHeading>
        {resource.summary && <p className={styles.intro}>{resource.summary}</p>}
        {resource.media && <ContentMedia media={resource.media} className={styles.media} />}
        {body !== null && <SanitizedBody bodyHtml={body} />}
      </article>
    </ShelfFrame>
  )
}
