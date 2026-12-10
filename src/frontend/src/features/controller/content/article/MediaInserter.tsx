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
 * WHAT IT WRITES (the write body's own fields, which the article descriptor validates):
 *   hero    `heroMediaId` = the asset id AND one `media[]` entry `{ mediaId, role: 'hero', alt }`
 *           (the server refuses a role-only hero and more than one hero);
 *   inline  one `media[]` entry `{ mediaId, role: 'inline', alt }` per figure, and a
 *           `<figure data-media-id><figcaption></figcaption></figure>` inserted into the body at
 *           the
 *           cursor (the media itself is never an `<img>` in the body).
 * ALT TEXT is required on every entry (readiness blocks Publish without it; see `articleModel`).
 * Removing an inline entry also removes its figure(s) from the body.
 *
 * NOT BUILT HERE, shown as labelled disabled entries: the Beat asset picker (E9) and the Pulse post
 * embed picker (needs an in-exercise staff post search that does not exist yet).
 *
 * READ-ONLY: only the alt fields remain, as read-only text inputs; every mutating control is
 * absent.
 */

import { useEffect, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faFilm, faImage, faXmark } from '@fortawesome/free-solid-svg-icons'
import type { Editor } from '@tiptap/react'
import type { ContentMediaWriteRequest, ChannelContentStaffDto, ContentWriteRequest } from '@/features/channels/contract'
import { CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { ACCEPT_ANY_MEDIA, MEDIA_ERROR_TEXT, useMediaUpload } from '@/core/media'
import type { MediaAssetView } from '@/core/media'
import { MediaLibraryPicker, useLibraryAssetLookup, ALT_MAX_LENGTH } from '@/features/controller/media'
import { safeImageUrl } from '@/features/social/utils/safeImageUrl'
import { ContentButton } from '../ContentButton'

type Target = 'hero' | 'inline'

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

export function MediaInserter({ draft, item, editor, readOnly, onChange }: MediaInserterProps) {
  const upload = useMediaUpload()
  const lookup = useLibraryAssetLookup()
  const fileInput = useRef<HTMLInputElement | null>(null)
  const targetRef = useRef<Target>('hero')
  const draftRef = useRef(draft)
  useEffect(() => { draftRef.current = draft }, [draft])
  const [known, setKnown] = useState<Readonly<Record<string, MediaAssetView>>>({})
  const [libraryFor, setLibraryFor] = useState<Target | null>(null)

  const hero = draft.media.find(entry => entry.role === 'hero' && entry.mediaId === draft.heroMediaId)
  const inline = draft.media.filter(entry => entry.role === 'inline')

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

  const attach = (asset: MediaAssetView, target: Target) => {
    setKnown(previous => ({ ...previous, [asset.id]: asset }))
    const current = draftRef.current
    if (target === 'hero') {
      onChange({
        heroMediaId: asset.id,
        media: [
          ...current.media.filter(entry => entry.role !== 'hero'),
          { mediaId: asset.id, role: 'hero', alt: null },
        ],
      })
      return
    }
    if (current.media.some(entry => entry.mediaId === asset.id && entry.role === 'inline')) return
    onChange({ media: [...current.media, { mediaId: asset.id, role: 'inline', alt: null }] })
    editor?.chain().focus().insertContent({
      type: 'figure',
      attrs: { mediaId: asset.id },
      content: [{ type: 'figcaption' }],
    }).run()
  }

  const pick = (target: Target) => {
    targetRef.current = target
    fileInput.current?.click()
  }

  const onFile = (file: File | undefined) => {
    if (file === undefined) return
    const target = targetRef.current
    // A failure is recorded by the hook in `upload.error` (an abort is a choice, not an error).
    upload.start(file).then(asset => attach(asset, target)).catch(() => undefined)
  }

  const setAlt = (mediaId: string, role: Target, alt: string) => {
    onChange({
      media: draft.media.map((entry): ContentMediaWriteRequest =>
        entry.mediaId === mediaId && entry.role === role ? { ...entry, alt } : entry),
    })
  }

  const removeHero = () => {
    onChange({ heroMediaId: null, media: draft.media.filter(entry => entry.role !== 'hero') })
  }

  const removeInline = (mediaId: string) => {
    onChange({ media: draft.media.filter(entry => !(entry.role === 'inline' && entry.mediaId === mediaId)) })
    if (editor === null) return
    const { doc } = editor.state
    const spans: Array<{ from: number, to: number }> = []
    doc.descendants((node, pos) => {
      if (node.type.name === 'figure' && node.attrs.mediaId === mediaId) {
        spans.push({ from: pos, to: pos + node.nodeSize })
      }
    })
    if (spans.length === 0) return
    const tr = editor.state.tr
    for (const span of spans.reverse()) tr.delete(span.from, span.to)
    editor.view.dispatch(tr)
  }

  const fromLibrary = (target: Target, ids: string[]) => {
    const id = ids[ids.length - 1]
    if (id === undefined) return
    const asset = lookup(id)
    if (asset === undefined) return
    attach(asset, target)
    setLibraryFor(null)
  }

  const row = (entry: ContentMediaWriteRequest, role: Target, onRemove: () => void) => {
    const shown = describe(entry.mediaId)
    const label = `Alt text for ${role === 'hero' ? 'hero' : 'inline'} ${shown.kind ?? 'media'} ${shown.name}`
    return (
      <Box
        key={`${role}-${entry.mediaId}`}
        data-testid={`article-media-${role}`}
        sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}
      >
        <Box
          aria-hidden="true"
          sx={{ width: 56, height: 56, borderRadius: '4px', bgcolor: 'action.hover', display: 'grid', placeItems: 'center', overflow: 'hidden', flex: 'none' }}
        >
          {shown.thumb !== undefined
            ? <img src={shown.thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            : <FontAwesomeIcon icon={shown.kind === 'video' ? faFilm : faImage} />}
        </Box>
        <Box sx={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Box sx={{ fontSize: 13, fontWeight: 700 }}>
            {(shown.kind === 'video' ? 'Video' : 'Image')} {shown.name}
          </Box>
          <CobraTextField
            size="small"
            fullWidth
            required
            label={label}
            value={entry.alt ?? ''}
            onChange={event => setAlt(entry.mediaId, role, event.target.value)}
            error={(entry.alt ?? '').trim() === ''}
            helperText={(entry.alt ?? '').trim() === ''
              ? (
                <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                  <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                  Required. Describe it for people who cannot see it; publishing needs it.
                </Box>
              )
              : undefined}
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

  return (
    <Box
      component="fieldset"
      data-testid="article-media"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.5, m: 0, display: 'flex', flexDirection: 'column', gap: 1.25, minWidth: 0 }}
    >
      <Box component="legend" sx={{ fontSize: 14, fontWeight: 700, px: 0.5 }}>Media</Box>

      <Box sx={{ fontSize: 13, fontWeight: 700 }}>Hero</Box>
      {hero !== undefined ? row(hero, 'hero', removeHero) : (
        <Box sx={{ fontSize: 13, color: 'text.secondary' }}>No hero media.</Box>
      )}

      <Box sx={{ fontSize: 13, fontWeight: 700 }}>Inline figures</Box>
      {inline.length === 0 ? (
        <Box sx={{ fontSize: 13, color: 'text.secondary' }}>No inline figures.</Box>
      ) : inline.map(entry => row(entry, 'inline', () => removeInline(entry.mediaId)))}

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
            <ContentButton label="Upload hero" icon={faImage} onClick={() => pick('hero')} />
            <ContentButton label="Hero from library" onClick={() => setLibraryFor(libraryFor === 'hero' ? null : 'hero')} pressed={libraryFor === 'hero'} />
            <ContentButton label="Upload and insert figure" icon={faImage} onClick={() => pick('inline')} disabled={editor === null} />
            <ContentButton label="Figure from library" onClick={() => setLibraryFor(libraryFor === 'inline' ? null : 'inline')} pressed={libraryFor === 'inline'} disabled={editor === null} />
            <CobraSecondaryButton type="button" size="small" disabled data-testid="article-beat-asset" sx={{ fontSize: 13, fontWeight: 600 }}>
              Beat asset (Coming with E9)
            </CobraSecondaryButton>
            <CobraSecondaryButton type="button" size="small" disabled data-testid="article-post-embed" sx={{ fontSize: 13, fontWeight: 600 }}>
              Embed a Pulse post (not available yet)
            </CobraSecondaryButton>
          </Box>

          <Box role="status" aria-live="polite" data-testid="article-media-status" sx={{ fontSize: 13 }}>
            {upload.state === 'uploading' ? `Uploading ${Math.round(upload.progress * 100)}%` : ''}
          </Box>
          {upload.state === 'uploading' ? (
            <Box><ContentButton label="Cancel upload" onClick={upload.cancel} /></Box>
          ) : null}
          {upload.state === 'error' ? (
            <Box role="alert" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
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
        </>
      ) : null}
    </Box>
  )
}
