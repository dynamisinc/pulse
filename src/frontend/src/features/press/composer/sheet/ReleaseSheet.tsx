/**
 * features/press/composer/sheet/ReleaseSheet.tsx
 * ---------------------------------------------------------------------------
 * THE LETTERHEAD SHEET (press-room story 07; D4-001, PRS-002, PRS-001): the composer IS the
 * release artifact, in the `wire-room` skin. Top to bottom, exactly what the PIO's readers
 * will get:
 *
 *   org letterhead (logo or monogram, name, address)        <- from `ReleaseOrgDto`, prefilled
 *   FOR IMMEDIATE RELEASE            today's date (scenario time)
 *     (or EMBARGOED: HOLD UNTIL {scenario time}, story 08)
 *   dateline  ("KESTREL COUNTY \u2014")
 *   HEADLINE  (large, the ONLY required input)
 *   body      (rich text; Word paste first-class)
 *   Attach a PDF (optional)  /  Add an image (alt prompted, never blocking)
 *   non-blocking note when there is no body or attachment
 *   media contact block       <- the org's default contact, editable in place
 *
 * It is NOT a form: no visible field labels, no admin chrome, no Save button, and the only
 * inputs are on the sheet (their accessible names are visually hidden). Mobile-first: one
 * column, a compact letterhead, no horizontal scroll (`sheet.module.css`).
 *
 * Presentational and controlled: the fields live in `ReleaseComposer`, which owns autosave.
 * The body editor is uncontrolled after mount (it owns the text); `bodyKey` remounts it with
 * `initialBodyHtml` when the body is replaced wholesale (reload after a 409, an org swap
 * never touches it). `locked` makes every input read-only (a scheduled / pending / published
 * release is not edited here).
 *
 * TIME: the date beside the release line is SCENARIO time in the exercise zone (COR-053).
 *
 * World: participant. CSS Module over skin variables, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faClock, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { formatScenarioTime, useScenarioTime } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import { resolveSafeMediaUrl } from '@/core/media/player'
import type { ReleaseContactDto, ReleaseDocumentDto, ReleaseOrgDto } from '../../contract'
import { PRESS_LIMITS } from '../../contract'
import { ImageAttach } from './ImageAttach'
import { PdfAttachment } from './PdfAttachment'
import { RichBody } from './RichBody'
import type { UploadOwner } from './useUploadGate'
import { NO_CONTACT, effectiveContact, monogramOf, type DraftFields, type SheetImage } from './draftModel'
import styles from './sheet.module.css'

export interface ReleaseSheetProps {
  readonly org: ReleaseOrgDto
  readonly fields: DraftFields
  readonly locked: boolean
  /** The dateline alone is read-only (story 11's revise). */
  readonly datelineLocked?: boolean
  /** The embargo (scenario-time ISO); flips "For immediate release" (D4-003). */
  readonly embargoTime?: string | null
  /** Remounts the body editor from `initialBodyHtml` when it changes. */
  readonly bodyKey: string
  readonly initialBodyHtml: string
  /** The non-blocking "no body or attachment" note, or null. */
  readonly headlineOnlyNote: string | null
  /** The reason release is blocked, shown once the author has moved past the headline. */
  readonly blockedReason: string | null
  readonly onHeadline: (headline: string) => void
  readonly onDateline: (dateline: string) => void
  readonly onBody: (bodyHtml: string) => void
  readonly onContact: (contact: ReleaseContactDto | typeof NO_CONTACT | null) => void
  readonly onDocument: (document: ReleaseDocumentDto | null) => void
  readonly onImages: (images: readonly SheetImage[]) => void
  /** Focus left an input: the composer flushes the autosave. */
  readonly onBlurSave: () => void
  readonly onAnnounce: (text: string) => void
  /** Hide the PDF control (the document kind is unavailable). */
  readonly documentsAvailable: boolean
  /** An attach area started or finished uploading. */
  readonly onUploading?: (owner: UploadOwner, busy: boolean) => void
  /** Asked when an upload settles: has the release locked since the last render? */
  readonly isLocked?: () => boolean
}

