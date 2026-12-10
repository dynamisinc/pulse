/**
 * features/controller/content/article/MediaInserter.tsx
 * ---------------------------------------------------------------------------
 * Hero and inline-figure media for an article (news-network story 17; AC "Media insertion",
 * NWS-010, NFR-001, NFR-004). STAFF world (COBRA), FontAwesome, MUI 9 `sx`.
 *
 * REUSES the console's existing media machinery and builds no uploader of its own:
 *   - upload:  `core/media`'s `useMediaUpload` (MIME / size validation, the malware-scanned upload
 *              path, a video's poster flow), the same client the persona composer uses;
 *   - library: `features/controller/media`'s `MediaLibraryPicker` (single select here).
 * Neither request carries an exercise id (the server scopes it from the session, XC-001).
 *
 * ALT FIRST. The server refuses EVERY create and update while any media entry lacks alt text, so an
 * uploaded or picked asset is only PENDING in this component, with a required alt field and an Add
 * action (Enter adds). Nothing reaches the draft (`media[]`, `heroMediaId`, the body figure) until
 * it has alt text; Discard drops it. Readiness (`articleModel`) stays as the second gate, and an
 * existing entry whose alt is emptied (it can also arrive that way from loaded data) shows a
 * "will not save" warning tied to its field.
 *
 * WHAT IT WRITES (the write body's own fields, which the article descriptor validates):
 *   hero    `heroMediaId` = the asset id AND one `media[]` entry `{ mediaId, role: 'hero', alt }`
 *           (the server refuses a role-only hero, more than one hero, and a hero with no entry);
 *   inline  one `media[]` entry `{ mediaId, role: 'inline', alt }` per figure, and a
 *           `<figure data-media-id><figcaption></figcaption></figure>` inserted into the body at
 *           the
 *           cursor (the media itself is never an `<img>` in the body).
 * One asset may appear ONCE in `media[]` (any role): the server refuses a repeat, so `attach` does
 * too. Entries and figures that do not match (an inline entry with no figure, a figure with no
 * entry, a `heroMediaId` with no hero entry) are shown with a one-click fix, so Undo never leaves a
 * silent mismatch.
 *
 * LOCKED (`readOnly`: a dialog is open, a conflict, a retracted item). Nothing here may change the
 * draft or the document: an upload in flight is cancelled and says so, a late result is ignored,
 * and every control is absent. (The body's own schema also refuses edits while read-only.)
 *
 * NOT BUILT HERE, shown as labelled disabled entries: the Beat asset picker (E9) and the Pulse post
 * embed picker (needs an in-exercise staff post search that does not exist yet).
 */

import { useEffect, useId, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faFilm, faImage, faXmark } from '@fortawesome/free-solid-svg-icons'
import type { Editor } from '@tiptap/react'
import type {
  ChannelContentStaffDto,
  ContentMediaWriteRequest,
  ContentWriteRequest,
} from '@/features/channels/contract'
import { CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { ACCEPT_ANY_MEDIA, MEDIA_ERROR_TEXT, useMediaUpload } from '@/core/media'
import type { MediaAssetView } from '@/core/media'
import {
  MediaLibraryPicker,
  useLibraryAssetLookup,
  ALT_MAX_LENGTH,
  effectiveAlt,
} from '@/features/controller/media'
import { safeImageUrl } from '@/features/social/utils/safeImageUrl'
import { ContentButton } from '../ContentButton'
import { figureMediaIds } from './articleModel'
import { insertFigure } from './figureInsert'

type Target = 'hero' | 'inline'

export const LOCKED_UPLOAD_MESSAGE = 'Upload cancelled: the article was locked.'
export const DUPLICATE_MESSAGE =
  'That image or video is already attached to this article (as hero or inline). '
  + 'Each can be attached once.'
export const PENDING_MESSAGE =
  'Finish the media that is waiting for alt text first: press Add, or Discard it.'
export const ALT_WARNING =
  'Will not save: alt text is required. Saving is refused while any image or video has none.'

export interface MediaInserterProps {
  readonly draft: ContentWriteRequest
  readonly item: ChannelContentStaffDto | null
  /** The body's Tiptap editor, or `null` until it is ready. Figures are inserted into it. */
  readonly editor: Editor | null
  readonly readOnly: boolean
  readonly onChange: (patch: Pick<Partial<ContentWriteRequest>, 'heroMediaId' | 'media'>) => void
}

interface Shown {
  readonly kind: 'image' | 'video' | 'document' | null
  readonly name: string
  readonly thumb: string | undefined
}

interface Pending {
  readonly asset: MediaAssetView
  readonly target: Target
  readonly alt: string
}

/** Deletes every figure for `mediaId` from the document (one transaction). */
function removeFigures(editor: Editor, mediaId: string): void {
  const spans: Array<{ from: number, to: number }> = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'figure' && node.attrs.mediaId === mediaId) {
      spans.push({ from: pos, to: pos + node.nodeSize })
    }
  })
  if (spans.length === 0) return
  const tr = editor.state.tr
  for (const span of spans.reverse()) tr.delete(span.from, span.to)
  editor.view.dispatch(tr)
}

