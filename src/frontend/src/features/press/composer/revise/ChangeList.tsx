/**
 * features/press/composer/revise/ChangeList.tsx
 * ---------------------------------------------------------------------------
 * One side of a revise conflict (press-room story 11): "Their changes" or "Your changes that
 * were not sent", each measured from the version the author STARTED from. Text changes are
 * drawn by story 10's `DraftDiff`; images and their descriptions are listed here. When there is
 * no text change `DraftDiff` is not used: its empty wording is written for an approver.
 *
 * World: participant. CSS Module over skin variables, no COBRA, no MUI.
 */

import { useId } from 'react'
import type { ReleaseDiffDto } from '../../approval/approvalContract'
import { DraftDiff } from '../../approval/DraftDiff'
import { hasTextChange } from './comparable'
import styles from './revise.module.css'

export interface ChangeListProps {
  readonly title: string
  readonly caption: string
  readonly diff: ReleaseDiffDto
  /** `imageChanges`, one sentence each. */
  readonly images: readonly string[]
  /** Said when nothing differs at all. */
  readonly emptyText: string
  /** The heading level of the title, one below what it sits under. */
  readonly level: 3 | 4
}

export function ChangeList({ title, caption, diff, images, emptyText, level }: ChangeListProps) {
  const titleId = useId()
  const Title = `h${level}` as const
  const text = hasTextChange(diff)
  const imageList = images.length === 0
    ? null
    : (
      <ul className={styles.hint} aria-label={`${title}: images`}>
        {images.map((line, at) => <li key={at}>{line}</li>)}
      </ul>
    )
  if (text) {
    return (
      <>
        <DraftDiff level={level} title={title} caption={caption} diff={diff} />
        {imageList}
      </>
    )
  }
  return (
    <section aria-labelledby={titleId}>
      <Title id={titleId} className={styles.title}>{title}</Title>
      <p className={styles.hint}>{caption}</p>
      {imageList ?? <p className={styles.hint}>{emptyText}</p>}
    </section>
  )
}
