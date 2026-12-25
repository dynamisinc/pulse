/**
 * features/social/hooks/useComposePost.ts
 * ---------------------------------------------------------------------------
 * The compose-post state machine behind the inline `<Composer>` AND the thread's
 * `<ReplyComposer>` (feature: posts, story 01 "Post composition"; SOC-001,
 * D1-R5 — and demo-polish F4, story 13 "Threads and composer"). Participant world
 * (Pulse Social skin) — pure hook + pure helpers, no UI, no COBRA.
 *
 * WHAT THIS OWNS
 *  - Draft state: `text` and the ATTACH TRAY (`attachments`: up to 4 images OR 1
 *    video, each uploading / ready / failed, each with its own alt text).
 *  - Derived counter state for the D1-R5 depleting ring: `length`, `remaining`,
 *    `showCount` (count text appears at ≤20 remaining), `isLow` (amber near the
 *    limit), `isOverLimit` (publish blocked).
 *  - Parsed `#hashtags` / `@mentions` for the model/telemetry (SOC-001).
 *  - `publish()`, the single sanctioned publish path (below).
 *
 * THE ATTACH TRAY (demo-polish F4). Picking files validates the whole batch up
 * front (`validateMediaFile`'s size/MIME messages, which carry the "MP4 (H.264)"
 * hint, plus the count rules below) and rejects the BATCH on the first failure, so
 * a partial, surprising attach never happens. Accepted files upload IMMEDIATELY and
 * in parallel through `@/core/media`'s `uploadPickedMedia` (image: size read +
 * upload; video: poster first, then the video) — each with its own
 * `AbortController`, progress fraction and cancel. (`useMediaUpload` is the
 * single-slot React wrapper over that same function; it aborts the first upload
 * when a second starts, so a four-image tray cannot be built on it — the tray owns
 * one controller per item instead.) The rules:
 *   - at most 4 images OR exactly 1 video, never mixed (clear in-fiction messages);
 *   - every item needs a NON-EMPTY alt text (NFR-001) — measured AFTER
 *     sanitization, so an alt of only markup counts as empty;
 *   - Post stays disabled while any item is uploading, failed, or missing its alt;
 *     a failed item must be removed (a photo is never silently dropped from a post).
 * A media-only post (no text) is allowed once everything is ready.
 *
 * `publish()`, behind the ONE `USE_MOCK_DATA` flip point (`@/core/config/mockData`):
 *   - MOCK: `createPost` — the one place the mock sanitizes and emits the `'post'`
 *     (or, with `parentPostId`, `'reply'`) telemetry event — then appends the post
 *     to `postStore` (the mock backend: it links a reply to its parent and bumps
 *     the parent's reply count, so the thread shows it) and registers a top-level
 *     post as the viewer's own.
 *   - LIVE: AWAITS `livePostActions.publishPost` (`POST /api/posts`); on success the
 *     201 body is narrowed to a participant-safe view (`narrowCreatedPost` — the
 *     union also admits the staff provenance shape) and registered as the viewer's
 *     own. No frontend telemetry: the server emits `post`/`reply` (§1.8).
 *   Either way, on success `onPosted(view)` fires with the participant-safe view
 *   (also in LIVE mode — it used to be mock-only) and the draft clears.
 *
 * A KEPT DRAFT (`keepDraft`, the Home composer). Leaving Social (`/alerts`, another
 * channel) unmounts the composer, so its TEXT is mirrored in `homeDraftStore` (memory
 * only, keyed by the whole identity, cleared on every sign-out and sign-in) and
 * restored on remount. Attachments are not kept. A publish still in flight is
 * recorded there too: a composer mounting meanwhile starts locked and unlocks when
 * it settles, so one draft cannot be sent twice across a remount. If it fails, that
 * composer shows the same banner until an edit or a new publish. A kept-draft publish
 * also has a deadline ({@link HOME_PUBLISH_TIMEOUT_MS}), so a hung request cannot
 * hold the lock until sign-out; reaching it counts as 'unconfirmed'.
 *
 * A FAILED PUBLISH KEEPS THE DRAFT. `publishPost` rejections are no longer
 * swallowed: the text and the tray stay exactly as they were and `publishError`
 * carries an in-fiction message. What the UI may OFFER depends on what the failure
 * proves (`publishErrorKind`, from {@link classifyPublishFailure}):
 *   - 'failed'      the request failed in a way that NORMALLY means nothing was
 *                   created (network down, most 5xx, 408/429): offer RETRY - calling
 *                   `publish()` again re-sends the same draft. Not a guarantee: a
 *                   network drop or a 5xx can still have landed after the server
 *                   committed, and there is no idempotency key yet (a filed follow-up),
 *                   so Retry is a deliberate author action, never automatic;
 *   - 'refused'     the server answered 4xx (400/403/409: lifecycle gate, read-only,
 *                   media not yours, ...): the same draft would be refused again, so NO
 *                   Retry; the message says so and editing the draft clears it;
 *   - 'unconfirmed' the post may ALREADY exist: the server answered 2xx but the body
 *                   could not be read (a plain `Error`, or an axios failure that
 *                   carries a 2xx response), or a 504 gateway timeout (the origin may
 *                   have committed). With no idempotency key a Retry could double-post
 *                   - NO Retry; the author checks the feed (and may press Post
 *                   deliberately).
 * While a publish is in flight the form locks (`isPublishing`), so nothing typed
 * after pressing Post can be cleared by the success.
 *
 * A 201 THAT OUTLIVES THE SESSION has no effect. `publish()` captures the own-post
 * store's generation when it starts; `core/auth/endSession` bumps it (`reset()`), so a
 * response that lands after sign-out neither refills the store the next sign-in reads
 * nor calls the host's `onPosted`.
 *
 * CONTENT SECURITY (NFR-004). The body and every alt go through `sanitizeText`
 * before they leave the hook (the server sanitizes again — it is the authoritative
 * boundary; this is defence in depth and keeps `canPublish` honest about what would
 * actually be sent). Files are validated before upload.
 *
 * TWO-WORLDS / ISOLATION
 *  - `exerciseId`/`timeZone` come from `useExerciseContext()` and are used ONLY to
 *    STAMP the created post + its telemetry envelope — never as a fetch scoping
 *    param (COR-001/XC-002). `livePostActions.publishPost` and `core/media` drop /
 *    never send `exerciseId` — the server stamps scope from the session.
 *  - `authorPersonaId`/`actingHumanId` come from `useSession()` (COR-018). If the
 *    session has no bound persona there is no identity to post as, so `canPost` is
 *    false and `publish()` is a no-op.
 *  - Observer/read-only (COR-015/D1-011): `isReadOnly` is surfaced so the composers
 *    render NOTHING at all (absent, not disabled). `publish()` hard-guards on it too.
 *
 * SCENARIO TIME (COR-053): `scenarioTime` is `scenarioNow().toISOString()` from
 * `@/core/clock` — never wall-clock (`new Date()`/`Date.now()` are lint-banned on
 * this path).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { isAxiosError } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { useSession } from '@/core/auth'
import { scenarioNow } from '@/core/clock'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  MEDIA_ERROR_TEXT,
  MediaUploadError,
  isAbortError,
  uploadPickedMedia,
  validateMediaFile,
} from '@/core/media'
import type { MediaAssetView, MediaKind } from '@/core/media'
import {
  createPost,
  toParticipantView,
  type CreatePostInput,
  type CreatePostMedia,
  type ParticipantPostView,
} from '@/features/social'
import { homeDraftStore, type HomeDraftOutcome } from '../services/homeDraftStore'
import { publishPost } from '../services/livePostActions'
import { postStore } from '../services/postStore'
import { narrowCreatedPost, ownPostStore } from '../services/ownPostStore'
import { sanitizeText } from '../services/sanitize'
import {
  EXERCISE_ENDED_WRITE_MESSAGE,
  isEndedRefusal,
  useCanWrite,
  useExerciseEndedFlag,
} from '@/features/participant-shell/writeGate'

/** Default per-exercise character limit (SOC-001); overridable via a prop. */
export const DEFAULT_CHAR_LIMIT = 280

