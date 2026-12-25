/**
 * features/press/composer/sheet/ImageAttach.tsx
 * ---------------------------------------------------------------------------
 * IMAGES ON THE SHEET (press-room story 07; PRS-002, NFR-001, NFR-008). An image dropped or
 * picked uploads through the EXISTING media path (`core/media`: type / size pre-flight, then
 * `POST /api/media`), appears on the sheet inside the shared `ExerciseBands` overlay when the
 * exercise requires marking (the author sees it as everyone else will), and asks for alt text.
 *
 * ALT IS PROMPTED, NOT BLOCKING (D4-001): an image with no description shows a labelled field
 * and a text-and-icon prompt, never a disabled Release. (The server needs a description before
 * it stores a NEW image, so an undescribed new image is held on the sheet until one is typed;
 * the prompt says so. See `toWriteRequest`.) The attach button is a quiet "Add an image".
 *
 * Refusals are the media path's own readable sentences (too large, unsupported), shown as text
 * with an icon and announced through `onAnnounce`. Removing an image keeps focus on the next
 * control. Images are picked one file at a time, in order.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { isPageIdentityCurrent } from '@/core/auth/tokenStore'
import { IDENTITY_CHANGED_NOTE } from './identityNote'
import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faImage, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useCssMediaQuery } from '@/core/hooks/useCssMediaQuery'
import { ACCEPT_IMAGES_ONLY, useMediaUpload, validateMediaFile } from '@/core/media'
import { ExerciseBands, resolveSafeMediaUrl } from '@/core/media/player'
import type { SheetImage } from './draftModel'
import styles from './sheet.module.css'

export interface ImageAttachProps {
  readonly images: readonly SheetImage[]
  readonly onChange: (images: readonly SheetImage[]) => void
  readonly onAnnounce: (text: string) => void
  readonly disabled?: boolean
  /** True from the first upload of a pick until the last one settles. */
  readonly onBusyChange?: (busy: boolean) => void
  /** The synchronous lock: `disabled` only catches up with the next commit. */
  readonly isLocked?: () => boolean
}

export const ALT_MAX_LENGTH = 500

