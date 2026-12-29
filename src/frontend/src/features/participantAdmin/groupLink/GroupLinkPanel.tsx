/**
 * features/participantAdmin/groupLink/GroupLinkPanel.tsx
 * ---------------------------------------------------------------------------
 * The staff "Group link" panel (feature: easy-login, story 15): one link for the meeting
 * chat; whoever opens it types a name and is in. Staff create it, copy it, show its QR code,
 * watch how many have joined, change the limit, close or reopen it, and replace it.
 *
 * Self-contained, no props: `ParticipantAdminSurface` mounts it in the roster page's
 * `groupLinkSlot`. It renders NOTHING while the server has group links switched off (the
 * default) or does not know the endpoint, so a host without the feature shows no trace of it.
 *
 * The address is on screen on purpose: it is made to be shared, and closing or replacing it
 * is one click. It still goes in no log, toast, storage or page title.
 *
 * Accessibility: state is an icon AND words; results go to one polite live region, failures to
 * `role="alert"`; Close and Replace ask first, with focus on the panel's heading afterwards.
 *
 * World: STAFF (COBRA). Times are real time in the exercise's zone, with the zone named.
 */

import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCopy,
  faLink,
  faLock,
  faQrcode,
  faRotate,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  CobraLinkButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
  CobraTextField,
} from '@/theme/styledComponents'
import CobraStyles from '@/theme/CobraStyles'
import { resolveSafeQrDataUri } from '../cards/safeQrDataUri'
import { DayWordConfirmDialog as ConfirmDialog } from '../dayWord/DayWordConfirmDialog'
import { formatInstant } from '../dayWord/dayWordDates'
import { copyToClipboard } from '../shared/copyToClipboard'
import type { GroupLinkError } from './groupLinkService'
import {
  GROUP_LINK_HIGHEST_LIMIT,
  type GroupLinkDto,
  type GroupLinkStatusDto,
} from './types'
import { useGroupLink, type GroupLinkChange } from './useGroupLink'

function describeError(error: GroupLinkError): string {
  if (error.status === undefined) {
    return 'Could not reach the server. Check your connection and try again.'
  }
  if (error.status === 401) return 'Your staff session has ended. Sign in again.'
  if (error.status === 403) return 'Only a controller or planner on this exercise can do this.'
  return error.serverMessage ?? 'That did not work. Try again.'
}

function Notice({ tone, icon, children }: {
  readonly tone: 'success' | 'warning'
  readonly icon: IconDefinition
  readonly children: ReactNode
}) {
  return (
    <Stack
      direction="row"
      sx={{
        gap: 1,
        alignItems: 'flex-start',
        padding: '8px 12px',
        borderRadius: 1,
        bgcolor: `notifications.${tone}`,
        color: 'text.primary',
      }}
    >
      <Box component="span" sx={{ mt: '2px' }}>
        <FontAwesomeIcon icon={icon} aria-hidden />
      </Box>
      <Typography variant="body2" component="div">{children}</Typography>
    </Stack>
  )
}

function StateNotice({ status, link, timeZone }: {
  readonly status: GroupLinkStatusDto
  readonly link: GroupLinkDto
  readonly timeZone: string
}) {
  if (status.exerciseBlock === 'ended') {
    return (
      <Notice tone="warning" icon={faLock}>
        <strong>The exercise has ended.</strong> Nobody new can join.
      </Notice>
    )
  }
  if (link.state === 'closed') {
    return (
      <Notice tone="warning" icon={faLock}>
        <strong>Closed.</strong> Nobody new can join. People already in are not affected.
      </Notice>
    )
  }
  if (link.state === 'expired') {
    return (
      <Notice tone="warning" icon={faTriangleExclamation}>
        <strong>Expired</strong> on {formatInstant(link.expiresAt, timeZone)}. Reopen it to use the
        same link again.
      </Notice>
    )
  }
  if (link.joinedCount >= link.maxGuests) {
    return (
      <Notice tone="warning" icon={faTriangleExclamation}>
        <strong>Full.</strong> Raise the limit to let more people in.
      </Notice>
    )
  }
  if (status.exerciseBlock === 'notOpenYet') {
    return (
      <Notice tone="warning" icon={faTriangleExclamation}>
        <strong>Not working yet.</strong> The exercise is still being built. The link starts
        working when you stage the exercise.
      </Notice>
    )
  }
  return (
    <Notice tone="success" icon={faCircleCheck}>
      <strong>Open.</strong> Anyone with the link can join until{' '}
      {formatInstant(link.expiresAt, timeZone)}.
    </Notice>
  )
}