/** Remaining-character threshold at/under which the count text becomes visible
 * and the ring enters its amber "low" state (D1-R5). */
export const COUNT_VISIBLE_THRESHOLD = 20

/** Max images per post (SOC-001: "0–4 images OR 1 video"). */
export const MAX_IMAGES = 4

/** Max videos per post. */
export const MAX_VIDEOS = 1

/** Longest accepted alt text (the server accepts 1..1000 after sanitization). */
export const ALT_MAX_LENGTH = 1000

/** In-fiction wording for the tray's count rules (never engineering vocabulary). */
export const MEDIA_MIXED_MESSAGE = 'Attach up to 4 photos or 1 video, not both.'
export const MEDIA_TOO_MANY_IMAGES_MESSAGE = `You can attach up to ${MAX_IMAGES} photos.`
export const MEDIA_TOO_MANY_VIDEOS_MESSAGE = 'You can attach only 1 video.'

/** Shown WITH Retry when the request normally created nothing (network down, 5xx). */
export function publishFailedMessage(isReply: boolean): string {
  return `Your ${isReply ? 'reply' : 'post'} couldn't be sent. Check your connection and try again.`
}

/** Shown WITH Retry when the server asked the client to slow down (429). */
export function publishRateLimitedMessage(isReply: boolean): string {
  return `Too many ${isReply ? 'replies' : 'posts'} right now. Wait a moment, then try again.`
}

