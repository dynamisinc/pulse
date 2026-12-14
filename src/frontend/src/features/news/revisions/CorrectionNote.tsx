/**
 * features/news/revisions/CorrectionNote.tsx
 * ---------------------------------------------------------------------------
 * ONE visible correction (news-network 08; NWS-013, D3-P4): a skin-styled editor's note with
 * the skin's label ("Correction" / "Editor's note"), the note text and its SCENARIO time.
 *
 *  - The note is TEXT. It is a React text child, never HTML: markup characters in a note or in
 *    a skin label show as typed and are inert (NFR-004).
 *  - The time is `ScenarioDateline` in the skin's dateline format and the exercise zone
 *    (COR-053); nothing here reads a clock.
 *  - Not colour-only (NFR-001): a text label, a FontAwesome icon (decorative, `aria-hidden`)
 *    and a heavy leading border carry the meaning; colour only reinforces.
 *
 * Rendered as a list item by `CorrectionSlot`, which owns the section and its semantics.
 * World: participant. Skin variables only; no COBRA, no MUI.
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPenNib } from '@fortawesome/free-solid-svg-icons'
import { ScenarioDateline, type ContentRevisionDto, type OutletSkinTokens } from '@/features/channels'
import { correctionLabel, noteText } from './revisionModel'
import styles from './revisions.module.css'

export interface CorrectionNoteProps {
  readonly revision: ContentRevisionDto
  readonly skin: OutletSkinTokens
}

export function CorrectionNote({ revision, skin }: CorrectionNoteProps) {
  const text = noteText(revision)
  return (
    <li className={styles.note} data-correction-note>
      <p className={styles.heading}>
        <FontAwesomeIcon icon={faPenNib} className={styles.icon} aria-hidden="true" />
        <span className={styles.label}>{correctionLabel(skin)}</span>
        <span className={styles.time}>
          <ScenarioDateline scenarioTime={revision.scenarioTime} format={skin.dateline.format} />
        </span>
      </p>
      {text !== null && <p className={styles.text}>{text}</p>}
    </li>
  )
}