export function MediaInserter({
  draft,
  item,
  editor: givenEditor,
  readOnly,
  onChange,
}: MediaInserterProps) {
  // StrictMode can hand over an editor that was already destroyed; never touch one.
  const editor = givenEditor !== null && !givenEditor.isDestroyed ? givenEditor : null
  const upload = useMediaUpload()
  const blockedId = useId()
  const lookup = useLibraryAssetLookup()
  const fileInput = useRef<HTMLInputElement | null>(null)
  const targetRef = useRef<Target>('hero')
  const draftRef = useRef(draft)
  const readOnlyRef = useRef(readOnly)
  const pendingRef = useRef<Pending | null>(null)
  const [known, setKnown] = useState<Readonly<Record<string, MediaAssetView>>>({})
  const [libraryFor, setLibraryFor] = useState<Target | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [pendingError, setPendingError] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => { readOnlyRef.current = readOnly }, [readOnly])
  useEffect(() => { pendingRef.current = pending }, [pending])

  // Locked mid-upload: cancel it and say so. A late result is also ignored in `stage`.
  const { state: uploadState, cancel: cancelUpload } = upload
  useEffect(() => {
    if (readOnly && uploadState === 'uploading') {
      cancelUpload()
      setNotice(LOCKED_UPLOAD_MESSAGE)
    }
  }, [readOnly, uploadState, cancelUpload])

  const heroEntry = draft.media.find(
    entry => entry.role === 'hero' && entry.mediaId === draft.heroMediaId,
  )
  // A heroMediaId with no entry is shown (and fixable) rather than hidden: the server refuses it.
  const hero: ContentMediaWriteRequest | undefined = heroEntry ?? (draft.heroMediaId !== null
    ? { mediaId: draft.heroMediaId, role: 'hero', alt: null }
    : undefined)
  const inline = draft.media.filter(entry => entry.role === 'inline')
  const figureIds = figureMediaIds(draft.bodyHtml)
  const orphanFigures = Array.from(new Set(figureIds))
    .filter(id => !draft.media.some(entry => entry.mediaId === id))

  const describe = (mediaId: string): Shown => {
    const asset = known[mediaId] ?? lookup(mediaId)
    const fromItem = item?.media.find(entry => entry.id === mediaId)
    const kind = asset?.kind ?? fromItem?.kind ?? null
    const name = (asset && 'fileName' in asset ? String(asset.fileName) : undefined) ?? mediaId
    const raw = kind === 'video'
      ? (asset?.posterUrl ?? fromItem?.posterUrl ?? undefined)
      : (asset?.url ?? fromItem?.url)
    return { kind, name, thumb: safeImageUrl(raw) }
  }

  /** Puts an asset with alt text into the draft (hero) or the draft and the body (inline). */
  const attach = (asset: MediaAssetView, target: Target, alt: string) => {
    if (readOnlyRef.current) return
    const current = draftRef.current
    if (current.media.some(entry => entry.mediaId === asset.id)) {
      setNotice(DUPLICATE_MESSAGE)
      return
    }
    setKnown(previous => ({ ...previous, [asset.id]: asset }))
    setNotice('')
    if (target === 'hero') {
      onChange({
        heroMediaId: asset.id,
        media: [
          ...current.media.filter(entry => entry.role !== 'hero'),
          { mediaId: asset.id, role: 'hero', alt },
        ],
      })
      return
    }
    onChange({ media: [...current.media, { mediaId: asset.id, role: 'inline', alt }] })
    if (editor !== null) {
      insertFigure(editor, asset.id)
      editor.commands.focus()
    }
  }

  const stage = (asset: MediaAssetView, target: Target) => {
    if (readOnlyRef.current) return
    // One at a time: a second asset must not silently replace the one waiting for alt text.
    if (pendingRef.current !== null) {
      setNotice(PENDING_MESSAGE)
      return
    }
    if (draftRef.current.media.some(entry => entry.mediaId === asset.id)) {
      setNotice(DUPLICATE_MESSAGE)
      return
    }
    setKnown(previous => ({ ...previous, [asset.id]: asset }))
    setNotice('')
    setPendingError(false)
    setPending({ asset, target, alt: '' })
  }

  const commitPending = () => {
    if (pending === null) return
    // What the server will see: sanitized and trimmed (`<b></b>` is empty to it).
    const alt = effectiveAlt(pending.alt)
    if (alt === '') {
      setPendingError(true)
      return
    }
    attach(pending.asset, pending.target, alt)
    setPending(null)
    setPendingError(false)
  }

  const pick = (target: Target) => {
    targetRef.current = target
    fileInput.current?.click()
  }

  const onFile = (file: File | undefined) => {
    if (file === undefined || readOnly) return
    const target = targetRef.current
    // A failure is recorded by the hook in `upload.error` (an abort is a choice, not an error).
    upload.start(file).then(asset => stage(asset, target)).catch(() => undefined)
  }

  const setAlt = (mediaId: string, role: Target, typed: string) => {
    if (readOnly) return
    // Exactly what was typed: emptiness is JUDGED with `effectiveAlt` (flag, readiness, add), but
    // the field must never rewrite itself while someone types.
    const alt = typed
    const exists = draft.media.some(entry => entry.mediaId === mediaId && entry.role === role)
    onChange({
      media: exists
        ? draft.media.map((entry): ContentMediaWriteRequest =>
          entry.mediaId === mediaId && entry.role === role ? { ...entry, alt } : entry)
        : [...draft.media, { mediaId, role, alt }],
    })
  }

  const removeHero = () => {
    onChange({ heroMediaId: null, media: draft.media.filter(entry => entry.role !== 'hero') })
  }

  const removeInline = (mediaId: string) => {
    onChange({
      media: draft.media.filter(entry => !(entry.role === 'inline' && entry.mediaId === mediaId)),
    })
    if (editor !== null) removeFigures(editor, mediaId)
  }

  const fromLibrary = (target: Target, ids: string[]) => {
    const id = ids[ids.length - 1]
    if (id === undefined) return
    const asset = lookup(id)
    if (asset === undefined) return
    stage(asset, target)
    setLibraryFor(null)
  }

  const thumbOf = (shown: Shown) => (
    <Box
      aria-hidden="true"
      sx={{
        width: 56,
        height: 56,
        borderRadius: '4px',
        bgcolor: 'action.hover',
        display: 'grid',
        placeItems: 'center',
        overflow: 'hidden',
        flex: 'none',
      }}
    >
      {shown.thumb !== undefined
        ? <img src={shown.thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : <FontAwesomeIcon icon={shown.kind === 'video' ? faFilm : faImage} />}
    </Box>
  )

  const altWarning = (
    <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
      <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
      {ALT_WARNING}
    </Box>
  )

  const row = (
    entry: ContentMediaWriteRequest,
    role: Target,
    onRemove: () => void,
    unused: boolean,
  ) => {
    const shown = describe(entry.mediaId)
    const roleLabel = role === 'hero' ? 'hero' : 'inline'
    const label = `Alt text for ${roleLabel} ${shown.kind ?? 'media'} ${shown.name}`
    const missing = effectiveAlt(entry.alt ?? '') === ''
    return (
      <Box
        key={`${role}-${entry.mediaId}`}
        data-testid={`article-media-${role}`}
        sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}
      >
        {thumbOf(shown)}
        <Box sx={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Box sx={{ fontSize: 13, fontWeight: 700 }}>
            {(shown.kind === 'video' ? 'Video' : 'Image')} {shown.name}
          </Box>
          {unused ? (
            <Box
              data-testid="article-media-unused"
              sx={{ fontSize: 12, display: 'inline-flex', gap: 0.5, alignItems: 'center' }}
            >
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
              Not used in the body: no figure points at this entry. Participants will not see it.
            </Box>
          ) : null}
          <CobraTextField
            size="small"
            fullWidth
            required
            label={label}
            value={entry.alt ?? ''}
            onChange={event => setAlt(entry.mediaId, role, event.target.value)}
            error={missing}
            helperText={missing ? altWarning : undefined}
            slotProps={{ htmlInput: { maxLength: ALT_MAX_LENGTH, readOnly } }}
          />
        </Box>
        {!readOnly ? (
          <ContentButton
            label="Remove"
            ariaLabel={`Remove ${role} ${shown.name}`}
            icon={faXmark}
            onClick={onRemove}
          />
        ) : null}
      </Box>
    )
  }

  const pendingShown = pending !== null ? describe(pending.asset.id) : null

  return (
    <Box
      component="fieldset"
      data-testid="article-media"
      sx={{
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '4px',
        p: 1.5,
        m: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 1.25,
        minWidth: 0,
      }}
    >
      <Box component="legend" sx={{ fontSize: 14, fontWeight: 700, px: 0.5 }}>Media</Box>

      <Box sx={{ fontSize: 13, fontWeight: 700 }}>Hero</Box>
      {hero !== undefined ? row(hero, 'hero', removeHero, false) : (
        <Box sx={{ fontSize: 13, color: 'text.secondary' }}>No hero media.</Box>
      )}

      <Box sx={{ fontSize: 13, fontWeight: 700 }}>Inline figures</Box>
      {inline.length === 0 ? (
        <Box sx={{ fontSize: 13, color: 'text.secondary' }}>No inline figures.</Box>
      ) : inline.map(entry => row(
        entry,
        'inline',
        () => removeInline(entry.mediaId),
        !figureIds.includes(entry.mediaId),
      ))}

      {orphanFigures.map(id => (
        <Box
          key={id}
          data-testid="article-orphan-figure"
          sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}
        >
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          The body has a figure for {id} but this article has no media entry for it, so it shows
          nothing.
          {!readOnly && editor !== null ? (
            <ContentButton
              label="Remove figure"
              ariaLabel={`Remove figure ${id}`}
              icon={faXmark}
              onClick={() => removeFigures(editor, id)}
            />
          ) : null}
        </Box>
      ))}

      <Box role="status" aria-live="polite" data-testid="article-media-status" sx={{ fontSize: 13 }}>
        {upload.state === 'uploading' ? `Uploading ${Math.round(upload.progress * 100)}%` : notice}
      </Box>

      {!readOnly ? (
        <>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT_ANY_MEDIA}
            hidden
            data-testid="article-media-file"
            aria-label="Choose an image or video file"
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              onFile(file)
            }}
          />
          <Box role="group" aria-label="Add media" sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <ContentButton
              label="Upload hero"
              icon={faImage}
              onClick={() => pick('hero')}
              disabled={pending !== null}
              title={pending !== null ? PENDING_MESSAGE : undefined}
              describedBy={pending !== null ? blockedId : undefined}
            />
            <ContentButton
              label="Hero from library"
              onClick={() => setLibraryFor(libraryFor === 'hero' ? null : 'hero')}
              pressed={libraryFor === 'hero'}
              disabled={pending !== null}
              title={pending !== null ? PENDING_MESSAGE : undefined}
              describedBy={pending !== null ? blockedId : undefined}
            />
            <ContentButton
              label="Upload and insert figure"
              icon={faImage}
              onClick={() => pick('inline')}
              disabled={editor === null || pending !== null}
              title={pending !== null ? PENDING_MESSAGE : undefined}
              describedBy={pending !== null ? blockedId : undefined}
            />
            <ContentButton
              label="Figure from library"
              onClick={() => setLibraryFor(libraryFor === 'inline' ? null : 'inline')}
              pressed={libraryFor === 'inline'}
              disabled={editor === null || pending !== null}
              title={pending !== null ? PENDING_MESSAGE : undefined}
              describedBy={pending !== null ? blockedId : undefined}
            />
            <CobraSecondaryButton
              type="button"
              size="small"
              disabled
              data-testid="article-beat-asset"
              sx={{ fontSize: 13, fontWeight: 600 }}
            >
              Beat asset (Coming with E9)
            </CobraSecondaryButton>
            <CobraSecondaryButton
              type="button"
              size="small"
              disabled
              data-testid="article-post-embed"
              sx={{ fontSize: 13, fontWeight: 600 }}
            >
              Embed a Pulse post (not available yet)
            </CobraSecondaryButton>
          </Box>

          {pending !== null ? (
            <Box id={blockedId} data-testid="article-media-blocked" sx={{ fontSize: 12 }}>
              {PENDING_MESSAGE}
            </Box>
          ) : null}

          {upload.state === 'uploading' ? (
            <Box><ContentButton label="Cancel upload" onClick={upload.cancel} /></Box>
          ) : null}
          {upload.state === 'error' ? (
            <Box
              role="alert"
              sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 13, fontWeight: 600 }}
            >
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
              {upload.error ?? MEDIA_ERROR_TEXT.failed}
            </Box>
          ) : null}

          {libraryFor !== null ? (
            <Box data-testid="article-media-library">
              <MediaLibraryPicker
                max={1}
                selectedIds={[]}
                onChange={ids => fromLibrary(libraryFor, ids)}
              />
            </Box>
          ) : null}

          {pending !== null && pendingShown !== null ? (
            <Box
              role="group"
              aria-label="New media waiting for alt text"
              data-testid="article-media-pending"
              sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}
            >
              {thumbOf(pendingShown)}
              <Box sx={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                <Box sx={{ fontSize: 13, fontWeight: 700 }}>
                  {pendingShown.kind === 'video' ? 'Video' : 'Image'} {pendingShown.name}
                  {' '}(will be the {pending.target === 'hero' ? 'hero' : 'inline figure'})
                </Box>
                <CobraTextField
                  size="small"
                  fullWidth
                  required
                  autoFocus
                  label={`Alt text for new ${pendingShown.kind ?? 'media'} ${pendingShown.name}`}
                  value={pending.alt}
                  error={pendingError}
                  helperText={pendingError ? (
                    <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                      <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                      Alt text is required before it can be added.
                    </Box>
                  ) : 'Describe it for people who cannot see it. It is added once you give alt text.'}
                  onChange={event => {
                    setPending({ ...pending, alt: event.target.value })
                    setPendingError(false)
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitPending()
                    }
                  }}
                  slotProps={{ htmlInput: { maxLength: ALT_MAX_LENGTH } }}
                />
              </Box>
              <ContentButton label="Add" kind="primary" onClick={commitPending} />
              <ContentButton
                label="Discard"
                onClick={() => { setPending(null); setPendingError(false) }}
              />
            </Box>
          ) : null}
        </>
      ) : null}
    </Box>
  )
}
