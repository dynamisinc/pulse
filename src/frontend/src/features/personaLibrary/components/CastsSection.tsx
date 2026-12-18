/**
 * features/personaLibrary/components/CastsSection.tsx
 * ---------------------------------------------------------------------------
 * The CASTS section of the Persona library page (persona-management story 02, #54; COR-021).
 * STAFF world: COBRA components, FontAwesome only, MUI 9 `sx`-only. Org-level, like the template
 * table above it.
 *
 * Lists the organization's casts (name, description, member count, and "Archived" in words with an
 * icon; the server sends archived last), with New cast / Edit / Archive / Restore for a session
 * offered the library's write controls (`useCanWriteLibrary`). A read-only session sees the list
 * and no write control at all (the page's note says why). Archive asks first and says what
 * happens (an archived cast cannot be used to seed; restorable). Successes are announced in a
 * polite `role="status"` region; failures (the server's sentence verbatim) in a `role="alert"`.
 * Cast edits are outside any exercise: no telemetry event (like templates).
 */

import { useId, useState } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBoxArchive,
  faBoxOpen,
  faCircleCheck,
  faCircleNotch,
  faPenToSquare,
  faPlus,
  faTriangleExclamation,
  faUsersRectangle,
} from '@fortawesome/free-solid-svg-icons'
import { CobraSecondaryButton } from '@/theme/styledComponents'
import { ArchiveConfirmDialog } from '@/features/controller/personaEdit/ArchiveConfirmDialog'
import { invalidateCasts, usePersonaCasts } from '../hooks/usePersonaCasts'
import { useCanWriteLibrary } from '../hooks/useCanWriteLibrary'
import { archiveCast, restoreCast, toCastError } from '../services/castService'
import type { CastSummary } from '../types/cast'
import { CastEditorDialog } from './CastEditorDialog'

const CELL_SX = { padding: '6px 8px', borderBottom: '1px solid', borderColor: 'divider' } as const
const HEAD_CELL_SX = { ...CELL_SX, textAlign: 'left', fontSize: 12, fontWeight: 700 } as const