/** Re-keyed on the exercise, so nothing on screen survives a switch. */
export function GroupLinkPanel() {
  const { exerciseId } = useExerciseContext()
  return <GroupLinkPanelBody key={exerciseId} />
}

function GroupLinkPanelBody() {
  const headingId = useId()
  const { timeZone } = useExerciseContext()
  const { query, change } = useGroupLink()

  const [showQr, setShowQr] = useState(false)
  const [limitText, setLimitText] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [copyFailed, setCopyFailed] = useState(false)
  const [confirm, setConfirm] = useState<'close' | 'replace'>('close')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)

  const status = query.data
  // Off, an older server, or still loading: no panel, rather than one that flashes up and goes.
  if (status === undefined ? query.error?.status === 404 || query.isPending : !status.enabled) {
    return null
  }

  const link = status?.link
  const busy = change.isPending

  const run = (request: GroupLinkChange, done: string, after?: () => void) => {
    if (busy) return
    setMessage('')
    setCopyFailed(false)
    change.mutate(request, {
      onSuccess: () => {
        setMessage(done)
        after?.()
      },
      onSettled: () => {
        if (confirmOpen) {
          setConfirmOpen(false)
          // After the dialog has let go of focus.
          setTimeout(() => headingRef.current?.focus(), 0)
        }
      },
    })
  }

  const copy = async (url: string) => {
    const copied = await copyToClipboard(url)
    setCopyFailed(!copied)
    setMessage(copied ? 'Link copied. Paste it in the meeting chat.' : '')
    if (!copied) urlRef.current?.select()
  }

  const ask = (what: 'close' | 'replace') => {
    setConfirm(what)
    setConfirmOpen(true)
  }

  const limit = limitText ?? String(link?.maxGuests ?? '')
  const limitNumber = /^\d{1,3}$/.test(limit.trim()) ? Number(limit) : 0
  const limitValid = limitNumber >= 1 && limitNumber <= GROUP_LINK_HIGHEST_LIMIT
  const limitChanged = link !== undefined && limitNumber !== link.maxGuests

  const saveLimit = (event: FormEvent) => {
    event.preventDefault()
    if (!limitValid || !limitChanged) return
    run(
      { kind: 'update', update: { maxGuests: limitNumber } },
      `Limit set to ${limitNumber}.`,
      () => setLimitText(null),
    )
  }

  const qr = resolveSafeQrDataUri(link?.qrSvgDataUri)
  const admitting = link?.state === 'open'

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid="group-link-panel"
      sx={{
        border: 1,
        borderColor: 'border.main',
        borderRadius: 1,
        bgcolor: 'background.paper',
        padding: CobraStyles.Padding.MainWindow,
        maxWidth: 760,
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
        <FontAwesomeIcon icon={faLink} aria-hidden />
        <Typography
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          variant="h6"
          component="h2"
          sx={{ fontWeight: 700, outline: 'none' }}
        >
          Group link
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ mb: 1.5 }}>
        One link for everyone. Paste it in the meeting chat. Each guest types a name and is in,
        with their own account on the roster.
      </Typography>

      <Stack sx={{ gap: 1.5 }}>
        {status !== undefined && link === undefined ? (
          <Box>
            <CobraPrimaryButton
              disabled={busy}
              startIcon={<FontAwesomeIcon icon={faLink} />}
              onClick={() => run({ kind: 'create' }, 'Group link created.')}
            >
              Create group link
            </CobraPrimaryButton>
          </Box>
        ) : null}

        {status !== undefined && link !== undefined ? (
          <>
            <StateNotice status={status} link={link} timeZone={timeZone} />

            {link.joinUrl !== undefined ? (
              <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
                <CobraTextField
                  label="Link to share"
                  value={link.joinUrl}
                  inputRef={urlRef}
                  onFocus={event => event.target.select()}
                  slotProps={{ htmlInput: { readOnly: true, spellCheck: false } }}
                  sx={{ flex: '1 1 260px' }}
                />
                <CobraPrimaryButton
                  startIcon={<FontAwesomeIcon icon={faCopy} />}
                  onClick={() => void copy(link.joinUrl ?? '')}
                >
                  Copy link
                </CobraPrimaryButton>
                {qr !== undefined ? (
                  <CobraSecondaryButton
                    aria-expanded={showQr}
                    startIcon={<FontAwesomeIcon icon={faQrcode} />}
                    onClick={() => setShowQr(shown => !shown)}
                  >
                    {showQr ? 'Hide QR code' : 'Show QR code'}
                  </CobraSecondaryButton>
                ) : null}
              </Stack>
            ) : (
              <Notice tone="warning" icon={faTriangleExclamation}>
                {link.needsReplace
                  ? 'This link can no longer be shown. Replace it to get a new one.'
                  : 'No link can be shown until an administrator sets the site address.'}
              </Notice>
            )}

            {showQr && qr !== undefined ? (
              <Box
                component="img"
                src={qr}
                alt="QR code for the group link"
                sx={{ width: 240, height: 240, maxWidth: '100%', bgcolor: 'common.white' }}
              />
            ) : null}

            <Stack
              component="form"
              direction="row"
              onSubmit={saveLimit}
              sx={{ gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <Typography
                variant="subtitle1"
                component="p"
                data-testid="group-link-count"
                sx={{ fontWeight: 700, minWidth: 130 }}
              >
                {link.joinedCount} of {link.maxGuests} joined
              </Typography>
              <CobraTextField
                label="Limit"
                value={limit}
                error={!limitValid}
                helperText={limitValid ? undefined : `1 to ${GROUP_LINK_HIGHEST_LIMIT}`}
                onChange={event => setLimitText(event.target.value)}
                slotProps={{ htmlInput: { inputMode: 'numeric', maxLength: 3 } }}
                sx={{ width: 110 }}
              />
              {limitChanged ? (
                <CobraSecondaryButton type="submit" disabled={busy || !limitValid}>
                  Save limit
                </CobraSecondaryButton>
              ) : null}
            </Stack>

            <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap' }}>
              {admitting ? (
                <CobraSecondaryButton
                  disabled={busy}
                  startIcon={<FontAwesomeIcon icon={faLock} />}
                  onClick={() => ask('close')}
                >
                  Close link
                </CobraSecondaryButton>
              ) : (
                <CobraPrimaryButton
                  disabled={busy}
                  onClick={() => run({ kind: 'update', update: { open: true } }, 'Link reopened.')}
                >
                  Reopen link
                </CobraPrimaryButton>
              )}
              <CobraLinkButton
                disabled={busy}
                startIcon={<FontAwesomeIcon icon={faRotate} />}
                onClick={() => ask('replace')}
              >
                Replace link
              </CobraLinkButton>
            </Stack>

            <Typography variant="body2" sx={{ color: 'text.muted' }}>
              Trying it yourself? Use a private window, or it signs you out here.
            </Typography>
          </>
        ) : null}

        <Typography
          role="status"
          variant="body2"
          sx={{ fontWeight: 600, color: 'success.main', '&:empty': { display: 'none' } }}
        >
          {message}
        </Typography>

        {copyFailed ? (
          <Notice tone="warning" icon={faTriangleExclamation}>
            The browser would not copy it. The link is selected: press Ctrl+C or Cmd+C.
          </Notice>
        ) : null}

        {change.isError || query.isError ? (
          <Stack role="alert" direction="row" sx={{ gap: 1, alignItems: 'center', color: 'error.main' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {change.isError
                ? describeError(change.error)
                : `The group link could not be ${status ? 'refreshed' : 'loaded'}. ${
                  query.error ? describeError(query.error) : ''}`}
            </Typography>
            {change.isError ? null : (
              <CobraLinkButton onClick={() => void query.refetch()}>Try again</CobraLinkButton>
            )}
          </Stack>
        ) : null}
      </Stack>

      <ConfirmDialog
        open={confirmOpen}
        title={confirm === 'close' ? 'Close the group link?' : 'Replace the group link?'}
        confirmLabel={confirm === 'close' ? 'Close link' : 'Replace link'}
        pending={busy}
        onCancel={() => {
          setConfirmOpen(false)
          setTimeout(() => headingRef.current?.focus(), 0)
        }}
        onConfirm={() => (confirm === 'close'
          ? run({ kind: 'update', update: { open: false } }, 'Link closed. Nobody new can join.')
          : run({ kind: 'replace' }, 'New link created. The old one no longer works.'))}
      >
        {confirm === 'close'
          ? 'Nobody new can join. People already in stay in. You can reopen it at any time.'
          : 'The link you already shared stops working, so you will need to share the new one. '
            + 'People already in stay in.'}
      </ConfirmDialog>
    </Box>
  )
}
