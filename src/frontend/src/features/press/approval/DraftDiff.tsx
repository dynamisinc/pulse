/**
 * features/press/approval/DraftDiff.tsx
 * ---------------------------------------------------------------------------
 * WHAT CHANGED since the version an approver last saw (press-room story 10; D4-007). The server
 * computes the diff; this only draws it. Removed text is `<del>`, struck through, after a
 * visible "- Removed" label; added text is `<ins>`, shaded, after "+ Added": never colour alone
 * (NFR-001). Headline, dateline, contact and attachment changes are called out by name. All
 * text is rendered as text.
 *
 * World: participant. CSS Module over skin variables, no COBRA, no MUI.
 */

import { useId } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseDocumentDto } from '../contract'
import { formatBytes } from '../composer/sheet/draftModel'
import type { ContactField, ReleaseDiffDto, TextChangeDto } from './approvalContract'
import { describeTime } from './approvalText'
import styles from './approval.module.css'

const CONTACT_LABEL: Readonly<Record<ContactField, string>> = {
  name: 'Contact name',
  title: 'Contact title',
  phone: 'Contact phone',
  email: 'Contact email',
}

function Removed({ text }: { readonly text: string }) {
  return (
    <del className={styles.del}>
      <span className={styles.mark}>{'\u2212 Removed'}</span>{' '}
      <span className={styles.delText}>{text}</span>
    </del>
  )
}

function Added({ text }: { readonly text: string }) {
  return (
    <ins className={styles.ins}>
      <span className={styles.mark}>+ Added</span>{' '}
      <span>{text}</span>
    </ins>
  )
}

type Level = 2 | 3 | 4 | 5

function Change({ label, change, as: Heading }: {
  readonly label: string
  readonly change: TextChangeDto
  readonly as: `h${Level}`
}) {
  return (
    <div className={styles.change} data-testid="diff-change">
      <Heading className={styles.kicker}>{`${label} changed`}</Heading>
      {change.before === null ? null : <p><Removed text={change.before} /></p>}
      {change.after === null ? null : <p><Added text={change.after} /></p>}
    </div>
  )
}

const fileLine = (file: ReleaseDocumentDto) => `${file.fileName} (${formatBytes(file.sizeBytes)})`

export interface DraftDiffProps {
  readonly diff: ReleaseDiffDto | null
  /** Override the heading and the "compared with" line (changes made during this review). */
  readonly title?: string
  readonly caption?: string
  readonly imagesChanged?: boolean
  /** The section's heading level; what changed sits one below it. */
  readonly level?: 2 | 3 | 4
}

export function DraftDiff({
  diff, title, caption, imagesChanged = false, level = 2,
}: DraftDiffProps) {
  const Title = `h${level}` as const
  const Sub = `h${(level + 1) as Level}` as const
  const { timeZone } = useExerciseContext()
  const titleId = useId()
  if (diff === null) {
    return (
      <p className={styles.notice} data-testid="no-diff">
        This is the first time this release has been sent for approval.
      </p>
    )
  }
  const { headline, dateline, contact, document, bodyChanged, body, baseline } = diff
  const unchanged = headline === null && dateline === null && contact.length === 0
    && document === null && !bodyChanged && !imagesChanged
  // The body differs but its words do not.
  const formattingOnly = bodyChanged && body.every(run => run.op === 'equal')
  // Something moved (or this panel would not be shown): never claim otherwise.
  const emptyText = title !== undefined
    ? 'The release was saved again. Read it before you decide.'
    : baseline.outcome === 'pending'
      ? 'Formatting, links or images changed.'
      : 'No change to the headline, dateline, contact, document or text. Check any images and '
        + 'their descriptions below.'
  const since = describeTime(baseline.scenarioTime, timeZone)
  return (
    <section className={styles.diff} aria-labelledby={titleId} data-testid="draft-diff">
      <Title id={titleId} className={styles.sectionTitle}>
        {title ?? (baseline.outcome === 'pending'
          ? 'Changed since it was submitted'
          : 'Changes since the last version seen')}
      </Title>
      <p className={styles.hint}>
        {caption ?? (baseline.outcome === 'pending'
          ? `Compared with what was submitted, ${since}.`
          : `Compared with the version ${baseline.outcome === 'closed' ? 'sent' : baseline.outcome}, ${since}.`)}
      </p>
      {unchanged ? <p className={styles.notice}>{emptyText}</p> : null}
      {imagesChanged
        ? (
          <div className={styles.change} data-testid="diff-images">
            <Sub className={styles.kicker}>Images changed</Sub>
            <p>Check the images and their descriptions on the release below.</p>
          </div>
        )
        : null}
      {headline === null ? null : <Change as={Sub} label="Headline" change={headline} />}
      {dateline === null ? null : <Change as={Sub} label="Dateline" change={dateline} />}
      {contact.map(c => (
        <Change as={Sub} key={c.field} label={CONTACT_LABEL[c.field]} change={c} />
      ))}
      {document === null
        ? null
        : (
          <div className={styles.change} data-testid="diff-attachment">
            <Sub className={styles.kicker}>
              {document.before === null
                ? 'Attachment added'
                : document.after === null ? 'Attachment removed' : 'Attachment replaced'}
            </Sub>
            {document.before === null ? null : <p><Removed text={fileLine(document.before)} /></p>}
            {document.after === null ? null : <p><Added text={fileLine(document.after)} /></p>}
          </div>
        )}
      {bodyChanged
        ? (
          <div className={styles.change}>
            <Sub className={styles.kicker}>Body changed</Sub>
            {formattingOnly ? <p>Formatting or links changed.</p> : null}
            <p className={styles.runs} data-testid="diff-body">
              {body.map((run, at) => {
                // The runs are positional and never reorder.
                if (run.op === 'removed') return <Removed key={at} text={run.text} />
                if (run.op === 'added') return <Added key={at} text={run.text} />
                return <span key={at}>{run.text}</span>
              })}
            </p>
          </div>
        )
        : null}
    </section>
  )
}