/**
 * Shown WITHOUT Retry when the server refused the request (4xx): a Retry of the same
 * draft would be refused again. Deliberately says nothing about why — the cause can
 * be exercise control (not open yet, paused), read-only, or an attachment that is not
 * yours — and none of that belongs in the fiction.
 */
export function publishRefusedMessage(isReply: boolean): string {
  return `Your ${isReply ? 'reply' : 'post'} wasn't accepted right now. ` +
    'Change it if you like, then try posting again.'
}

/**
 * Shown WITHOUT Retry when the post may already exist (an unreadable 2xx, a 504): the
 * author checks the feed before posting again.
 */
export function publishUnconfirmedMessage(isReply: boolean): string {
  return `We couldn't confirm your ${isReply ? 'reply' : 'post'} went out. ` +
    'Check the feed before you try again.'
}

/** What a failed publish proves, hence what the UI may offer (see the module header). */
export type PublishErrorKind = 'failed' | 'refused' | 'unconfirmed'

/** A classified publish failure: the kind and its in-fiction message. */
export interface PublishFailure {
  readonly kind: PublishErrorKind
  readonly message: string
}

/**
 * Classifies a `publishPost` rejection (see the module header for what each kind
 * proves and offers):
 *  - not an axios failure (`publishPost` throws a plain `Error` for a 2xx body it
 *    could not parse), an axios failure carrying a 2xx response, or a 504 gateway
 *    timeout -> 'unconfirmed' (no Retry: the post may exist);
 *  - 429 -> 'failed' with the rate-limit wording; no response (network, timeout),
 *    408 and the other 5xx -> 'failed' (Retry offered);
 *  - any other 4xx -> 'refused' (no Retry).
 */
export function classifyPublishFailure(
  failure: unknown,
  isReply: boolean,
  ended = false,
): PublishFailure {
  const unconfirmed: PublishFailure = {
    kind: 'unconfirmed',
    message: publishUnconfirmedMessage(isReply),
  }
  if (!isAxiosError(failure)) return unconfirmed

  const status = failure.response?.status
  // A 2xx the client could not use, or a gateway timeout: the origin may have committed.
  if (status !== undefined && ((status >= 200 && status < 300) || status === 504)) {
    return unconfirmed
  }
  // A composer that was open at EndEx: the gate 403s every write. Say why (no Retry).
  if (isEndedRefusal(failure, ended)) {
    return { kind: 'refused', message: EXERCISE_ENDED_WRITE_MESSAGE }
  }
  if (status === 429) {
    return { kind: 'failed', message: publishRateLimitedMessage(isReply) }
  }
  // 408 (request timeout) is a retryable transport failure, not a refusal.
  if (status !== undefined && status !== 408 && status >= 400 && status < 500) {
    return { kind: 'refused', message: publishRefusedMessage(isReply) }
  }
  return { kind: 'failed', message: publishFailedMessage(isReply) }
}

/**
 * Parses distinct `#hashtags` from free text (deduped, order-preserved, the
 * leading `#` stripped). ASCII word chars only — S2 captures them for the
 * model/telemetry; it does not navigate/link them (SOC-001).
 */
export function parseHashtags(text: string): string[] {
  return dedupe(matchAll(text, /#(\w+)/g))
}

/**
 * Parses distinct `@mentions` from free text (deduped, order-preserved, the
 * leading `@` stripped). Same S2 caveat as {@link parseHashtags}.
 */
export function parseMentions(text: string): string[] {
  return dedupe(matchAll(text, /@(\w+)/g))
}

function matchAll(text: string, re: RegExp): string[] {
  const out: string[] = []
  for (const match of text.matchAll(re)) {
    if (match[1]) out.push(match[1])
  }
  return out
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)]
}

