/**
 * features/weather/staff/components/ImageryField.tsx
 * ---------------------------------------------------------------------------
 * The imagery control of both weather editors (weather-source story 11; WX-013: radar loops, cone
 * graphics, snowfall maps). STAFF world (COBRA), FontAwesome, MUI 9 `sx`.
 *
 * One hero image or video per item. It REUSES the console's media machinery and builds no uploader
 * of its own (the same pieces the news editor's `MediaInserter` uses): `core/media`'s
 * `useMediaUpload` (MIME and size validation, the malware-scanned path, a video's poster flow) and
 * `features/controller/media`'s `MediaLibraryPicker`. Neither request carries an exercise id (the
 * server scopes it from the session, XC-001). No document uploads: weather allows image and video
 * only (story 01).
 *
 * ALT FIRST (NFR-001). The server refuses every save while a media entry lacks alt text, so a
 * freshly uploaded or picked asset is only PENDING here, with a required alt field and an Add
 * action (Enter adds). Nothing reaches the draft (`heroMediaId`, `media[]`) until it has alt text;
 * Discard drops it. An existing entry whose alt is emptied shows a "will not save" warning.
 *
 * WHAT IT WRITES: `heroMediaId` = the asset id AND one `media[]` entry `{ mediaId, role: 'hero',
 * alt }` (the server refuses a role-only hero). The participant page frames the image with the
 * EXERCISE watermark slot (`ProductImagery`, NFR-008), so a controller never has to.
 *
 * READ-ONLY: every mutating control is absent (not disabled), an upload in flight is cancelled.
 */

import { useEffect, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faFilm, faImage, faXmark } from '@fortawesome/free-solid-svg-icons'
import type { ChannelContentStaffDto, ContentWriteRequest } from '@/features/channels/contract'
import { CobraTextField } from '@/theme/styledComponents'
import { ACCEPT_ANY_MEDIA, MEDIA_ERROR_TEXT, useMediaUpload } from '@/core/media'
import type { MediaAssetView } from '@/core/media'
import {
  ALT_MAX_LENGTH,
  MediaLibraryPicker,
  effectiveAlt,
  useLibraryAssetLookup,
} from '@/features/controller/media'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { safeImageUrl } from '@/features/social/utils/safeImageUrl'
import { ProblemText } from './FieldProblem'

export const IMAGERY_ALT_WARNING =
  'Will not save: alt text is required. Saving is refused while any image or video has none.'

export interface ImageryFieldProps {
  readonly draft: Pick<ContentWriteRequest, 'heroMediaId' | 'media'>
  readonly item: ChannelContentStaffDto | null
  readonly readOnly: boolean
  readonly legend: string
  readonly testId: string
  readonly onChange: (patch: Pick<ContentWriteRequest, 'heroMediaId' | 'media'>) => void
}

interface Pending {
  readonly asset: MediaAssetView
  readonly alt: string
}

