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
import styles from './revise.module.css'

export interface ChangeListProps {
  readonly title: string
  readonly caption: string
  readonly diff: ReleaseDiffDto
  /** `imageChanges`, one sentence each. */
  readonly images: readonly string[]
  /** Said when nothing differs at all. */
  readonly emptyText: string
}

function hasTextChange(diff: ReleaseDiffDto): boolean {
  return diff.headline !== null || diff.dateline !== null || diff.contact.length > 0
    || diff.document !== null || diff.bodyChanged
}

export function ChangeList({ title, caption, diff, images, emptyText }: ChangeListProps) {
  const titleId = useId()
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
        <DraftDiff title={title} caption={caption} diff={diff} />
        {imageList}
      </>
    )
  }
  return (
    <section aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.title}>{title}</h3>
      <p className={styles.hint}>{caption}</p>
      {imageList ?? <p className={styles.hint}>{emptyText}</p>}
    </section>
  )
}
