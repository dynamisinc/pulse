/**
 * features/press/release/AttachmentBlock.tsx
 * ---------------------------------------------------------------------------
 * The release's download-only PDF (press-room story 09; PRS-011, Q-03): file name, size and a
 * "Download PDF" link to the signed attachment URL. NO inline rendering (story 03 is deferred).
 * The whole block is the link, so it is a full-width tap target on a phone. An unsafe URL never
 * becomes a link (NFR-004).
 *
 * World: participant. FontAwesome, skin variables.
 */

import { useId } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faFileArrowDown } from '@fortawesome/free-solid-svg-icons'
import { resolveSafeMediaUrl } from '@/core/media/player'
import type { ContentMediaDto } from '@/features/channels/contract'
import type { ReleaseDocumentDto } from '../contract'
import { formatFileSize } from './fileSize'
import styles from '../shared/press.module.css'

export interface AttachmentBlockProps {
  readonly document: ReleaseDocumentDto
  /** The item's media; the document's signed URL is read from the matching entry. */
  readonly media: readonly ContentMediaDto[]
}

export function AttachmentBlock({ document: file, media }: AttachmentBlockProps) {
  const entry = media.find(m => m.kind === 'document' && m.id === file.mediaId)
  const href = entry === undefined ? undefined : resolveSafeMediaUrl(entry.url)
  const size = formatFileSize(file.sizeBytes)
  const newTabId = useId()
  const body = (
    <>
      <FontAwesomeIcon icon={faFileArrowDown} className={styles.attachmentIcon} aria-hidden="true" />
      <span className={styles.shrinkable}>
        <span className={styles.attachmentAction}>
          {href === undefined ? 'PDF not available' : 'Download PDF'}
        </span>
        {/* Both spans are blocks, so the space is not drawn. It keeps "PDF" and the file name
            apart as words, so the visible text is in the link's name (WCAG 2.5.3). */}
        {' '}
        <span className={styles.attachmentName}>{`${file.fileName} \u00b7 ${size}`}</span>
      </span>
    </>
  )
  return (
    <section aria-label="Attachment">
      {href === undefined
        ? <div className={styles.attachment}>{body}</div>
        : (
          <a
            className={styles.attachment}
            href={href}
            download={file.fileName}
            // `download` is ignored cross-origin (signed URLs): never replace the fiction's tab.
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Download PDF: ${file.fileName}, ${size}`}
            aria-describedby={newTabId}
          >
            {body}
          </a>
        )}
      {href === undefined
        ? null
        : <span id={newTabId} className={styles.srOnly}>(opens in a new tab)</span>}
    </section>
  )
}
