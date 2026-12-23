/**
 * features/portal/resources/ResourcesList.tsx
 * ---------------------------------------------------------------------------
 * The shelf index: visible resources in the planner's order, title + summary,
 * each opening its own sub-route. An empty shelf is not-found (the same rule
 * that hides the entry links). No date or time of the platform's own (C-4).
 *
 * World: participant, out of fiction.
 */

import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowLeft, faChevronRight } from '@fortawesome/free-solid-svg-icons'
import { ChannelPending, useChannelTitle } from '@/features/channels/routing'
import type { PortalResourceDto } from '../contract'
import { resourcePath } from './paths'
import { ShelfFrame, ShelfHeading } from './ShelfFrame'
import { ShelfError, ShelfNotFound } from './ShelfStates'
import { useResources } from './useResources'
import styles from './resources.module.css'

const TITLE = 'Exercise materials'

export function ResourcesList() {
  const { status, resources, retry } = useResources()
  if (status === 'loading') return <ChannelPending />
  if (status === 'error') return <ShelfError onRetry={retry} />
  if (status === 'not-found' || resources.length === 0) return <ShelfNotFound />
  return <Shelf resources={resources} />
}

function Shelf({ resources }: { readonly resources: readonly PortalResourceDto[] }) {
  useChannelTitle(TITLE)
  return (
    <ShelfFrame>
      <Link to="/portal" className={styles.back}>
        <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" /> Back to the news page
      </Link>
      <ShelfHeading>{TITLE}</ShelfHeading>
      <p className={styles.intro}>
        Reference material about this exercise. It is not part of the news.
      </p>
      <ul className={styles.list}>
        {resources.map(resource => (
          <li key={resource.id} className={styles.item}>
            <h2 className={styles.itemTitle}>
              <Link to={resourcePath(resource.id)} className={styles.itemLink}>
                <span>{resource.title}</span>
                <FontAwesomeIcon icon={faChevronRight} aria-hidden="true" />
              </Link>
            </h2>
            {resource.summary && <p className={styles.summary}>{resource.summary}</p>}
          </li>
        ))}
      </ul>
    </ShelfFrame>
  )
}
