/**
 * features/press/composer/publish/ConfirmReleaseSheet.tsx
 * ---------------------------------------------------------------------------
 * THE ONE CONFIRMATION (press-room story 08; D4-002): a labelled modal that restates what is
 * about to happen (a bottom sheet on a phone, a centred card from 640px). It is also the
 * single confirm of "Cancel embargo". Nothing is sent until its confirm button is used;
 * Escape, the scrim and the cancel button send nothing.
 *
 * NFR-001: focus moves into the dialog, is trapped there and returns to the control that
 * opened it (`useFocusTrap`, which stands aside for the shell's own overlay, as does Escape).
 * While a request is in flight both buttons are `aria-disabled` (focus is kept) and the
 * dialog cannot be dismissed.
 *
 * It is portalled to `document.body` (the panel is a sticky stacking context), so it mounts
 * its own `wire-room` skin scope. Like the social viewer it stays UNDER the shell: between the
 * EXERCISE banners and below an active alert, with the alert bar, the pause / EndEx overlay and
 * the break-fiction layer all above it. World: participant. No COBRA, no MUI components.
 */

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { hasOtherModalMounted } from '@/core/a11y/modalPriority'
import { OutletSkinScope } from '@/features/channels/skin'
import { SHELL_Z } from '@/features/participant-shell/mountContract'
import { useFocusTrap } from '@/features/social/components/media/useFocusTrap'
import styles from './publish.module.css'

const WIRE_ROOM_OUTLET = { slug: 'wire-room', skinKey: 'wire-room', skinOverrides: null } as const

export interface ConfirmRow {
  readonly label: string
  readonly value: string
}

export interface ConfirmReleaseSheetProps {
  readonly title: string
  readonly rows: readonly ConfirmRow[]
  /** Plain sentences about consequences (not yet public, approvers notified, ...). */
  readonly notes: readonly string[]
  /** Things the author should notice before confirming (icon + text). */
  readonly warnings?: readonly string[]
  readonly confirmLabel: string
  readonly cancelLabel: string
  readonly sending: boolean
  readonly returnFocusTo: HTMLElement | null
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function ConfirmReleaseSheet(props: ConfirmReleaseSheetProps) {
  return createPortal(
    <OutletSkinScope outlet={WIRE_ROOM_OUTLET}>
      <Dialog {...props} />
    </OutletSkinScope>,
    document.body,
  )
}

function Dialog({
  title, rows, notes, warnings = [], confirmLabel, cancelLabel, sending, returnFocusTo,
  onConfirm, onCancel,
}: ConfirmReleaseSheetProps) {
  const titleId = useId()
  const bodyId = useId()
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap(ref, { returnFocusTo })

  const cancelRef = useRef(onCancel)
  const sendingRef = useRef(sending)
  useEffect(() => {
    cancelRef.current = onCancel
    sendingRef.current = sending
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const dialog = ref.current
      if (event.key !== 'Escape' || dialog === null || hasOtherModalMounted(dialog)) return
      event.preventDefault()
      if (!sendingRef.current) cancelRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const body: ReactNode = (
    <div id={bodyId}>
      <dl className={styles.restate}>
        {rows.map(row => (
          <div key={row.label} className={styles.restateRow}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      {notes.map(note => <p key={note} className={styles.dialogNote}>{note}</p>)}
      {warnings.map(warning => (
        <p key={warning} className={styles.warning}>
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          <span>{warning}</span>
        </p>
      ))}
    </div>
  )

  return (
    <div
      className={styles.scrim}
      data-testid="confirm-scrim"
      style={{ zIndex: SHELL_Z.alertBar - 1 }}
      onMouseDown={event => {
        if (event.target === event.currentTarget && !sending) onCancel()
      }}
    >
      <div
        ref={ref}
        role="dialog"
        // The composer tells this confirm from the shell's own dialogs by it.
        data-release-confirm
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className={styles.dialog}
      >
        <h2 id={titleId} className={styles.dialogTitle}>{title}</h2>
        {body}
        <div className={styles.dialogActions}>
          <button
            type="button"
            className={styles.primary}
            aria-disabled={sending}
            onClick={() => { if (!sending) onConfirm() }}
          >
            {sending ? 'Sending\u2026' : confirmLabel}
          </button>
          <button
            type="button"
            className={styles.secondary}
            aria-disabled={sending}
            onClick={() => { if (!sending) onCancel() }}
          >
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