// -----------------------------------------------------------------------------
// The attach tray
// -----------------------------------------------------------------------------

/** Where one tray item is in its life. */
export type AttachmentStatus = 'uploading' | 'ready' | 'failed'

/** One picked file in the attach tray. */
export interface ComposerAttachment {
  /** Local, tray-unique key (stable across renders; NOT the server's asset id). */
  readonly key: string
  readonly file: File
  readonly kind: MediaKind
  readonly status: AttachmentStatus
  /** Upload progress as a fraction in [0, 1] (1 once `ready`). */
  readonly progress: number
  /** The author-entered description (required before the post can go out). */
  readonly alt: string
  /** In-fiction failure text, set only when `status === 'failed'`. */
  readonly error?: string
  /** The uploaded asset, set once `status === 'ready'`. */
  readonly asset?: MediaAssetView
}

/** Outcome of validating a picked batch against the media rules. */
export type AttachBatchResult =
  | { readonly ok: true; readonly kinds: readonly MediaKind[] }
  | { readonly ok: false; readonly error: string }

/**
 * Validates a batch of newly picked files against the media rules (NFR-004), given
 * the kinds already in the tray. Rejects the WHOLE batch on the first failure:
 * a file that fails `validateMediaFile` (type / size / empty — the message names
 * the file), then the count rules (mixed image + video; more than 1 video; more
 * than 4 images).
 *
 * @param files         the newly picked files
 * @param existingKinds the kinds of the items already in the tray
 */
export function validateAttachBatch(
  files: readonly File[],
  existingKinds: readonly MediaKind[],
): AttachBatchResult {
  const kinds: MediaKind[] = []
  for (const file of files) {
    const check = validateMediaFile(file)
    if (!check.ok) return { ok: false, error: `${file.name}: ${check.error}` }
    kinds.push(check.kind)
  }

  const all = [...existingKinds, ...kinds]
  const images = all.filter(kind => kind === 'image').length
  const videos = all.length - images
  if (images > 0 && videos > 0) return { ok: false, error: MEDIA_MIXED_MESSAGE }
  if (videos > MAX_VIDEOS) return { ok: false, error: MEDIA_TOO_MANY_VIDEOS_MESSAGE }
  if (images > MAX_IMAGES) return { ok: false, error: MEDIA_TOO_MANY_IMAGES_MESSAGE }
  return { ok: true, kinds }
}

/** The alt text that would actually be sent: sanitized, trimmed, bounded. */
export function effectiveAlt(alt: string): string {
  return sanitizeText(alt).trim().slice(0, ALT_MAX_LENGTH)
}

/**
 * Builds the request's `media[]` from the tray, or `undefined` when the tray is
 * not ready to send (an item is still uploading, failed, or has no usable alt).
 * An empty tray yields `[]`.
 */
export function toCreatePostMedia(
  items: readonly ComposerAttachment[],
): CreatePostMedia[] | undefined {
  const media: CreatePostMedia[] = []
  for (const item of items) {
    const alt = effectiveAlt(item.alt)
    if (item.status !== 'ready' || item.asset === undefined || alt.length === 0) return undefined
    media.push({ mediaId: item.asset.id, alt })
  }
  return media
}

/** The user-facing text for a failed upload (never a raw error message). */
function uploadFailureMessage(error: unknown): string {
  return error instanceof MediaUploadError ? error.message : MEDIA_ERROR_TEXT.failed
}

// -----------------------------------------------------------------------------
// The hook
// -----------------------------------------------------------------------------

/** Options for {@link useComposePost}. */
export interface UseComposePostOptions {
  /** Per-exercise character limit; defaults to {@link DEFAULT_CHAR_LIMIT}. */
  readonly charLimit?: number
  /**
   * Makes every post this composer publishes a REPLY to this post (an opaque id).
   * Omitted for the top-level composer.
   */
  readonly parentPostId?: string
  /**
   * Called with the participant-safe view of the created post after a successful
   * publish — in live mode too. The composer never touches the feed itself; the
   * host reacts (a modal closes, a thread appends the reply).
   */
  readonly onPosted?: (view: ParticipantPostView) => void
  /**
   * The draft's starting text (channels-foundation 21: compose-with-link pre-fills an in-sim
   * permalink). Read once, on mount; the draft is the author's after that. Default empty.
   */
  readonly initialText?: string
  /** Keep the draft's text across remounts (the Home composer). Default off. */
  readonly keepDraft?: boolean
}