export function ReleaseSheet(props: ReleaseSheetProps) {
  const {
    org, fields, locked, bodyKey, initialBodyHtml, headlineOnlyNote, blockedReason,
    onHeadline, onDateline, onBody, onContact, onDocument, onImages, onBlurSave, onAnnounce,
    documentsAvailable, embargoTime = null, onUploading, isLocked, datelineLocked = false,
  } = props
  const { timeZone } = useExerciseContext()
  const { now } = useScenarioTime(timeZone)
  const headlineRef = useRef<HTMLTextAreaElement>(null)
  const headlineErrorId = useId()
  const [touched, setTouched] = useState(false)
  const [editingContact, setEditingContact] = useState(false)
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null)

  // The headline grows with its text (a long headline wraps; it never scrolls sideways).
  useEffect(() => {
    const field = headlineRef.current
    if (field === null) return
    field.style.height = 'auto'
    field.style.height = `${field.scrollHeight}px`
  }, [fields.headline])

  const contact = effectiveContact(fields, org)
  const embargo = embargoTime === null
    ? null
    : createScenarioTimeFormatter(embargoTime, timeZone, () => '')
  const logo = org.letterhead.logo
  const logoSrc = logo === null || logo.url === failedLogoUrl
    ? undefined
    : resolveSafeMediaUrl(logo.url)
  const showReason = touched && blockedReason !== null

  const setContactField = (key: keyof ReleaseContactDto, value: string) => {
    const base: ReleaseContactDto = contact ?? { name: '', title: null, phone: null, email: null }
    const next = key === 'name' ? { ...base, name: value } : { ...base, [key]: value === '' ? null : value }
    const empty = next.name.trim() === '' && !next.title && !next.phone && !next.email
    // Cleared completely: an explicit "no contact" (or follow the org when it has none).
    onContact(empty ? (org.letterhead.defaultContact === null ? null : NO_CONTACT) : next)
  }

  return (
    <article className={styles.paper} data-testid="release-sheet">
      <header className={styles.letterhead}>
        {logoSrc !== undefined
          ? (
            // Decorative: the org name sits beside it as text. A logo that fails to load falls
            // back to the monogram, never a broken-image box.
            <img
              className={styles.logo}
              src={logoSrc}
              alt=""
              onError={() => setFailedLogoUrl(logo?.url ?? null)}
            />
          )
          : <span className={styles.monogram} aria-hidden="true">{monogramOf(org.name)}</span>}
        <div className={styles.shrinkable}>
          <h1 className={styles.orgName}>{org.name}</h1>
          {org.letterhead.address !== null
            ? <p className={styles.address}>{org.letterhead.address}</p>
            : null}
        </div>
      </header>

      <div className={styles.lineRow}>
        <p className={styles.releaseLine} data-testid="release-line">
          {embargo === null
            ? 'For immediate release'
            : (
              <>
                <FontAwesomeIcon icon={faClock} aria-hidden="true" />{' '}
                {`Embargoed \u2014 hold until ${embargo.absolute()} ${embargo.zoneName()}`}
              </>
            )}
        </p>
        <time className={styles.date} dateTime={now.toISOString()}>
          {formatScenarioTime(now, timeZone, { format: 'dateline' })}
        </time>
      </div>

      <input
        className={styles.plainInput}
        aria-label="Dateline"
        placeholder={`${org.name.toUpperCase()} \u2014`}
        maxLength={PRESS_LIMITS.datelineMaxLength}
        readOnly={locked || datelineLocked}
        value={fields.dateline}
        onChange={event => onDateline(event.target.value)}
        onBlur={onBlurSave}
      />

      <textarea
        ref={headlineRef}
        className={styles.headline}
        aria-label="Headline"
        aria-required="true"
        aria-invalid={showReason}
        aria-describedby={showReason ? headlineErrorId : undefined}
        placeholder="Headline"
        rows={1}
        readOnly={locked}
        value={fields.headline}
        onChange={event => onHeadline(event.target.value.replace(/\s*\n+\s*/g, ' '))}
        onKeyDown={event => {
          // A headline is one line of text: Enter moves on to the body instead.
          if (event.key === 'Enter') {
            event.preventDefault()
            document.querySelector<HTMLElement>('[data-testid="release-body-editable"]')?.focus()
          }
        }}
        onBlur={() => {
          setTouched(true)
          onBlurSave()
        }}
      />
      {showReason
        ? (
          <p id={headlineErrorId} className={styles.fieldError} data-testid="headline-reason">
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            {blockedReason}
          </p>
        )
        : null}

      <RichBody
        key={bodyKey}
        initialHtml={initialBodyHtml}
        editable={!locked}
        onChange={onBody}
        onBlur={onBlurSave}
        onAnnounce={onAnnounce}
      />

      {documentsAvailable
        ? (
          <PdfAttachment
            document={fields.document}
            onChange={onDocument}
            onAnnounce={onAnnounce}
            disabled={locked}
            onBusyChange={busy => onUploading?.('pdf', busy)}
            isLocked={isLocked}
          />
        )
        : null}
      <ImageAttach
        images={fields.images}
        onChange={onImages}
        onAnnounce={onAnnounce}
        disabled={locked}
        onBusyChange={busy => onUploading?.('image', busy)}
        isLocked={isLocked}
      />

      {headlineOnlyNote !== null
        ? (
          <p className={styles.note} data-testid="headline-only-note">
            <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />
            <span>{headlineOnlyNote}</span>
          </p>
        )
        : null}

      <footer className={styles.contact} aria-label="Media contact">
        <div>
          <span className={styles.kicker}>Media contact</span>
          {contact !== null && contact.name.trim() !== ''
            ? (
              <>
                <p className={styles.contactName}>
                  {contact.name}{contact.title !== null ? `, ${contact.title}` : ''}
                </p>
                {contact.phone !== null
                  ? <p className={styles.contactLine}>{contact.phone}</p>
                  : null}
                {contact.email !== null
                  ? <p className={styles.contactLine}>{contact.email}</p>
                  : null}
              </>
            )
            : <p className={styles.contactLine}>No media contact on this release.</p>}
        </div>
        {locked
          ? null
          : (
            <button
              type="button"
              className={styles.linkButton}
              aria-expanded={editingContact}
              onClick={() => setEditingContact(value => !value)}
            >
              {editingContact ? 'Done' : contact !== null && contact.name.trim() !== '' ? 'Edit contact' : 'Add a contact'}
            </button>
          )}
        {editingContact && !locked
          ? (
            <div className={styles.contactFields} role="group" aria-label="Edit media contact">
              <input
                className={styles.contactField}
                aria-label="Contact name"
                placeholder="Name"
                maxLength={PRESS_LIMITS.contactNameMaxLength}
                value={contact?.name ?? ''}
                onChange={event => setContactField('name', event.target.value)}
                onBlur={onBlurSave}
              />
              <input
                className={styles.contactField}
                aria-label="Contact title"
                placeholder="Title"
                maxLength={PRESS_LIMITS.contactTitleMaxLength}
                value={contact?.title ?? ''}
                onChange={event => setContactField('title', event.target.value)}
                onBlur={onBlurSave}
              />
              <input
                className={styles.contactField}
                aria-label="Contact phone"
                placeholder="Phone"
                inputMode="tel"
                maxLength={PRESS_LIMITS.contactPhoneMaxLength}
                value={contact?.phone ?? ''}
                onChange={event => setContactField('phone', event.target.value)}
                onBlur={onBlurSave}
              />
              <input
                className={styles.contactField}
                aria-label="Contact email"
                placeholder="Email"
                inputMode="email"
                maxLength={PRESS_LIMITS.contactEmailMaxLength}
                value={contact?.email ?? ''}
                onChange={event => setContactField('email', event.target.value)}
                onBlur={onBlurSave}
              />
            </div>
          )
          : null}
      </footer>
    </article>
  )
}
