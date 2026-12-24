/**
 * features/controller/portalSetup/ImageField.tsx
 * ---------------------------------------------------------------------------
 * One image attachment (the portal logo, a resource's image) over the existing media pipeline
 * (`core/media`: `POST /api/media`, size and type checks here, byte sniffing on the server,
 * NFR-004). It reports the uploaded asset's id; the owning form saves it. STAFF world.
 */

import { useId, useRef, useState, type ChangeEvent } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faImage, faTrash, faUpload } from '@fortawesome/free-solid-svg-icons'
import {
  ACCEPT_IMAGES_ONLY,
  ACCEPTED_IMAGE_MIME_TYPES,
  isAbortError,
  useMediaUpload,
} from '@/core/media'
import { ContentButton } from '../content/ContentButton'

export interface ImageFieldProps {
  /** Names the field and its buttons ("Logo", "Image"). */
  readonly label: string
  readonly testId: string
  readonly mediaId: string | null
  /** A read URL for the thumbnail, when one is known. */
  readonly url: string | null
  readonly alt: string
  /** Shown instead of a thumbnail for a non-image attachment (a PDF). */
  readonly fileNote?: string
  /** Id of an error about this field, linked to the group and its choose button. */
  readonly describedBy?: string
  readonly onChange: (mediaId: string | null, url: string | null) => void
  /** True while an upload is running, so the owner can hold its Save. */
  readonly onBusyChange: (busy: boolean) => void
}

const NOT_AN_IMAGE = 'Choose an image file (PNG, JPEG, GIF or WebP).'

export function ImageField({
  label, testId, mediaId, url, alt, fileNote, describedBy, onChange, onBusyChange,
}: ImageFieldProps) {
  const labelId = useId()
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const upload = useMediaUpload()
  const [refused, setRefused] = useState<string | null>(null)
  const busy = upload.state === 'uploading'
  const error = refused ?? upload.error ?? null

  const pick = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setRefused(null)
    if (!(ACCEPTED_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
      setRefused(NOT_AN_IMAGE)
      return
    }
    onBusyChange(true)
    try {
      const asset = await upload.start(file)
      onChange(asset.id, asset.url)
    } catch (failure) {
      // The hook holds the message; an abort is a choice, not an error.
      if (!isAbortError(failure)) setRefused(null)
    } finally {
      onBusyChange(false)
    }
  }

  return (
    <Box
      ref={root}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      data-testid={testId}
      sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}
    >
      <Box component="span" id={labelId} sx={{ fontSize: 14, fontWeight: 700 }}>{label}</Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        {url !== null && fileNote === undefined ? (
          <Box
            component="img"
            src={url}
            alt={alt}
            sx={{ maxWidth: 160, maxHeight: 64, objectFit: 'contain', border: 1, borderColor: 'divider' }}
          />
        ) : (
          <Box component="span" sx={{ fontSize: 13, color: 'text.secondary' }}>
            {mediaId === null
              ? 'None'
              : fileNote ?? `${label} is set, but its preview is unavailable.`}
          </Box>
        )}
        <Box
          component="input"
          ref={input}
          type="file"
          accept={ACCEPT_IMAGES_ONLY}
          onChange={(event: ChangeEvent<HTMLInputElement>) => void pick(event)}
          aria-label={`${label} file`}
          data-testid={`${testId}-input`}
          tabIndex={-1}
          sx={{ display: 'none' }}
        />
        <ContentButton
          label={mediaId === null ? 'Upload image' : 'Replace image'}
          ariaLabel={mediaId === null ? `Upload image: ${label}` : `Replace image: ${label}`}
          icon={mediaId === null ? faUpload : faImage}
          testId={`${testId}-choose`}
          {...(describedBy ? { describedBy } : {})}
          onClick={() => {
            if (!busy) input.current?.click()
          }}
        />
        {mediaId !== null ? (
          <ContentButton
            label="Remove"
            ariaLabel={`Remove: ${label}`}
            icon={faTrash}
            testId={`${testId}-remove`}
            onClick={() => {
              // Remove goes away with the image, so move focus first.
              root.current?.querySelector<HTMLElement>(`[data-testid="${testId}-choose"]`)?.focus()
              upload.cancel()
              setRefused(null)
              onChange(null, null)
            }}
          />
        ) : null}
      </Box>
      <Box role="status" sx={{ fontSize: 13 }}>
        {busy ? `Uploading ${Math.round(upload.progress * 100)}%…` : ''}
      </Box>
      {error !== null ? (
        <Box role="alert" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13 }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          {error}
        </Box>
      ) : null}
    </Box>
  )
}
