/**
 * features/press/composer/publish/CrossPostSection.tsx
 * ---------------------------------------------------------------------------
 * THE CROSS-POST DECISION (press-room story 08; D4-004, PRS-013): a checkbox naming the org
 * handle, UNCHECKED by default; checked, it shows the editable post text (the headline until
 * the author changes it, at most 280 code points) and the link card exactly as
 * `crosspost-preview` answers it.
 *
 * The preview is for the eyes only: it re-fetches (debounced) as the saved release changes,
 * on the autosave's rate limit, and its loading or failing NEVER blocks release.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { useExerciseContext } from '@/core/exerciseContext'
import { ExerciseBands, resolveSafeMediaUrl } from '@/core/media/player'
import { pressRootKey } from '../../data'
import { fetchCrossPostPreview } from './publishApi'
import { CROSS_POST_MAX, codePoints } from './publishText'
import styles from './publish.module.css'

export const PREVIEW_DEBOUNCE_MS = 800

export interface CrossPostSectionProps {
  /** The org's paired social handle (with `@`), or null when it has none. */
  readonly handle: string | null
  readonly checked: boolean
  readonly onCheckedChange: (checked: boolean) => void
  /** What the textarea shows. */
  readonly text: string
  readonly onTextChange: (text: string) => void
  /** The saved release the card is built from, or null before the first save. */
  readonly release: { readonly id: string, readonly version: number } | null
  /** Test seam. */
  readonly debounceMs?: number
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

export function CrossPostSection({
  handle, checked, onCheckedChange, text, onTextChange, release,
  debounceMs = PREVIEW_DEBOUNCE_MS,
}: CrossPostSectionProps) {
  const { exerciseId } = useExerciseContext()
  const checkId = useId()
  const textId = useId()
  const countId = useId()
  const reasonId = useId()
  const on = checked && handle !== null
  const releaseId = release?.id ?? null
  const version = useDebounced(release?.version ?? 0, debounceMs)

  const preview = useQuery({
    queryKey: [...pressRootKey(exerciseId), 'crosspost-preview', releaseId, version],
    queryFn: ({ signal }) => fetchCrossPostPreview(releaseId ?? '', signal),
    enabled: on && releaseId !== null && isPageIdentityCurrent(),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    placeholderData: previous => previous,
  })
  const card = preview.data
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
          disabled={handle === null}
          aria-describedby={handle === null ? reasonId : undefined}
          onChange={event => onCheckedChange(event.target.checked)}
        />
        <span>{handle === null ? 'Also post to social' : `Also post from ${handle}`}</span>
      </label>
      {handle === null
        ? (
          <p id={reasonId} className={styles.hint}>
            This organization has no social account to post from.
          </p>
        )
        : null}
      {on
        ? (
          <div className={styles.crossPost}>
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
                  {releaseId === null
                    ? 'The link card appears once your release is saved.'
                    : preview.isError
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
            {card !== undefined && preview.isError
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