/** The full compose surface the composers bind to. */
export interface UseComposePostResult {
  readonly text: string
  readonly setText: (value: string) => void
  /** The attach tray, in pick order. */
  readonly attachments: readonly ComposerAttachment[]
  /** Validates the batch, then adds + uploads the files. Sets `mediaError` on rejection. */
  readonly attachFiles: (files: readonly File[]) => void
  /** Aborts an in-flight upload and drops its item. */
  readonly cancelAttachment: (key: string) => void
  /** Drops an item (aborting its upload if it is still running). */
  readonly removeAttachment: (key: string) => void
  /** Sets one item's description. */
  readonly setAttachmentAlt: (key: string, alt: string) => void
  /** The reason the last pick was refused, or `undefined`. */
  readonly mediaError: string | undefined
  /** True while any tray item is still uploading. */
  readonly isUploading: boolean
  /** True while a publish request is in flight (the form is locked). */
  readonly isPublishing: boolean
  /** In-fiction reason the last publish failed, or `undefined`. */
  readonly publishError: string | undefined
  /**
   * Set when the last publish failed with attachments this composer does not hold (it
   * was sent from an earlier mount), to how it failed. Lasts until the next publish.
   */
  readonly lostAttachments: PublishErrorKind | undefined
  /**
   * What the last failure proves (see the module header): only 'failed' may offer
   * Retry (`publish()` again); 'refused' and 'unconfirmed' must not, or a Retry could
   * be refused again / double-post. `undefined` when there is no error.
   */
  readonly publishErrorKind: PublishErrorKind | undefined
  /** True from a successful publish until the next edit (drives the SR "posted" notice). */
  readonly posted: boolean
  readonly hashtags: readonly string[]
  readonly mentions: readonly string[]
  readonly charLimit: number
  /** Code-point length of the current text (emoji-aware). */
  readonly length: number
  /** `charLimit - length` — negative when over the limit. */
  readonly remaining: number
  /** True once `remaining` ≤ {@link COUNT_VISIBLE_THRESHOLD} (count text shows). */
  readonly showCount: boolean
  /** Amber "near the limit" state (not yet over). */
  readonly isLow: boolean
  /** Text is longer than the limit — publish is blocked. */
  readonly isOverLimit: boolean
  /** The session has a persona to post as (else publish is unavailable). */
  readonly canPost: boolean
  /** Whether the composer must not render at all (observer mode, COR-015). */
  readonly isReadOnly: boolean
  /** The exercise has ended: nothing can be sent. An already-open draft stays readable. */
  readonly isEnded: boolean
  /**
   * The composer should not render: ended AND there was no draft when it ended. A draft that
   * is open at EndEx stays mounted (readable and copyable, submit and media off) so nothing is
   * lost silently and focus is not dropped.
   */
  readonly hiddenByEnd: boolean
  /** All conditions met to publish (content, ready tray with alts, within limit, canPost). */
  readonly canPublish: boolean
  /** Why Post is disabled for a MEDIA reason the author can fix, or `undefined`. */
  readonly mediaBlockReason: string | undefined
  /** Publishes the draft. A no-op unless `canPublish`. Calling it again after a failure = Retry. */
  readonly publish: () => void
}

/**
 * The deadline for a kept-draft publish: just past the 230 s the gateway can hold a
 * request, so the gateway's own answer still wins when it comes.
 */
export const HOME_PUBLISH_TIMEOUT_MS = 240_000

/** Our own deadline passed: the request went out, so the post may exist. */
function isDeadlineFailure(failure: unknown): boolean {
  return isAxiosError(failure) && failure.response === undefined
    && (failure.code === 'ECONNABORTED' || failure.code === 'ETIMEDOUT')
}

/** Monotonic local key source for tray items. */
let attachmentSeq = 0

/**
 * The composer's state + publish machine. See the module header for the full
 * contract; `<Composer>` and `<ReplyComposer>` are its intended consumers.
 */
