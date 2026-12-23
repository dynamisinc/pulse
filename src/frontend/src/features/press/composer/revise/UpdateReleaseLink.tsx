/**
 * features/press/composer/revise/UpdateReleaseLink.tsx
 * ---------------------------------------------------------------------------
 * "Update this release" (press-room story 11), on the wire row and the release page. Rendered
 * only when the server says this person may release as the org that published it
 * (`GET /press/orgs`, matched on the newsroom outlet). Everyone else gets nothing. There is no
 * retract or withdraw control beside it (Q6).
 *
 * World: participant. No COBRA, no MUI.
 */

import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenToSquare } from '@fortawesome/free-solid-svg-icons'
import { useReleaseOrgs } from '../../data'
import { revisePath } from './revisePath'
import { UPDATE_LABEL } from './reviseText'
import styles from './revise.module.css'

export interface UpdateReleaseLinkProps {
  readonly releaseId: string
  readonly outletId: string
  readonly headline: string
}

export function UpdateReleaseLink({ releaseId, outletId, headline }: UpdateReleaseLinkProps) {
  const membership = useReleaseOrgs()
  if (membership.status !== 'ready' || !membership.orgs.some(o => o.outletId === outletId)) {
    return null
  }
  return (
    <p>
      <Link className={styles.entry} to={revisePath(releaseId)}>
        <FontAwesomeIcon icon={faPenToSquare} aria-hidden="true" />
        <span>{UPDATE_LABEL}</span>
        <span className={styles.srOnly}>: {headline}</span>
      </Link>
    </p>
  )
}