export function CastsSection() {
  const headingId = useId()
  const canWrite = useCanWriteLibrary()
  const { casts, loading, error } = usePersonaCasts()
  const [announcement, setAnnouncement] = useState('')
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ readonly cast?: CastSummary } | null>(null)
  const [archiving, setArchiving] = useState<CastSummary | null>(null)
  const [archiveError, setArchiveError] = useState<string | undefined>(undefined)

  const restore = async (cast: CastSummary) => {
    setBusy(true)
    setActionError(undefined)
    try {
      await restoreCast(cast.id)
      invalidateCasts()
      setAnnouncement(`Restored the cast ${cast.name}.`)
    } catch (failure) {
      setActionError(toCastError(failure).message)
    } finally {
      setBusy(false)
    }
  }

  const confirmArchive = async () => {
    if (archiving === null) return
    setBusy(true)
    setArchiveError(undefined)
    try {
      await archiveCast(archiving.id)
      invalidateCasts()
      setAnnouncement(`Archived the cast ${archiving.name}.`)
      setArchiving(null)
    } catch (failure) {
      setArchiveError(toCastError(failure).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box component="section" aria-labelledby={headingId} data-testid="library-casts" sx={{ mt: 4 }}>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        <FontAwesomeIcon icon={faUsersRectangle} aria-hidden />
        <Typography id={headingId} variant="h6" component="h2" sx={{ fontWeight: 700 }}>
          Casts
        </Typography>
        <Box sx={{ flex: 1 }} />
        {canWrite ? (
          <CobraSecondaryButton
            size="small"
            aria-haspopup="dialog"
            data-testid="cast-new"
            onClick={() => setEditor({})}
            startIcon={<FontAwesomeIcon icon={faPlus} />}
            sx={{ fontSize: 12, whiteSpace: 'nowrap' }}
          >
            New cast
          </CobraSecondaryButton>
        ) : null}
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
        A cast is a named, ordered set of your templates. A planner seeds an exercise from one in a
        single action while the exercise is in build or staged; a re-seed only adds the personas
        that are missing.
      </Typography>

      <Box role="status" aria-live="polite" data-testid="casts-status" sx={{ mt: 1 }}>
        {announcement !== '' ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
            <Typography variant="body2">{announcement}</Typography>
          </Stack>
        ) : null}
      </Box>
      <Box role="alert" data-testid="casts-action-error">
        {actionError !== undefined ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center', color: 'notifications.errorText' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            <Typography variant="body2">{actionError}</Typography>
          </Stack>
        ) : null}
      </Box>

      {loading && casts.length === 0 ? (
        <Stack role="status" direction="row" sx={{ gap: 1, mt: 2, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
          <Typography variant="body2">Loading the casts&hellip;</Typography>
        </Stack>
      ) : error !== undefined && error !== null && casts.length === 0 ? (
        <Stack
          role="alert"
          direction="row"
          sx={{ gap: 1, mt: 2, color: 'notifications.errorText', alignItems: 'center' }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          <Typography variant="body2">The casts could not be loaded.</Typography>
        </Stack>
      ) : casts.length === 0 ? (
        <Typography variant="body2" sx={{ mt: 2 }} data-testid="casts-empty">
          No casts yet.{canWrite ? ' Use New cast to group templates for seeding.' : ''}
        </Typography>
      ) : (
        <Box sx={{ overflowX: 'auto', mt: 1 }}>
          <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse' }}>
            <Box
              component="caption"
              sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden',
                clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}
            >
              Persona casts in the library
            </Box>
            <thead>
              <tr>
                {['Cast', 'Description', 'Templates', ...(canWrite ? ['Actions'] : [])].map(heading => (
                  <Box component="th" scope="col" key={heading} sx={HEAD_CELL_SX}>{heading}</Box>
                ))}
              </tr>
            </thead>
            <tbody>
              {casts.map(cast => (
                <Box
                  component="tr"
                  key={cast.id}
                  data-testid={`cast-row-${cast.id}`}
                  sx={{ '& td, & th': CELL_SX, fontSize: 13, verticalAlign: 'top' }}
                >
                  <Box component="th" scope="row" sx={{ textAlign: 'left', fontWeight: 600 }}>
                    <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span>{cast.name}</span>
                      {cast.archived ? (
                        <Stack
                          direction="row"
                          component="span"
                          data-testid={`cast-archived-${cast.id}`}
                          sx={{ gap: 0.5, alignItems: 'center', fontWeight: 400, fontStyle: 'italic' }}
                        >
                          <FontAwesomeIcon icon={faBoxArchive} aria-hidden />
                          Archived
                        </Stack>
                      ) : null}
                    </Stack>
                  </Box>
                  <td>{cast.description}</td>
                  <td data-testid={`cast-count-${cast.id}`}>
                    {cast.memberCount} {cast.memberCount === 1 ? 'template' : 'templates'}
                  </td>
                  {canWrite ? (
                    <td>
                      <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap' }}>
                        <CobraSecondaryButton
                          size="small"
                          disabled={busy}
                          aria-label={`Edit the cast ${cast.name}`}
                          data-testid={`cast-edit-${cast.id}`}
                          onClick={() => setEditor({ cast })}
                          startIcon={<FontAwesomeIcon icon={faPenToSquare} />}
                          sx={{ fontSize: 12 }}
                        >
                          Edit
                        </CobraSecondaryButton>
                        {cast.archived ? (
                          <CobraSecondaryButton
                            size="small"
                            disabled={busy}
                            aria-label={`Restore the cast ${cast.name}`}
                            data-testid={`cast-restore-${cast.id}`}
                            onClick={() => void restore(cast)}
                            startIcon={<FontAwesomeIcon icon={faBoxOpen} />}
                            sx={{ fontSize: 12 }}
                          >
                            Restore
                          </CobraSecondaryButton>
                        ) : (
                          <CobraSecondaryButton
                            size="small"
                            disabled={busy}
                            aria-label={`Archive the cast ${cast.name}`}
                            data-testid={`cast-archive-${cast.id}`}
                            onClick={() => {
                              setArchiveError(undefined)
                              setArchiving(cast)
                            }}
                            startIcon={<FontAwesomeIcon icon={faBoxArchive} />}
                            sx={{ fontSize: 12 }}
                          >
                            Archive
                          </CobraSecondaryButton>
                        )}
                      </Stack>
                    </td>
                  ) : null}
                </Box>
              ))}
            </tbody>
          </Box>
        </Box>
      )}

      {editor !== null ? (
        <CastEditorDialog
          {...(editor.cast !== undefined ? { cast: editor.cast } : {})}
          onClose={() => setEditor(null)}
          onSaved={saved => setAnnouncement(
            editor.cast !== undefined
              ? `Saved changes to the cast ${saved.name}.`
              : `Created the cast ${saved.name}.`,
          )}
        />
      ) : null}

      <ArchiveConfirmDialog
        open={archiving !== null}
        title={`Archive the cast ${archiving?.name ?? ''}?`}
        body={
          <Typography variant="body2">
            An archived cast cannot be used to seed an exercise. Personas already seeded from it
            are not affected, and the templates stay in the library. You can restore the cast any
            time.
          </Typography>
        }
        confirmLabel="Archive cast"
        busy={busy}
        error={archiveError}
        onConfirm={() => void confirmArchive()}
        onCancel={() => setArchiving(null)}
      />
    </Box>
  )
}