export function ImageryField(props: ImageryFieldProps) {
  const { draft, item, readOnly, legend, testId, onChange } = props
  const upload = useMediaUpload()
  const lookup = useLibraryAssetLookup()
  const fileInput = useRef<HTMLInputElement | null>(null)
  const [known, setKnown] = useState<Readonly<Record<string, MediaAssetView>>>({})
  const [pending, setPending] = useState<Pending | null>(null)
  const [pendingError, setPendingError] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [notice, setNotice] = useState('')

  // Locked mid-upload: cancel it and say so.
  const { state: uploadState, cancel: cancelUpload } = upload
  useEffect(() => {
    if (readOnly && uploadState === 'uploading') {
      cancelUpload()
      setNotice('Upload cancelled: the item was locked.')
    }
  }, [readOnly, uploadState, cancelUpload])

  const heroEntry = draft.media.find(entry => entry.role === 'hero' && entry.mediaId === draft.heroMediaId)
  const heroId = draft.heroMediaId
  const describe = (id: string) => {
    const asset = known[id] ?? lookup(id)
    const fromItem = item?.media.find(entry => entry.id === id)
    const kind = asset?.kind ?? fromItem?.kind ?? null
    const name = (asset && 'fileName' in asset ? String(asset.fileName) : undefined) ?? id
    const raw = kind === 'video' ? (asset?.posterUrl ?? fromItem?.posterUrl ?? undefined) : (asset?.url ?? fromItem?.url)
    return { kind, name, thumb: safeImageUrl(raw) }
  }

  const stage = (asset: MediaAssetView) => {
    if (readOnly) return
    setKnown(previous => ({ ...previous, [asset.id]: asset }))
    setNotice('')
    setPendingError(false)
    setPending({ asset, alt: '' })
  }

  const commit = () => {
    if (pending === null) return
    const alt = effectiveAlt(pending.alt)
    if (alt === '') {
      setPendingError(true)
      return
    }
    onChange({ heroMediaId: pending.asset.id, media: [{ mediaId: pending.asset.id, role: 'hero', alt }] })
    setPending(null)
  }

  const setAlt = (alt: string) => {
    if (readOnly || heroId === null) return
    onChange({ heroMediaId: heroId, media: [{ mediaId: heroId, role: 'hero', alt }] })
  }

  const thumb = (shown: ReturnType<typeof describe>) => (
    <Box
      aria-hidden="true"
      sx={{ width: 56, height: 56, borderRadius: '4px', bgcolor: 'action.hover', display: 'grid', placeItems: 'center', overflow: 'hidden', flex: 'none' }}
    >
      {shown.thumb !== undefined
        ? <img src={shown.thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : <FontAwesomeIcon icon={shown.kind === 'video' ? faFilm : faImage} />}
    </Box>
  )

  const shownHero = heroId !== null ? describe(heroId) : null
  const missingAlt = heroId !== null && effectiveAlt(heroEntry?.alt ?? '') === ''
  const shownPending = pending !== null ? describe(pending.asset.id) : null

  return (
    <Box
      component="fieldset"
      data-testid={testId}
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.5, m: 0, display: 'flex', flexDirection: 'column', gap: 1.25, minWidth: 0 }}
    >
      <Box component="legend" sx={{ fontSize: 14, fontWeight: 700, px: 0.5 }}>{legend}</Box>

      {heroId !== null && shownHero !== null ? (
        <Box data-testid={`${testId}-current`} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {thumb(shownHero)}
          <Box sx={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            <Box sx={{ fontSize: 13, fontWeight: 700 }}>
              {shownHero.kind === 'video' ? 'Video' : 'Image'} {shownHero.name}
            </Box>
            <CobraTextField
              size="small"
              fullWidth
              required
              label={`Alt text for ${shownHero.kind ?? 'media'} ${shownHero.name}`}
              value={heroEntry?.alt ?? ''}
              onChange={event => setAlt(event.target.value)}
              error={missingAlt}
              helperText={missingAlt ? <ProblemText message={IMAGERY_ALT_WARNING} /> : undefined}
              slotProps={{ htmlInput: { maxLength: ALT_MAX_LENGTH, readOnly } }}
            />
          </Box>
          {!readOnly ? (
            <ContentButton
              label="Remove"
              ariaLabel={`Remove imagery ${shownHero.name}`}
              icon={faXmark}
              onClick={() => onChange({ heroMediaId: null, media: [] })}
            />
          ) : null}
        </Box>
      ) : (
        <Box sx={{ fontSize: 13, color: 'text.secondary' }}>No imagery. Radar, cone and snowfall graphics go here.</Box>
      )}

      <Box role="status" aria-live="polite" sx={{ fontSize: 13 }}>
        {upload.state === 'uploading' ? `Uploading ${Math.round(upload.progress * 100)}%` : notice}
      </Box>

      {!readOnly ? (
        <>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT_ANY_MEDIA}
            hidden
            data-testid={`${testId}-file`}
            aria-label="Choose an image or video file"
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file === undefined) return
              upload.start(file).then(stage).catch(() => undefined)
            }}
          />
          <Box role="group" aria-label="Add imagery" sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <ContentButton
              label={heroId !== null ? 'Replace by upload' : 'Upload imagery'}
              icon={faImage}
              disabled={pending !== null}
              onClick={() => fileInput.current?.click()}
            />
            <ContentButton
              label="From library"
              pressed={libraryOpen}
              disabled={pending !== null}
              onClick={() => setLibraryOpen(open => !open)}
            />
          </Box>
          {upload.state === 'uploading' ? <Box><ContentButton label="Cancel upload" onClick={upload.cancel} /></Box> : null}
          {upload.state === 'error' ? (
            <Box role="alert" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
              {upload.error ?? MEDIA_ERROR_TEXT.failed}
            </Box>
          ) : null}
          {libraryOpen ? (
            <Box data-testid={`${testId}-library`}>
              <MediaLibraryPicker
                max={1}
                selectedIds={[]}
                onChange={ids => {
                  const id = ids[ids.length - 1]
                  const asset = id === undefined ? undefined : lookup(id)
                  if (asset === undefined) return
                  stage(asset)
                  setLibraryOpen(false)
                }}
              />
            </Box>
          ) : null}
          {pending !== null && shownPending !== null ? (
            <Box
              role="group"
              aria-label="New imagery waiting for alt text"
              data-testid={`${testId}-pending`}
              sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}
            >
              {thumb(shownPending)}
              <Box sx={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                <CobraTextField
                  size="small"
                  fullWidth
                  required
                  autoFocus
                  label={`Alt text for new ${shownPending.kind ?? 'media'} ${shownPending.name}`}
                  value={pending.alt}
                  error={pendingError}
                  helperText={pendingError
                    ? <ProblemText message="Alt text is required before it can be added." />
                    : 'Describe it for people who cannot see it. It is added once you give alt text.'}
                  onChange={event => {
                    setPending({ ...pending, alt: event.target.value })
                    setPendingError(false)
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commit()
                    }
                  }}
                  slotProps={{ htmlInput: { maxLength: ALT_MAX_LENGTH } }}
                />
              </Box>
              <ContentButton label="Add" kind="primary" onClick={commit} />
              <ContentButton label="Discard" onClick={() => { setPending(null); setPendingError(false) }} />
            </Box>
          ) : null}
        </>
      ) : null}
    </Box>
  )
}