export function ImageAttach({
  images, onChange, onAnnounce, disabled = false, onBusyChange, isLocked,
}: ImageAttachProps) {
  const upload = useMediaUpload()
  const narrow = useCssMediaQuery('(max-width: 639px)')
  const inputRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const baseId = useId()
  const [refusal, setRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const imagesRef = useRef(images)
  // Read while and after uploads run, which outlives the render that started them.
  const disabledRef = useRef(disabled)
  const busyRef = useRef(onBusyChange)
  const lockedRef = useRef(isLocked)
  useEffect(() => {
    lockedRef.current = isLocked
    imagesRef.current = images
    disabledRef.current = disabled
    busyRef.current = onBusyChange
  })
  useEffect(() => () => busyRef.current?.(false), [])

  const pickAll = async (files: File[]) => {
    setRefusal(null)
    for (const file of files) {
      const check = validateMediaFile(file)
      if (!check.ok || check.kind !== 'image') {
        const message = check.ok ? 'Choose an image file (JPEG, PNG, GIF or WebP).' : check.error
        setRefusal(message)
        onAnnounce(message)
        continue
      }
      // Another tab signed in as someone else: an upload would carry that identity's token.
      if (!isPageIdentityCurrent()) {
        setRefusal(IDENTITY_CHANGED_NOTE)
        onAnnounce(IDENTITY_CHANGED_NOTE)
        break
      }
      setBusy(true)
      busyRef.current?.(true)
      onAnnounce(`Uploading ${file.name}.`)
      try {
        const asset = await upload.start(file)
        // The sheet locked while this was in flight: it changes nothing.
        if (disabledRef.current || lockedRef.current?.() === true) break
        const next: SheetImage = {
          mediaId: asset.id,
          url: asset.url,
          width: asset.width ?? null,
          height: asset.height ?? null,
          alt: '',
        }
        onChange([...imagesRef.current, next])
        onAnnounce('Image added. Describe it for people who cannot see it.')
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : 'The image could not be uploaded.'
        setRefusal(message)
        onAnnounce(message)
      } finally {
        setBusy(false)
      }
    }
    // Once, after the last file: the gate never opens between two files of one pick.
    busyRef.current?.(false)
  }

  const onInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length > 0) void pickAll(files)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (disabled || busy) return
    const files = Array.from(event.dataTransfer.files)
    if (files.length > 0) void pickAll(files)
  }

  const setAlt = (mediaId: string, alt: string) => {
    onChange(images.map(image => (image.mediaId === mediaId ? { ...image, alt } : image)))
  }

  const remove = (index: number) => {
    const target = images[index]
    onChange(images.filter((_, at) => at !== index))
    onAnnounce('Image removed.')
    // Focus: the next image's description field, else the previous, else the add button.
    window.requestAnimationFrame(() => {
      const fields = document.querySelectorAll<HTMLInputElement>(`[data-image-alt="${baseId}"]`)
      const nextField = fields[Math.min(index, fields.length - 1)]
      if (nextField !== undefined && target !== undefined) nextField.focus()
      else addRef.current?.focus()
    })
  }

  return (
    <div data-testid="image-attach">
      {images.length > 0
        ? (
          <ul className={styles.images} aria-label="Images">
            {images.map((image, index) => {
              const src = resolveSafeMediaUrl(image.url)
              const fieldId = `${baseId}-alt-${index}`
              const described = image.alt.trim() !== ''
              return (
                <li key={image.mediaId}>
                  <div className={styles.imageBox}>
                    {src !== undefined
                      ? (
                        <img
                          className={styles.image}
                          src={src}
                          alt={image.alt}
                          {...(image.width !== null && image.height !== null
                            ? { width: image.width, height: image.height }
                            : {})}
                        />
                      )
                      : null}
                    <ExerciseBands />
                  </div>
                  <div className={styles.altRow}>
                    <label htmlFor={fieldId} className={styles.srOnly}>
                      {`Description of image ${index + 1}`}
                    </label>
                    <input
                      id={fieldId}
                      className={styles.altInput}
                      data-image-alt={baseId}
                      aria-describedby={described ? undefined : `${fieldId}-prompt`}
                      placeholder="Describe this image for people who cannot see it"
                      maxLength={ALT_MAX_LENGTH}
                      // Read-only, not disabled: the text stays focusable, selectable and copyable.
                      readOnly={disabled}
                      value={image.alt}
                      onChange={event => setAlt(image.mediaId, event.target.value)}
                    />
                    <button type="button" className={styles.linkButton} disabled={disabled} onClick={() => remove(index)}>
                      Remove<span className={styles.srOnly}>{` image ${index + 1}`}</span>
                    </button>
                  </div>
                  {described
                    ? null
                    : (
                      <p id={`${fieldId}-prompt`} className={styles.altPrompt} data-testid="alt-prompt">
                        <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />
                        <span>
                          Add a description. It is saved with the image and read aloud
                          for people who cannot see it.
                        </span>
                      </p>
                    )}
                </li>
              )
            })}
          </ul>
        )
        : null}
      {busy
        // Visual progress only: the start and the outcome are said through `onAnnounce`.
        ? <p className={styles.dropHint}>{`Uploading ${Math.round(upload.progress * 100)}%`}</p>
        : null}
      {refusal !== null
        ? (
          <p className={styles.uploadError} data-testid="image-refusal">
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            <span>{refusal}</span>
          </p>
        )
        : null}
      {disabled
        ? null
        : (
          <div
            className={styles.attachArea}
            onDragOver={event => event.preventDefault()}
            onDrop={onDrop}
          >
            <button
              ref={addRef}
              type="button"
              className={styles.pill}
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              <FontAwesomeIcon icon={faImage} aria-hidden="true" />
              Add an image
            </button>
            {narrow ? null : <span className={styles.dropHint}>Or drop an image here.</span>}
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT_IMAGES_ONLY}
              multiple
              className={styles.fileInput}
              tabIndex={-1}
              aria-hidden="true"
              data-testid="image-input"
              onChange={onInput}
            />
          </div>
        )}
    </div>
  )
}
