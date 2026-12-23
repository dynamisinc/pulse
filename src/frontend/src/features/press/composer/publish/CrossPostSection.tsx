/**
 * features/press/composer/publish/CrossPostSection.tsx
 * ---------------------------------------------------------------------------
 * THE CROSS-POST DECISION (press-room story 08; D4-004, PRS-013): a checkbox naming the org
 * handle (the preview's, once it has loaded), UNCHECKED by default; checked, it shows the
 * editable post text (the headline until
 * the author changes it, at most 280 code points) and the link card exactly as
 * `crosspost-preview` answers it.
 *
 * The preview is for the eyes only: it re-fetches (debounced) as the saved release changes,
 * on the autosave's rate limit, and its loading or failing NEVER blocks release.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { useId } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { ExerciseBands, resolveSafeMediaUrl } from '@/core/media/player'
import { CROSS_POST_MAX, NO_SOCIAL_ACCOUNT_WARNING, codePoints } from './publishText'
import type { CrossPostPreviewState } from './useCrossPostPreview'
import styles from './publish.module.css'

export interface CrossPostSectionProps {
  /** The org's paired social handle (with `@`), or null when it has none. */
  readonly pairedHandle: string | null
  readonly checked: boolean
  readonly onCheckedChange: (checked: boolean) => void
  /** What the textarea shows. */
  readonly text: string
  readonly onTextChange: (text: string) => void
  /** True once the draft is saved (a card can be built). */
  readonly saved: boolean
  readonly preview: CrossPostPreviewState
}

export function CrossPostSection({
  pairedHandle, checked, onCheckedChange, text, onTextChange, saved, preview,
}: CrossPostSectionProps) {
  const checkId = useId()
  const textId = useId()
  const countId = useId()
  const reasonId = useId()
  const on = checked && pairedHandle !== null
  const { card, failed } = preview
  // Once the card has loaded, the server's answer is the handle it would post as.
  const handle = card === undefined ? pairedHandle : card.handle
  const image = card?.image ? resolveSafeMediaUrl(card.image.url) : undefined
  const count = codePoints(text.trim())
  const over = count - CROSS_POST_MAX

  return (
    <div className={styles.group}>
      <label className={styles.choice} htmlFor={checkId}>
        <input
          id={checkId}
          type="checkbox"
          checked={on}
          disabled={pairedHandle === null}
          aria-describedby={pairedHandle === null ? reasonId : undefined}
          onChange={event => onCheckedChange(event.target.checked)}
        />
        <span>{handle === null ? 'Also post to social' : `Also post from ${handle}`}</span>
      </label>
      {pairedHandle === null
        ? (
          <p id={reasonId} className={styles.hint}>
            This organization has no social account to post from.
          </p>
        )
        : null}
      {on
        ? (
          <div className={styles.crossPost}>
            {card !== undefined && card.handle === null
              ? (
                <p className={styles.warning}>
                  <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
                  <span>{NO_SOCIAL_ACCOUNT_WARNING}</span>
                </p>
              )
              : null}
            <label className={styles.kicker} htmlFor={textId}>Post text</label>
            <textarea
              id={textId}
              className={styles.textarea}
              rows={3}
              value={text}
              placeholder="Leave blank to post the headline"
              aria-invalid={over > 0}
              aria-describedby={countId}
              onChange={event => onTextChange(event.target.value)}
            />
            <p id={countId} className={over > 0 ? styles.warning : styles.hint}>
              {over > 0
                ? <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
                : null}
              <span>
                {over > 0 ? `Too long by ${over}. ` : ''}{count} of {CROSS_POST_MAX} characters
              </span>
            </p>
            {card === undefined
              ? (
                <p className={styles.hint} data-testid="crosspost-card-pending">
                  {!saved
                    ? 'The link card appears once your release is saved.'
                    : failed
                      ? 'The link card could not be loaded. You can still release.'
                      : 'Loading the link card\u2026'}
                </p>
              )
              : (
                <figure
                  className={styles.card}
                  data-testid="crosspost-card"
                  aria-label="Link card preview"
                >
                  {image !== undefined
                    ? (
                      <div className={styles.cardImageBox}>
                        <img className={styles.cardImage} src={image} alt={card.image?.alt ?? ''} />
                        <ExerciseBands />
                      </div>
                    )
                    : null}
                  <figcaption className={styles.cardText}>
                    <span className={styles.kicker}>{card.sourceName}</span>
                    <span className={styles.cardTitle}>{card.title}</span>
                    {card.description ? <span>{card.description}</span> : null}
                  </figcaption>
                </figure>
              )}
            {card !== undefined && failed
              ? (
                <p className={styles.hint}>
                  The link card may be out of date. You can still release.
                </p>
              )
              : null}
          </div>
        )
        : null}
    </div>
  )
}
