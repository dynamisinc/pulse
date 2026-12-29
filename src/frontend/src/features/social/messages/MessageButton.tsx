/**
 * features/social/messages/MessageButton.tsx
 * ---------------------------------------------------------------------------
 * "Message" on another account's profile (story 04). Renders nothing unless DMs
 * are available to this viewer, the exercise still accepts writes and the profile
 * is not their own (D1-011: absent, not disabled).
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faEnvelope } from '@fortawesome/free-solid-svg-icons'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { socialPaths, useSocialNavigate } from '../layout/socialNavigation'
import { useDmContext } from './dmAvailability'
import styles from './messages.module.css'

interface MessageButtonProps {
  readonly personaId: string
  readonly displayName: string
}

export function MessageButton(props: MessageButtonProps) {
  const { status, scope } = useDmContext()
  // Nothing else runs without DMs, so a profile mounted on its own stays unaffected.
  if (status !== 'available' || scope === undefined) return null
  if (scope.personaId === props.personaId) return null
  return <MessageButtonControl {...props} />
}

function MessageButtonControl({ personaId, displayName }: MessageButtonProps) {
  const canWrite = useCanWrite()
  const { navigate } = useSocialNavigate()
  if (!canWrite) return null
  return (
    <button
      type="button"
      className={styles.profileButton}
      aria-label={`Message ${displayName}`}
      onClick={() => navigate(socialPaths.messages(personaId))}
    >
      <FontAwesomeIcon icon={faEnvelope} aria-hidden="true" />
      Message
    </button>
  )
}
