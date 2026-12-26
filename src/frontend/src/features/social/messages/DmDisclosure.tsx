/**
 * features/social/messages/DmDisclosure.tsx
 * ---------------------------------------------------------------------------
 * The standing line telling participants that exercise staff can see direct messages
 * (direct-messages story 06; SOC-062, NFR-007). Story 04's Messages page places it and
 * keeps it on screen in every view.
 *
 * DELIBERATELY PLAIN (XC-002): it says staff CAN see messages. It never says who, or
 * whether anyone is watching now, and it has no live state, icon of an eye, or counter.
 * It is visible text, not a tooltip or dialog, and cannot be dismissed (no control at all).
 *
 * WORDING: {@link DM_DISCLOSURE_TEXT} is the ONE place the default string lives. It needs
 * product-owner approval before merge; `docs/guide/ground-rules.md` repeats it for paper.
 *
 * World: participant (Pulse skin). CSS Module + FontAwesome only -- no COBRA, no MUI.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'
import styles from './DmDisclosure.module.css'

/** The default disclosure wording (awaiting product-owner approval). */
export const DM_DISCLOSURE_TEXT = 'Exercise staff can see direct messages.'

export function DmDisclosure() {
  return (
    <p className={styles.disclosure} role="note" data-testid="dm-disclosure">
      <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" className={styles.icon} />
      <span>{DM_DISCLOSURE_TEXT}</span>
    </p>
  )
}
