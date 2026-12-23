/**
 * features/portal/modules/socialStream/SocialStreamModule.tsx
 * ---------------------------------------------------------------------------
 * The portal's Social Stream module (exercise-portal story 10, #774; PRT-005,
 * PRT-006, D2-006): the five newest public Pulse posts, read-only, inside Social's
 * brand scope.
 *
 * ANATOMY. Social's `<PostCard readOnly>` (no engagement row at all) in five
 * FIXED-HEIGHT slots, so a burst never moves the page. A card here is an excerpt:
 * media and link cards are replaced by a one-line note (the thread has them), and the
 * text is clamped. Opening a post goes to `socialPostPath`, an author to
 * `socialProfilePath`; both report through `trackClick`.
 *
 * BURST + A11Y. See `coalescer.ts`. A visible Pause/Resume button (WCAG 2.2.2), shared
 * with Trending (`pauseStore.ts`); the
 * list is `aria-live="off"`, and the frame's polite region gets one summary at most
 * every 30 s. Every time shown is the card's own scenario time (COR-053).
 *
 * `SocialStreamFeed` (renders nothing) holds the live subscriptions, apart from
 * `SocialStreamView`, so the view commits only when the coalescer publishes. The feed
 * also stays mounted while the frame is hidden, so the module returns with the first
 * post.
 *
 * Participant world: CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { memo, useCallback, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faHeartPulse, faImage, faLink, faVideo } from '@fortawesome/free-solid-svg-icons'
import {
  PostCard,
  SocialBrandScope,
  socialPostPath,
  socialProfilePath,
  type PostView,
} from '@/features/social'
import { ModuleFrame, type PortalModuleProps } from '@/features/portal/layout'
import type { Coalescer } from './coalescer'
import { PauseButton } from './PauseButton'
import { useSharedPause } from './pauseStore'
import { useHoldHandlers } from './useHoldHandlers'
import {
  EXCERPT_SIZE,
  excerptStatus,
  useSocialExcerptFeed,
  useSocialExcerptStore,
} from './useSocialExcerpt'
import styles from './SocialStream.module.css'

export const SOCIAL_STREAM_TITLE = 'Latest from Pulse'
const POST_NOUN = { one: 'post', other: 'posts' } as const

export function SocialStreamFeed({ store }: { readonly store: Coalescer<PostView> }) {
  useSocialExcerptFeed(store)
  return null
}

/** The excerpt form of a post: no media or link card, and no dead permalink line. */
function toExcerpt(post: PostView): PostView {
  const rest: PostView = { ...post }
  delete rest.media
  delete rest.linkPreview
  const { linkPreview } = post
  const permalink = linkPreview?.permalink
  const lines = post.text.split('\n')
  if (!permalink || lines[lines.length - 1]?.trim() !== permalink) return rest
  return { ...rest, text: lines.slice(0, -1).join('\n').trimEnd() }
}

function AttachmentNote({ post }: { readonly post: PostView }) {
  const media = post.media ?? []
  let note: { icon: typeof faImage; label: string } | undefined
  if (media.some(item => item.kind === 'video')) note = { icon: faVideo, label: 'Video' }
  else if (media.length > 0) {
    note = { icon: faImage, label: media.length === 1 ? 'Photo' : `${media.length} photos` }
  } else if (post.linkPreview) note = { icon: faLink, label: post.linkPreview.title }
  if (!note) return null
  return (
    <p className={styles.attachment}>
      <FontAwesomeIcon icon={note.icon} aria-hidden="true" />
      <span className={styles.attachmentLabel}>{note.label}</span>
    </p>
  )
}

interface ExcerptPostProps {
  readonly post: PostView
  readonly onOpenPost: (post: PostView) => void
  readonly onOpenAuthor: (post: PostView) => void
}

const ExcerptPost = memo(function ExcerptPost(props: ExcerptPostProps) {
  const { post, onOpenPost, onOpenAuthor } = props
  return (
    <div className={styles.fade}>
      <PostCard
        post={toExcerpt(post)}
        readOnly
        onOpen={() => onOpenPost(post)}
        onOpenProfile={() => onOpenAuthor(post)}
      />
      <AttachmentNote post={post} />
    </div>
  )
})

export interface SocialStreamViewProps extends PortalModuleProps {
  readonly store: Coalescer<PostView>
}

export const SocialStreamView = memo(function SocialStreamView(props: SocialStreamViewProps) {
  const { moduleId, trackClick, store } = props
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const hold = useHoldHandlers(store, snapshot.slots)
  const setPaused = useSharedPause(store)
  const navigate = useNavigate()

  const openPost = useCallback((post: PostView) => {
    trackClick({ contentId: post.id })
    void navigate(socialPostPath(post.id, post.author.handle))
  }, [navigate, trackClick])
  const openAuthor = useCallback((post: PostView) => {
    trackClick({ contentId: post.author.id })
    void navigate(socialProfilePath(post.author.handle))
  }, [navigate, trackClick])

  const positions = Array.from({ length: EXCERPT_SIZE }, (_, index) => snapshot.slots[index])

  return (
    <ModuleFrame
      moduleId={moduleId}
      title={SOCIAL_STREAM_TITLE}
      status={excerptStatus(snapshot)}
      announce={{ arrivals: snapshot.arrivals, noun: POST_NOUN }}
    >
      <SocialBrandScope>
        <div className={styles.panel}>
          <div className={styles.toolbar}>
            <span className={styles.brand}>
              <FontAwesomeIcon icon={faHeartPulse} aria-hidden="true" className={styles.mark} />
              Pulse
            </span>
            <PauseButton paused={snapshot.paused} onToggle={setPaused} />
          </div>
          <div
            {...hold}
            className={styles.region}
            role="group"
            aria-label="Latest posts"
            tabIndex={-1}
            aria-live="off"
            data-testid="social-excerpt"
          >
            <ul className={styles.list} role="list">
              {positions.map((post, index) => (
                <li
                  key={post ? post.id : `empty-${index}`}
                  className={styles.slot}
                  aria-hidden={post ? undefined : true}
                >
                  {post && (
                    <ExcerptPost post={post} onOpenPost={openPost} onOpenAuthor={openAuthor} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </SocialBrandScope>
    </ModuleFrame>
  )
})

export function SocialStreamModule(props: PortalModuleProps) {
  const store = useSocialExcerptStore()
  return (
    <>
      <SocialStreamFeed store={store} />
      <SocialStreamView {...props} store={store} />
    </>
  )
}
