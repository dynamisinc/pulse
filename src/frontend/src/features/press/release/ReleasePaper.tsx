/**
 * features/press/release/ReleasePaper.tsx
 * ---------------------------------------------------------------------------
 * The release itself, as readers see it (press-room story 09; PRS-011): letterhead, the release
 * line and dateline, headline, revision markers, contact block, the sanitized rich body
 * (`SanitizedBody`, NFR-004), images (with `ExerciseBands`), the download-only PDF block and,
 * when paired, the link to the conversation on Pulse. Used by the public page and by the
 * author's embargoed preview (which passes its own release line and banner).
 *
 * WATERMARK (NFR-008, D4-012). Every image reserves the `WatermarkSlot` chip; a release with no
 * image reserves one on the paper itself, so chrome and watermark are never both off. The
 * platform adds no other chrome inside the page (FC-9.5).
 *
 * World: participant. No COBRA, no MUI.
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faComments } from '@fortawesome/free-solid-svg-icons'
import {
  ContentMedia,
  SanitizedBody,
  WatermarkSlot,
  type ContentMediaDto,
} from '@/features/channels'
import { socialPostPath } from '@/features/social'
import type { ReleaseContactDto, ReleaseDocumentDto } from '../contract'
import { Letterhead } from '../shared/Letterhead'
import styles from '../shared/press.module.css'
import { AttachmentBlock } from './AttachmentBlock'

export interface ReleasePaperProps {
  readonly orgName: string
  readonly logo: ContentMediaDto | null
  readonly address: string | null
  /** "For immediate release", or the embargo line. */
  readonly releaseLine: string
  readonly dateline: string | null
  /** The dateline's time element. */
  readonly when: ReactNode
  readonly headline: string
  readonly revisions?: ReactNode
  readonly contact: ReleaseContactDto | null
  readonly bodyHtml: string
  readonly media: readonly ContentMediaDto[]
  readonly document: ReleaseDocumentDto | null
  readonly pairedPostId?: string | null
}

export function ReleasePaper(props: ReleasePaperProps) {
  const {
    orgName, logo, address, releaseLine, dateline, when, headline, revisions, contact, bodyHtml,
    media, document: file, pairedPostId,
  } = props
  const images = media.filter(m => m.kind === 'image')
  // The writer's own trailing dash is replaced by ours.
  const place = dateline?.replace(/[\s\u2013\u2014-]+$/, '') ?? ''
  return (
    <article className={styles.paper} data-testid="release-paper">
      <Letterhead name={orgName} logo={logo} address={address} />
      <p className={styles.releaseLine}>{releaseLine}</p>
      <p className={styles.dateline}>
        {place === '' ? null : <span>{`${place} \u2014 `}</span>}
        {when}
      </p>
      <h1 className={styles.headline}>{headline}</h1>
      {revisions}
      <SanitizedBody bodyHtml={bodyHtml} />
      {images.map(image => <ContentMedia key={image.id} media={image} watermark />)}
      {file === null ? null : <AttachmentBlock document={file} media={media} />}
      {contact === null
        ? null
        : (
          <section className={styles.contact} aria-label="Media contact">
            <h2 className={styles.kicker}>Media contact</h2>
            <p>{contact.title === null ? contact.name : `${contact.name}, ${contact.title}`}</p>
            {contact.phone === null ? null : <p>{contact.phone}</p>}
            {contact.email === null ? null : <p>{contact.email}</p>}
          </section>
        )}
      {pairedPostId === null || pairedPostId === undefined
        ? null
        : (
          <p>
            <Link className={styles.action} to={socialPostPath(pairedPostId)}>
              <FontAwesomeIcon icon={faComments} aria-hidden="true" />
              <span>Join the discussion on Pulse</span>
            </Link>
          </p>
        )}
      {images.length === 0 ? <WatermarkSlot /> : null}
    </article>
  )
}
