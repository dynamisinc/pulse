/**
 * features/social/layout/routes/WelcomeCard.tsx
 * ---------------------------------------------------------------------------
 * The first-visit card at the top of Home: who you are here, and the three things to try.
 * Many players arrive with no training and no idea which account is theirs.
 *
 * Shown once per account on this browser; "Got it" closes it for good. Fiction-safe
 * (D0 §4): it reads like any app's welcome, with no exercise or staff wording. Only a
 * session that can post sees it.
 *
 * World: participant. CSS Modules on the `--pc-*` tokens; no COBRA, no MUI.
 */

import { useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faComment, faFeatherPointed, faHashtag } from '@fortawesome/free-solid-svg-icons'
import { useSession } from '@/core/auth'
import { useCanWrite } from '@/features/participant-shell/writeGate'
import { useSocialDirectory } from '../socialDirectory'
import styles from './WelcomeCard.module.css'

const seenKey = (personaId: string) => `pulse:welcome-seen:${personaId}`

function wasSeen(personaId: string): boolean {
  try {
    return window.localStorage.getItem(seenKey(personaId)) === '1'
  } catch {
    return false
  }
}

function markSeen(personaId: string): void {
  try {
    window.localStorage.setItem(seenKey(personaId), '1')
  } catch {
    // Storage blocked: the card comes back on the next visit.
  }
}

export function WelcomeCard() {
  const session = useSession()
  const canWrite = useCanWrite()
  const { self } = useSocialDirectory()
  const [closed, setClosed] = useState(false)

  if (closed || !canWrite || session.isReadOnly || self === undefined || wasSeen(self.id)) {
    return null
  }

  const close = () => {
    markSeen(self.id)
    setClosed(true)
    // The button is gone: hand focus to the page rather than to <body>.
    document.getElementById('social-main')?.focus()
  }

  return (
    <section className={styles.card} aria-labelledby="welcome-heading" data-testid="welcome-card">
      <h2 id="welcome-heading" className={styles.heading}>
        {`Welcome, ${self.displayName}`}
      </h2>
      <p className={styles.text}>{`Everything you post appears as @${self.handle}.`}</p>
      <ul className={styles.list}>
        <li>
          <FontAwesomeIcon icon={faFeatherPointed} aria-hidden="true" className={styles.icon} />
          Write a post in the box below.
        </li>
        <li>
          <FontAwesomeIcon icon={faComment} aria-hidden="true" className={styles.icon} />
          Reply with the speech bubble under any post.
        </li>
        <li>
          <FontAwesomeIcon icon={faHashtag} aria-hidden="true" className={styles.icon} />
          Open Explore to see what people are talking about.
        </li>
      </ul>
      <button type="button" className={styles.close} onClick={close}>Got it</button>
    </section>
  )
}
