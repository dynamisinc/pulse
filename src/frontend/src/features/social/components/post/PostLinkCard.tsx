/**
 * features/social/components/post/PostLinkCard.tsx
 * ---------------------------------------------------------------------------
 * The in-sim link-preview card of the decomposed `<PostCard>` (demo-polish F0
 * shell, F2 image). `PostCard` mounts it after the media slot. A bordered card:
 * the preview image (or, without one, the decorative image label), the title and
 * the in-fiction domain (`data-testid="post-link-preview"`). `domain` is an in-sim
 * domain only, never a real external URL. Renders nothing without a preview.
 *
 * THE IMAGE (F2): `linkPreview.imageUrl` (on a server card, the shared item's hero image;
 * channels-foundation story 18). When present it passes the same allow-list as every other
 * media `src` (`media/safeMediaUrl.ts`, NFR-004) and renders `loading="lazy"` in a
 * frame whose aspect ratio is reserved up front (no layout shift). A missing,
 * unsafe or failed image falls back to the label. The image is DECORATIVE
 * (`alt=""`): the title directly below carries the meaning, so a screen reader
 * does not hear it twice.
 *
 * EXERCISE BANDS (demo-feedback 06, DF-4, Gate-1 M-4: "EVERYTHING must be watermarked"):
 * the preview photo carries the shared `ExerciseBands` overlay under the same rule as
 * every other participant image; the text-label fallback shows no media and has none.
 *
 * THE LINK (channels-foundation story 18, Gate-1 M-2). A server card carries the shared
 * item's participant `permalink`. When it is an in-sim route and the card is mounted in the
 * participant channel's BROWSER host, the whole card is ONE link to it: a real anchor with
 * that `href` (its accessible name is the title and the source line; the image is
 * decorative), lifted above the card's open-region overlay (`z-index: 2`, the hashtag tier)
 * so it stays a sibling of the overlay, never a descendant. A plain click navigates through
 * the channel's adapter (a client-side move, so the session and caches survive); a modified
 * or non-primary click falls through to the browser. Anywhere else the card stays inert, as
 * a mock card (no permalink) always is: the staff "preview as participant" host (memory
 * kind) must never move the staff app's address bar, and a mount outside the channel has
 * no adapter at all. Inert, a tap on the card opens the thread through the overlay.
 *
 * Participant world — plain elements + `PostLinkCard.module.css`.
 */

import { useState, type MouseEvent, type ReactNode } from 'react'
import { useOptionalSocialNavigate } from '../../layout/socialNavigation'
import { inSimPermalink } from '../../services/narrowLinkPreview'
import type { PostLinkPreview } from '../../types/post'
import { ExerciseBands } from '../media/ExerciseBands'
import { resolveSafeMediaUrl } from '../media/safeMediaUrl'
import styles from './PostLinkCard.module.css'

export interface PostLinkCardProps {
  readonly linkPreview?: PostLinkPreview
}

export function PostLinkCard({ linkPreview }: PostLinkCardProps) {
  // The URL that errored (not a boolean): a different `imageUrl` retries.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const navigation = useOptionalSocialNavigate()

  if (linkPreview === undefined) return null

  const imageSrc = resolveSafeMediaUrl(linkPreview.imageUrl)
  const permalink = inSimPermalink(linkPreview.permalink)
  const linkTo = permalink !== undefined && navigation?.kind === 'browser' ? permalink : undefined

  const content = (
    <>
      {imageSrc !== undefined && failedSrc !== imageSrc ? (
        <div className={styles.linkCardPhotoFrame}>
          <img
            className={styles.linkCardPhoto}
            src={imageSrc}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            data-testid="post-link-image"
            onError={() => setFailedSrc(imageSrc)}
          />
          <ExerciseBands />
        </div>
      ) : (
        <div className={styles.linkCardImage} aria-hidden="true">
          {linkPreview.imageLabel}
        </div>
      )}
      <div className={styles.linkCardBody}>
        <p className={styles.linkTitle}>{linkPreview.title}</p>
        <p className={styles.linkDomain}>{linkPreview.domain}</p>
      </div>
    </>
  )

  if (linkTo === undefined || navigation === undefined) {
    return <CardFrame>{content}</CardFrame>
  }

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (modified || event.button !== 0) return
    event.preventDefault()
    navigation.navigate(linkTo)
  }

  return (
    <a
      className={`${styles.linkCard} ${styles.linkCardLink}`}
      href={linkTo}
      onClick={handleClick}
      data-testid="post-link-preview"
    >
      {content}
    </a>
  )
}

/** The inert card frame (no link). */
function CardFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className={styles.linkCard} data-testid="post-link-preview">
      {children}
    </div>
  )
}
