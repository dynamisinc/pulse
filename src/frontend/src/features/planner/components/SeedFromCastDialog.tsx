/**
 * features/planner/components/SeedFromCastDialog.tsx
 * ---------------------------------------------------------------------------
 * The "Seed from cast" dialog of the planner Personas panel (persona-management story 02, #54;
 * COR-021). STAFF world: COBRA dialog, FontAwesome only, MUI 9 `sx`-only.
 *
 * FLOW. Pick a NON-archived cast of the organization (archived casts are not offered; the server
 * also refuses one). The chosen cast's members load (`getCast`) and a PREVIEW is computed in the
 * client (there is no dry-run route) from the cast detail and the exercise's persona list
 * (archived personas included, as the server counts them): each member in cast order is either
 * "will create" or "will skip", the skip reason in WORDS ("already in this exercise" when a
 * persona with that handle exists, case-insensitively; "template archived"). The "Include these
 * personas in the AI cast" checkbox is OFF by default (a seeded persona then joins the AI cast;
 * a bound or archived persona never does). One action, "Seed personas". The result then lists
 * what was created and what was skipped, in words, in a polite `role="status"` region; a refusal
 * (lifecycle, archived cast, 403...) shows the server's sentence in a `role="alert"`.
 *
 * Lifecycle gating (build / staged only) is the PANEL's job (it shows the reason instead of
 * opening this dialog); the server's 409 is still shown here if the exercise moved meanwhile.
 * Seeding never edits an existing persona (add-missing-only; staff edits win).
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Box,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Typography,
} from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBan,
  faCircleCheck,
  faCircleNotch,
  faPlus,
  faTriangleExclamation,
  faUsersRectangle,
} from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { STAFF_FIELD_SX } from '@/features/controller/personaEdit/personaEditStyles'
import { useStaffPersonas } from '@/features/personas'
import { usePersonaCasts } from '@/features/personaLibrary/hooks/usePersonaCasts'
import { getCast, toCastError } from '@/features/personaLibrary/services/castService'
import type { CastDetail, SeedResult } from '@/features/personaLibrary/types/cast'
import { previewSeed } from '../seedFromCast'
import { useSeedFromCast } from '../hooks/useSeedFromCast'

export interface SeedFromCastDialogProps {
  readonly onClose: () => void
  /** Called once with the result after a successful seed (the panel announces it). */
  readonly onSeeded?: (result: SeedResult) => void
}