export function useComposePost(options: UseComposePostOptions = {}): UseComposePostResult {
  const {
    charLimit = DEFAULT_CHAR_LIMIT, parentPostId, onPosted, initialText = '', keepDraft = false,
  } = options
  const { exerciseId, timeZone } = useExerciseContext()
  const session = useSession()
  // Read-only session OR exercise ended: every write is off (personal READ views are unaffected).
  const canWrite = useCanWrite()
  const ended = useExerciseEndedFlag()
  const endedRef = useRef(ended)
  useEffect(() => {
    endedRef.current = ended
  }, [ended])

  // The kept draft's owner: none without `keepDraft` or a persona.
  const { personaId: ownPersonaId, accountId, actingHumanId } = session
  const draftOwner = useMemo(
    () => (keepDraft && ownPersonaId !== undefined
      ? { exerciseId, personaId: ownPersonaId, accountId, actingHumanId }
      : undefined),
    [keepDraft, exerciseId, ownPersonaId, accountId, actingHumanId],
  )

  const [text, setTextState] = useState(
    () => (draftOwner === undefined ? undefined : homeDraftStore.get(draftOwner)) ?? initialText,
  )
  const [items, setItems] = useState<readonly ComposerAttachment[]>([])
  const [mediaError, setMediaError] = useState<string | undefined>(undefined)
  const [isSending, setIsPublishing] = useState(false)
  // A publish this owner started from an earlier mount of the composer.
  const subscribeStore = useCallback(
    (onChange: () => void) => (draftOwner === undefined
      ? () => {}
      : homeDraftStore.subscribe(draftOwner, onChange)),
    [draftOwner],
  )
  const ownerPublishing = useSyncExternalStore(
    subscribeStore,
    () => draftOwner !== undefined && homeDraftStore.isPublishing(draftOwner),
  )
  const isPublishing = isSending || ownerPublishing
  const keptOutcome = useSyncExternalStore(
    subscribeStore,
    () => (draftOwner === undefined ? undefined : homeDraftStore.getOutcome(draftOwner)),
  )
  // A publish from before this mount may use up the restored draft, even before this
  // composer has subscribed: React re-reads the count once it has.
  const postedCount = useSyncExternalStore(
    subscribeStore,
    () => (draftOwner === undefined ? 0 : homeDraftStore.postedCount(draftOwner)),
  )
  const keptLost = useSyncExternalStore(
    subscribeStore,
    () => (draftOwner === undefined ? undefined : homeDraftStore.getLostAttachments(draftOwner)),
  )
  // Once this composer has sent something, its own tray is what it holds.
  const [hasSent, setHasSent] = useState(false)
  const [seenPostedCount, setSeenPostedCount] = useState(postedCount)
  if (postedCount !== seenPostedCount) {
    setSeenPostedCount(postedCount)
    // Defensive: anything typed since the post landed is in the store, so leave it.
    if (draftOwner !== undefined && homeDraftStore.get(draftOwner) === undefined) setTextState('')
  }
  const [publishFailure, setPublishFailure] = useState<PublishFailure | undefined>(undefined)
  const [posted, setPosted] = useState(false)

  // The tray is mirrored in a ref so a batch pick and the async upload callbacks
  // always see the current items (no stale closure), and in state so it renders.
  const itemsRef = useRef<readonly ComposerAttachment[]>([])
  const controllersRef = useRef(new Map<string, AbortController>())
  const mountedRef = useRef(true)
  const publishingRef = useRef(false)
  const onPostedRef = useRef(onPosted)

  useEffect(() => {
    onPostedRef.current = onPosted
  }, [onPosted])

  useEffect(() => {
    mountedRef.current = true
    const controllers = controllersRef.current
    return () => {
      mountedRef.current = false
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
    }
  }, [])

  const commit = useCallback((next: readonly ComposerAttachment[]) => {
    itemsRef.current = next
    if (mountedRef.current) setItems(next)
  }, [])

  const patchItem = useCallback((key: string, patch: Partial<ComposerAttachment>) => {
    if (!itemsRef.current.some(item => item.key === key)) return
    commit(itemsRef.current.map(item => (item.key === key ? { ...item, ...patch } : item)))
  }, [commit])

  const hashtags = useMemo(() => parseHashtags(text), [text])
  const mentions = useMemo(() => parseMentions(text), [text])

  // Code-point length so a multi-byte emoji counts as one character (X-style).
  const length = useMemo(() => [...text].length, [text])
  const remaining = charLimit - length
  const isOverLimit = remaining < 0
  const showCount = remaining <= COUNT_VISIBLE_THRESHOLD
  const isLow = showCount && !isOverLimit

  const isReadOnly = session.isReadOnly
  const hasDraft = text.trim().length > 0 || items.length > 0
  // Latch, at the moment `ended` turns true, whether a draft was open (adjusted during render,
  // not in an effect, so it never paints a frame with the draft gone).
  const [endedSeen, setEndedSeen] = useState(false)
  const [keptAtEnd, setKeptAtEnd] = useState(false)
  if (ended !== endedSeen) {
    setEndedSeen(ended)
    setKeptAtEnd(ended && hasDraft)
  }
  const hiddenByEnd = ended && !keptAtEnd
  const canPost = session.personaId !== undefined

  // "Has content" is judged on what would be SENT: text that is only markup
  // sanitizes to nothing and must not count as a post.
  const hasText = useMemo(() => sanitizeText(text).trim().length > 0, [text])
  const mediaReady = useMemo(() => toCreatePostMedia(items) !== undefined, [items])
  const isUploading = items.some(item => item.status === 'uploading')
  const hasMedia = items.length > 0
  const canPublish =
    (hasText || hasMedia) && mediaReady && !isOverLimit && canPost && canWrite && !isPublishing

  const mediaBlockReason = useMemo((): string | undefined => {
    if (items.some(item => item.status === 'failed')) {
      return 'Remove the attachment that failed to upload before posting.'
    }
    if (items.some(item => item.status === 'uploading')) {
      return 'Waiting for your uploads to finish.'
    }
    if (items.some(item => effectiveAlt(item.alt).length === 0)) {
      return 'Add a description to every photo or video before posting.'
    }
    return undefined
  }, [items])

  /** Any edit to the draft clears the last outcome (failure banner, "posted" notice). */
  const noteEdit = useCallback(() => {
    setPublishFailure(undefined)
    setPosted(false)
    if (draftOwner !== undefined) homeDraftStore.clearOutcome(draftOwner)
  }, [draftOwner])

  const setText = useCallback((value: string) => {
    setTextState(value)
    if (draftOwner !== undefined) homeDraftStore.set(draftOwner, value)
    noteEdit()
  }, [draftOwner, noteEdit])

  const startUpload = useCallback((item: ComposerAttachment) => {
    const controller = new AbortController()
    controllersRef.current.set(item.key, controller)

    uploadPickedMedia(item.file, {
      signal: controller.signal,
      onProgress: fraction => patchItem(item.key, { progress: fraction }),
    })
      .then(asset => {
        patchItem(item.key, { status: 'ready', progress: 1, asset })
      })
      .catch((failure: unknown) => {
        // A cancel/remove already dropped the item; nothing to report.
        if (isAbortError(failure)) return
        const endedRefusal =
          endedRef.current && failure instanceof MediaUploadError && failure.status === 403
        patchItem(item.key, {
          status: 'failed',
          error: endedRefusal ? EXERCISE_ENDED_WRITE_MESSAGE : uploadFailureMessage(failure),
        })
      })
      .finally(() => {
        controllersRef.current.delete(item.key)
      })
  }, [patchItem])

  const attachFiles = useCallback((files: readonly File[]) => {
    if (files.length === 0) return
    const result = validateAttachBatch(files, itemsRef.current.map(item => item.kind))
    if (!result.ok) {
      setMediaError(result.error)
      return
    }
    setMediaError(undefined)
    noteEdit()

    const added: ComposerAttachment[] = files.map((file, index) => {
      attachmentSeq += 1
      return {
        key: `attachment-${attachmentSeq}`,
        file,
        kind: result.kinds[index] ?? 'image',
        status: 'uploading',
        progress: 0,
        alt: '',
      }
    })
    commit([...itemsRef.current, ...added])
    for (const item of added) startUpload(item)
  }, [commit, noteEdit, startUpload])

  const removeAttachment = useCallback((key: string) => {
    controllersRef.current.get(key)?.abort()
    controllersRef.current.delete(key)
    commit(itemsRef.current.filter(item => item.key !== key))
    setMediaError(undefined)
    noteEdit()
  }, [commit, noteEdit])

  const setAttachmentAlt = useCallback((key: string, alt: string) => {
    patchItem(key, { alt })
    noteEdit()
  }, [patchItem, noteEdit])

  const publish = useCallback(() => {
    // Re-derive every guard locally rather than trusting a stale `canPublish`
    // closure, and narrow `personaId` to a string (no non-null assertion).
    const personaId = session.personaId
    if (!canWrite || personaId === undefined) return
    if (publishingRef.current) return
    if (draftOwner !== undefined && homeDraftStore.isPublishing(draftOwner)) return
    if ([...text].length > charLimit) return

    const body = sanitizeText(text).trim()
    const media = toCreatePostMedia(itemsRef.current)
    if (media === undefined) return
    if (body.length === 0 && media.length === 0) return

    const isReply = parentPostId !== undefined
    // The own-post store's generation at the moment of pressing Post: a sign-out
    // while this is in flight bumps it, and the late result is then discarded.
    const generation = ownPostStore.getGeneration()
    const input: CreatePostInput = {
      exerciseId,
      timeZone,
      scenarioTime: scenarioNow().toISOString(),
      authorPersonaId: personaId,
      actingHumanId: session.actingHumanId,
      text: body,
      ...(media.length > 0 ? { media } : {}),
      ...(parentPostId !== undefined ? { parentPostId } : {}),
      origin: 'participant',
    }

    const finish = (view: ParticipantPostView) => {
      // The session ended while this was in flight: it belongs to nobody now.
      if (generation !== ownPostStore.getGeneration()) return
      // A top-level post is the viewer's own (merged at the top of the feed, its
      // echo kept off the pill). A reply is not a feed item: the thread appends it.
      if (!isReply) ownPostStore.add(view, generation)
      // Before the mounted check: a post that lands late still uses up its draft.
      if (draftOwner !== undefined) homeDraftStore.clearPosted(draftOwner, text)
      onPostedRef.current?.(view)
      if (!mountedRef.current) return
      setTextState('')
      commit([])
      setMediaError(undefined)
      setPublishFailure(undefined)
      setPosted(true)
    }

    if (USE_MOCK_DATA) {
      try {
        const post = createPost(input)
        // Register BEFORE appending so the mock stream's synchronous echo of this
        // post is already known to be the viewer's own (the live echo can beat the
        // 201, which `<Feed>` handles by discarding from the pill's buffer).
        if (!isReply) ownPostStore.add(toParticipantView(post), generation)
        // The mock backend: `appendPost` links a reply to its parent (resolving
        // `inReplyTo`) and bumps the parent's reply count, so read the stored form.
        postStore.appendPost(post)
        const stored = postStore.getPosts().find(candidate => candidate.id === post.id) ?? post
        finish(toParticipantView(stored))
      } catch {
        // Only a mock-mode media rejection (unknown id / no alt) can throw here; the
        // same draft would throw again, so it is a refusal, not a Retry.
        setPublishFailure({ kind: 'refused', message: publishRefusedMessage(isReply) })
      }
      return
    }

    publishingRef.current = true
    const endPublish = draftOwner === undefined
      ? undefined
      : homeDraftStore.beginPublish(draftOwner)
    setIsPublishing(true)
    setHasSent(true)
    setPublishFailure(undefined)
    let failed: HomeDraftOutcome | undefined
    const request = draftOwner === undefined
      ? publishPost(input)
      : publishPost(input, { timeoutMs: HOME_PUBLISH_TIMEOUT_MS })
    request
      .then(created => {
        finish(narrowCreatedPost(created))
      })
      .catch((failure: unknown) => {
        const outcome: PublishFailure = draftOwner !== undefined && isDeadlineFailure(failure)
          ? { kind: 'unconfirmed', message: publishUnconfirmedMessage(isReply) }
          : classifyPublishFailure(failure, isReply, endedRef.current)
        // Kept even if this composer is gone: the next one must say so too.
        failed = { ...outcome, hadMedia: media.length > 0 }
        // The draft is untouched: this is what makes Retry safe and lossless.
        if (mountedRef.current) setPublishFailure(outcome)
      })
      .finally(() => {
        publishingRef.current = false
        endPublish?.(failed)
        if (mountedRef.current) setIsPublishing(false)
      })
  }, [
    exerciseId,
    timeZone,
    session.personaId,
    session.actingHumanId,
    canWrite,
    text,
    charLimit,
    parentPostId,
    commit,
    draftOwner,
  ])

  return {
    text,
    setText,
    attachments: items,
    attachFiles,
    cancelAttachment: removeAttachment,
    removeAttachment,
    setAttachmentAlt,
    mediaError,
    isUploading,
    isPublishing,
    publishError: publishFailure?.message ?? keptOutcome?.message,
    publishErrorKind: publishFailure?.kind ?? keptOutcome?.kind,
    lostAttachments: hasSent ? undefined : keptLost,
    posted,
    hashtags,
    mentions,
    charLimit,
    length,
    remaining,
    showCount,
    isLow,
    isOverLimit,
    canPost,
    isReadOnly,
    isEnded: ended,
    hiddenByEnd,
    canPublish,
    mediaBlockReason,
    publish,
  }
}
