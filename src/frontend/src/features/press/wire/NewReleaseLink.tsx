/**
 * features/press/wire/NewReleaseLink.tsx
 * The press officer's way to the composer from the wire and a newsroom (press-room story 09).
 * Rendered only when the server says this person may release as some org; reading is never
 * gated. Hidden after EndEx and in a read-only session (`useCanWrite`). World: participant.
 */

import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPlus } from '@fortawesome/free-solid-svg-icons'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { useReleaseOrgs } from '../data'
import { composePath } from '../pages/composePath'
import styles from '../shared/press.module.css'

export function NewReleaseLink() {
  const canWrite = useCanWrite()
  const { status } = useReleaseOrgs()
  if (!canWrite || status !== 'ready') return null
  return (
    <p className={styles.meta}>
      <Link className={styles.action} to={composePath(null)}>
        <FontAwesomeIcon icon={faPlus} aria-hidden="true" />
        <span>New release</span>
      </Link>
    </p>
  )
}