export function SeedFromCastDialog({ onClose, onSeeded }: SeedFromCastDialogProps) {
  const titleId = useId()
  const { casts, loading: castsLoading, error: castsError } = usePersonaCasts()
  // Archived personas count too: the server skips a handle used by ANY persona of the exercise.
  const { personas } = useStaffPersonas(true)
  const { seed, busy, error, clearError } = useSeedFromCast()
  const [castId, setCastId] = useState('')
  const [detail, setDetail] = useState<CastDetail | null>(null)
  const [detailError, setDetailError] = useState<string | undefined>(undefined)
  const [includeInAiCast, setIncludeInAiCast] = useState(false)
  const [result, setResult] = useState<SeedResult | null>(null)

  // After Seed the control that had focus is gone (form unmounted / button disabled): focus moves
  // to the result summary on success, to the error message on failure.
  const resultRef = useRef<HTMLElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (result !== null) resultRef.current?.focus()
  }, [result])
  useEffect(() => {
    if (error !== undefined) errorRef.current?.focus()
  }, [error])

  const available = casts.filter(cast => !cast.archived)

  useEffect(() => {
    if (castId === '') return undefined
    let cancelled = false
    getCast(castId)
      .then(loaded => {
        if (cancelled) return
        setDetail(loaded)
        setDetailError(undefined)
      })
      .catch((failure: unknown) => {
        if (cancelled) return
        setDetail(null)
        setDetailError(toCastError(failure).message)
      })
    return () => {
      cancelled = true
    }
  }, [castId])

  const shown = castId !== '' && detail?.id === castId ? detail : null
  const rows = useMemo(
    () => shown === null
      ? []
      : previewSeed(shown.members, new Set(personas.map(persona => persona.handle.toLowerCase()))),
    [shown, personas],
  )
  const willCreate = rows.filter(row => row.skipReason === undefined)
  const willSkip = rows.filter(row => row.skipReason !== undefined)

  const submit = async () => {
    if (busy || shown === null || result !== null) return
    const outcome = await seed(shown.id, includeInAiCast)
    if (outcome !== undefined) {
      setResult(outcome)
      onSeeded?.(outcome)
    }
  }

  return (
    <Dialog
      open
      onClose={(_event, reason) => {
        if (!busy && reason === 'escapeKeyDown') onClose()
      }}
      maxWidth="md"
      fullWidth
      scroll="paper"
      transitionDuration={0}
      aria-labelledby={titleId}
    >
      <DialogTitle id={titleId} sx={{ fontSize: 18, fontWeight: 700, pb: 0.5 }}>
        Seed from cast
      </DialogTitle>
      <DialogContent dividers sx={{ padding: CobraStyles.Padding.DialogContent }}>
        <Stack sx={{ gap: CobraStyles.Spacing.FormFields }}>
          <Typography variant="body2">
            Creates a persona for each template in the cast that this exercise does not have yet.
            Personas already here, archived ones included, are left exactly as they are.
          </Typography>

          {result === null ? (
            <>
              <CobraTextField
                label="Cast"
                select
                size="small"
                sx={STAFF_FIELD_SX}
                fullWidth
                disabled={busy || castsLoading}
                value={castId}
                onChange={event => {
                  clearError()
                  setDetail(null)
                  setDetailError(undefined)
                  setCastId(event.target.value)
                }}
                helperText={
                  castsError !== undefined && castsError !== null && casts.length === 0
                    ? 'The casts could not be loaded.'
                    : !castsLoading && available.length === 0
                      ? 'There is no active cast. Create one in the Persona library.'
                      : 'Archived casts are not offered.'
                }
                slotProps={{
                  select: { native: true },
                  htmlInput: { 'data-testid': 'seed-cast-select' },
                  inputLabel: { shrink: true },
                }}
              >
                <option value="">Choose a cast</option>
                {available.map(cast => (
                  <option key={cast.id} value={cast.id}>
                    {cast.name} ({cast.memberCount} {cast.memberCount === 1 ? 'template' : 'templates'})
                  </option>
                ))}
              </CobraTextField>

              {castId !== '' && shown === null && detailError === undefined ? (
                <Stack role="status" direction="row" sx={{ gap: 1, alignItems: 'center' }}>
                  <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
                  <Typography variant="body2">Loading the cast&hellip;</Typography>
                </Stack>
              ) : null}
              {detailError !== undefined ? (
                <Stack role="alert" direction="row" sx={{ gap: 0.75, color: 'notifications.errorText' }}>
                  <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                  <Typography variant="body2">{detailError}</Typography>
                </Stack>
              ) : null}

              {shown !== null ? (
                <Box data-testid="seed-preview" role="group" aria-label="What seeding will do">
                  <Typography
                    component="h3"
                    sx={{ fontSize: 14, fontWeight: 700 }}
                    data-testid="seed-preview-summary"
                  >
                    Will create {willCreate.length}, will skip {willSkip.length}
                  </Typography>
                  <Stack component="ul" sx={{ m: 0, mt: 0.5, p: 0, listStyle: 'none', gap: 0.25 }}>
                    {rows.map(row => (
                      <Stack
                        component="li"
                        key={row.member.id}
                        direction="row"
                        data-testid={`seed-preview-${row.member.id}`}
                        sx={{ gap: 0.75, alignItems: 'center', fontSize: 13 }}
                      >
                        <FontAwesomeIcon
                          icon={row.skipReason === undefined ? faPlus : faBan}
                          aria-hidden
                        />
                        <span>{row.member.displayName} (@{row.member.handle})</span>
                        <span>
                          {row.skipReason === undefined ? 'will create' : `will skip: ${row.skipReason}`}
                        </span>
                      </Stack>
                    ))}
                  </Stack>
                </Box>
              ) : null}

              <FormControlLabel
                control={
                  <Checkbox
                    checked={includeInAiCast}
                    disabled={busy}
                    onChange={event => setIncludeInAiCast(event.target.checked)}
                  />
                }
                label="Include these personas in the AI cast"
              />
              <Typography variant="body2" sx={{ mt: -1.5, color: 'text.secondary' }}>
                Off by default. When on, the AI engine may post as the personas this seed creates.
                You can change any persona&apos;s AI cast setting later.
              </Typography>
            </>
          ) : (
            <Box role="status" aria-live="polite" data-testid="seed-result">
              <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
                <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
                <Typography
                  ref={resultRef}
                  tabIndex={-1}
                  sx={{ fontWeight: 700, outline: 'none' }}
                  data-testid="seed-result-summary"
                >
                  Created {result.created.length}, skipped {result.skipped.length}.
                </Typography>
              </Stack>
              {result.created.length > 0 ? (
                <>
                  <Typography component="h3" sx={{ fontSize: 14, fontWeight: 700, mt: 1 }}>Created</Typography>
                  <Stack component="ul" sx={{ m: 0, pl: 2.5 }} data-testid="seed-result-created">
                    {result.created.map(entry => (
                      <li key={entry.personaId}>{entry.displayName} (@{entry.handle})</li>
                    ))}
                  </Stack>
                </>
              ) : null}
              {result.skipped.length > 0 ? (
                <>
                  <Typography component="h3" sx={{ fontSize: 14, fontWeight: 700, mt: 1 }}>Skipped</Typography>
                  <Stack component="ul" sx={{ m: 0, pl: 2.5 }} data-testid="seed-result-skipped">
                    {result.skipped.map(entry => (
                      <li key={entry.templateId}>@{entry.handle}: {entry.reason}</li>
                    ))}
                  </Stack>
                </>
              ) : null}
            </Box>
          )}

          <Box
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            sx={{ outline: 'none' }}
            data-testid="seed-error"
          >
            {error !== undefined ? (
              <Stack
                direction="row"
                sx={{ gap: 0.75, alignItems: 'flex-start', color: 'notifications.errorText' }}
              >
                <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                <Typography variant="body2">{error}</Typography>
              </Stack>
            ) : null}
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ padding: CobraStyles.Padding.DialogContent, gap: 1 }}>
        <CobraLinkButton disabled={busy} onClick={onClose} data-testid="seed-close">
          {result !== null ? 'Close' : 'Cancel'}
        </CobraLinkButton>
        {result === null ? (
          <CobraPrimaryButton
            disabled={busy || shown === null}
            data-testid="seed-submit"
            onClick={() => void submit()}
            startIcon={
              <FontAwesomeIcon icon={busy ? faCircleNotch : faUsersRectangle} spin={busy} />
            }
          >
            {busy ? 'Seeding…' : 'Seed personas'}
          </CobraPrimaryButton>
        ) : null}
      </DialogActions>
    </Dialog>
  )
}
