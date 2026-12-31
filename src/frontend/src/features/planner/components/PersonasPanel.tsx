/**
 * features/planner/components/PersonasPanel.tsx
 * ---------------------------------------------------------------------------
 * The planner "Personas" section of Exercise Settings (persona-management story 03, #55). STAFF
 * world: COBRA components, FontAwesome only, MUI 9 `sx`-only. Self-contained (own hook, own
 * states, no props), mounted from the page's `SECTIONS` registry like the other panels.
 *
 * WHAT IT DOES. Lists the personas of the planner's CURRENT exercise (`useStaffPersonas()`,
 * exercise-scoped by the staff session, never another exercise's) in a dense table — avatar or
 * initials, display name, @handle, type, verified and "created by staff" each as icon + WORDS
 * (never colour alone, NFR-001) — with a filter box, a "New persona" button (the SAME
 * `PersonaCreateButton` the console's Ctrl+K search uses) and a per-row "Edit" that opens the
 * SAME `PersonaEditDialog` the console uses. A staff-created persona's handle is editable there
 * until first use.
 *
 * Reuse, not a fork: both dialogs run their save flow through the hooks that invalidate the
 * persona reads (so this list refreshes on its own) and emit the one `steering_action`. The
 * console's active-persona context does not exist on this page; the hooks tolerate that
 * (`useOptionalActivePersona`). The create/edit buttons hide for a session that cannot author
 * content (`useCanEditContent`); the rows still list (read-only view).
 *
 * ## Archive, restore, Save to library (persona-management story 01, #53)
 * Each row also offers Archive (or Restore, for an archived persona) and **Save to library** (a
 * new org template built from the persona; a snapshot, never linked). "Show archived" (off by
 * default; the server list omits archived personas) lists archived ones, marked "Archived" in
 * words with an icon. Archive asks first and says what happens (hidden from search and MSEL
 * import, its posts stay, restorable); the server's 409 ("... a participant's account and cannot
 * be archived.") appears in that dialog verbatim. The console hook emits one `steering_action`
 * per action (`persona_archive` / `persona_restore` / `persona_save_template`) and, on archive,
 * clears the persona from the console's active/recent/pinned state. A link opens the org-level
 * Persona library page.
 *
 * ## Engine cast toggle (persona-management story 07, #971)
 * Each row also carries an "Include in AI cast" switch (`PersonaCastToggle`): whether the AI
 * engine posts as the persona. It states "In AI cast" / "Not in AI cast" in words, is disabled
 * with a reason for an archived persona, shows the server's refusal beside itself, and hides when
 * the backend does not send `castable`. The hook emits one
 * `steering_action` `persona_cast_toggle` per flip.
 *
 * ## Seed from cast (persona-management story 02, #54)
 * "Seed from cast" (`SeedFromCastDialog`) creates a persona for each template of an organization
 * cast the exercise does not have yet (add-missing-only), with a client-side preview and an
 * "Include these personas in the AI cast" checkbox (off by default). It is offered only while the
 * exercise is in build or staged (read off the exercise scope's status); otherwise the button is
 * disabled and the reason is shown in words. The hook emits one `steering_action`
 * `persona_cast_seed` and refreshes the persona list.
 *
 * ## Backdated history (persona-management story 04, #56)
 * Each row also has a **History** button (`PersonaHistoryButton`) opening the dialog that lists the
 * persona's backdated posts, adds one, or generates reviewed AI drafts. Available in build or staged.
 *
 * Successes are announced in a polite `role="status"` region; the dialogs own their own errors.
 */

import { useId, useMemo, useRef, useState, type InputHTMLAttributes } from 'react'
import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBoxArchive,
  faBoxOpen,
  faBookBookmark,
  faCircleCheck,
  faCircleNotch,
  faCircleInfo,
  faCircleXmark,
  faMagnifyingGlass,
  faPenToSquare,
  faTriangleExclamation,
  faUserPen,
  faUsers,
  faUsersRectangle,
} from '@fortawesome/free-solid-svg-icons'
import CobraStyles from '@/theme/CobraStyles'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { useStaffPersonas, type StaffPersona } from '@/features/personas'
import { useCanEditContent } from '@/features/controller/access/useCanControl'
import { PersonaCreateButton, PersonaEditDialog } from '@/features/controller/personaEdit'
import { PersonaHistoryButton } from '@/features/controller/personaEdit/PersonaHistoryButton'
import { PersonaCastToggle } from '@/features/controller/personaEdit/PersonaCastToggle'
import { ArchiveConfirmDialog } from '@/features/controller/personaEdit/ArchiveConfirmDialog'
import { usePersonaLifecycle } from '@/features/controller/personaEdit/usePersonaLifecycle'
import { PersonaLibraryLink } from '@/features/personaLibrary/components/PersonaLibraryLink'
import { useCanWriteLibrary } from '@/features/personaLibrary/hooks/useCanWriteLibrary'
import { PERSONA_TYPE_OPTIONS } from '@/features/controller/personaEdit/personaCreateForm'
import { resolveSafeMediaUrl } from '@/features/social/components/media/safeMediaUrl'
import { CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { seedUnavailableReason } from '../seedFromCast'
import { SeedFromCastDialog } from './SeedFromCastDialog'

const TYPE_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  PERSONA_TYPE_OPTIONS.map(option => [option.value, option.label]),
)

/** True when the persona matches the filter text (name, handle or type label). */
function matches(persona: StaffPersona, query: string): boolean {
  if (query === '') return true
  const haystack = [
    persona.displayName,
    persona.handle,
    TYPE_LABEL[persona.personaType] ?? persona.personaType,
  ].join(' ').toLowerCase()
  return haystack.includes(query)
}

/** Avatar image when there is a safe URL, else the persona's initials. Decorative. */
function MiniAvatar({ persona }: { persona: StaffPersona }) {
  const url = resolveSafeMediaUrl(persona.avatarUrl)
  return (
    <Box
      aria-hidden
      sx={{
        width: 28,
        height: 28,
        borderRadius: '50%',
        overflow: 'hidden',
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'grey.200',
        color: 'text.primary',
        fontSize: 11,
        fontWeight: 700,
      }}
    >
      {url !== undefined ? (
        <Box component="img" src={url} alt="" sx={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      ) : (
        persona.initials
      )}
    </Box>
  )
}

const CELL_SX = { padding: '6px 8px', borderBottom: '1px solid', borderColor: 'divider' } as const

export function PersonasPanel() {
  const headingId = useId()
  const [showArchived, setShowArchived] = useState(false)
  const { personas, loading, error } = useStaffPersonas(showArchived)
  const canEdit = useCanEditContent()
  const canSaveToLibrary = useCanWriteLibrary()
  const lifecycle = usePersonaLifecycle()
  const seedReasonId = useId()
  const seedUnavailable = seedUnavailableReason(useOptionalExerciseContext()?.status)
  const [seeding, setSeeding] = useState(false)
  const [archiving, setArchiving] = useState<StaffPersona | null>(null)
  const [filter, setFilter] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const [editing, setEditing] = useState<StaffPersona | null>(null)
  const tableRef = useRef<HTMLDivElement>(null)
  const lastEditedId = useRef<string | null>(null)

  const query = filter.trim().toLowerCase()
  const rows = useMemo(
    () => [...personas]
      // The staff list already omits archived personas; this also covers a stale list that
      // still holds one right after the filter is turned off.
      .filter(persona => showArchived || persona.archived !== true)
      .filter(persona => matches(persona, query))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [personas, query, showArchived],
  )

  const closeEdit = () => {
    setEditing(null)
    // Focus returns to the row's Edit button (the dialog's own restore lands on <body> once the
    // row re-renders after the save).
    const id = lastEditedId.current
    if (id !== null) {
      queueMicrotask(() => {
        tableRef.current
          ?.querySelector<HTMLButtonElement>(`[data-testid="persona-row-edit-${CSS.escape(id)}"]`)
          ?.focus()
      })
    }
  }

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid="personas-panel"
      sx={{ padding: CobraStyles.Padding.MainWindow, maxWidth: 1040 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        <FontAwesomeIcon icon={faUsers} aria-hidden />
        <Typography id={headingId} variant="h6" component="h2" sx={{ fontWeight: 700 }}>
          Personas
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
        The accounts participants see in this exercise. A new persona appears for participants as
        soon as you create it. The AI posts as it only if you turn on Include in AI cast.
      </Typography>

      <Stack direction="row" sx={{ gap: 1.5, mt: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <CobraTextField
          id="personas-filter"
          size="small"
          placeholder="Filter by name, handle or type…"
          autoComplete="off"
          value={filter}
          onChange={event => setFilter(event.target.value)}
          sx={{ minWidth: 280 }}
          slotProps={{
            input: {
              startAdornment: (
                <Box component="span" aria-hidden sx={{ mr: 1, display: 'inline-flex', opacity: 0.6 }}>
                  <FontAwesomeIcon icon={faMagnifyingGlass} size="xs" />
                </Box>
              ),
            },
            htmlInput: { 'aria-label': 'Filter personas', 'data-testid': 'personas-filter' },
          }}
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={showArchived}
              onChange={event => setShowArchived(event.target.checked)}
              slotProps={{
                input: { 'data-testid': 'personas-show-archived' } as InputHTMLAttributes<HTMLInputElement>,
              }}
            />
          }
          label="Show archived"
        />
        <Box sx={{ flex: 1 }} />
        <PersonaLibraryLink />
        {canEdit ? (
          <CobraSecondaryButton
            size="small"
            aria-haspopup="dialog"
            disabled={seedUnavailable !== undefined}
            aria-describedby={seedUnavailable !== undefined ? seedReasonId : undefined}
            data-testid="personas-seed-from-cast"
            onClick={() => setSeeding(true)}
            startIcon={<FontAwesomeIcon icon={faUsersRectangle} />}
            sx={{ fontSize: 12, whiteSpace: 'nowrap' }}
          >
            Seed from cast
          </CobraSecondaryButton>
        ) : null}
        <PersonaCreateButton
          label="New persona"
          onCreated={created => setAnnouncement(`Created ${created.displayName} (@${created.handle}).`)}
        />
      </Stack>

      {canEdit && seedUnavailable !== undefined ? (
        <Stack
          direction="row"
          id={seedReasonId}
          data-testid="personas-seed-unavailable"
          sx={{ gap: 0.75, alignItems: 'flex-start', mt: 1 }}
        >
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faCircleInfo} aria-hidden />
          </Box>
          <Typography variant="body2">{seedUnavailable}</Typography>
        </Stack>
      ) : null}

      <Box role="status" aria-live="polite" data-testid="personas-status" sx={{ mt: 1 }}>
        {announcement !== '' ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
            <Typography variant="body2">{announcement}</Typography>
          </Stack>
        ) : null}
      </Box>

      <Box role="alert" data-testid="personas-action-error">
        {lifecycle.error !== undefined && archiving === null ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center', color: 'notifications.errorText' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            <Typography variant="body2">{lifecycle.error}</Typography>
          </Stack>
        ) : null}
      </Box>

      {loading && personas.length === 0 ? (
        <Stack role="status" direction="row" sx={{ gap: 1, mt: 2, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
          <Typography variant="body2">Loading personas&hellip;</Typography>
        </Stack>
      ) : error !== undefined && error !== null && personas.length === 0 ? (
        <Stack
          role="alert"
          direction="row"
          sx={{ gap: 1, mt: 2, color: 'notifications.errorText', alignItems: 'center' }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          <Typography variant="body2">The persona list could not be loaded.</Typography>
        </Stack>
      ) : rows.length === 0 ? (
        <Typography variant="body2" sx={{ mt: 2 }} data-testid="personas-empty">
          {personas.length === 0
            ? 'This exercise has no personas yet.'
            : 'No personas match this filter.'}
        </Typography>
      ) : (
        <Box ref={tableRef} sx={{ overflowX: 'auto', mt: 1 }}>
          <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse' }}>
            <Box
              component="caption"
              sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden',
                clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}
            >
              Personas in this exercise
            </Box>
            <thead>
              <tr>
                {['Persona', 'Handle', 'Type', 'Verified', 'Origin', ...(canEdit ? ['Actions'] : [])].map(h => (
                  <Box
                    component="th"
                    scope="col"
                    key={h}
                    sx={{ ...CELL_SX, textAlign: 'left', fontSize: 12, fontWeight: 700 }}
                  >
                    {h}
                  </Box>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(persona => (
                <Box
                  component="tr"
                  key={persona.id}
                  data-testid={`persona-row-${persona.id}`}
                  sx={{ '& td, & th': CELL_SX, fontSize: 13 }}
                >
                  <Box component="th" scope="row" sx={{ textAlign: 'left', fontWeight: 600 }}>
                    <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
                      <MiniAvatar persona={persona} />
                      <span>{persona.displayName}</span>
                      {persona.archived === true ? (
                        <Stack
                          direction="row"
                          component="span"
                          data-testid={`persona-archived-${persona.id}`}
                          sx={{ gap: 0.5, alignItems: 'center', fontWeight: 400, fontStyle: 'italic' }}
                        >
                          <FontAwesomeIcon icon={faBoxArchive} aria-hidden />
                          Archived
                        </Stack>
                      ) : null}
                    </Stack>
                  </Box>
                  <td>@{persona.handle}</td>
                  <td>{TYPE_LABEL[persona.personaType] ?? persona.personaType}</td>
                  <td>
                    <Stack direction="row" component="span" sx={{ gap: 0.5, alignItems: 'center' }}>
                      <FontAwesomeIcon
                        icon={persona.verified ? faCircleCheck : faCircleXmark}
                        aria-hidden
                      />
                      {persona.verified ? 'Verified' : 'Not verified'}
                    </Stack>
                  </td>
                  <td>
                    {persona.createdByStaff === true ? (
                      <Stack direction="row" component="span" sx={{ gap: 0.5, alignItems: 'center' }}>
                        <FontAwesomeIcon icon={faUserPen} aria-hidden />
                        Created by staff
                      </Stack>
                    ) : (
                      'Built in'
                    )}
                  </td>
                  {canEdit ? (
                    <td>
                      <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap' }}>
                        <CobraSecondaryButton
                          size="small"
                          aria-label={`Edit ${persona.displayName}`}
                          data-testid={`persona-row-edit-${persona.id}`}
                          onClick={() => {
                            lastEditedId.current = persona.id
                            setEditing(persona)
                          }}
                          startIcon={<FontAwesomeIcon icon={faPenToSquare} />}
                          sx={{ fontSize: 12 }}
                        >
                          Edit
                        </CobraSecondaryButton>
                        {persona.archived === true ? (
                          <CobraSecondaryButton
                            size="small"
                            disabled={lifecycle.busy}
                            aria-label={`Restore ${persona.displayName}`}
                            data-testid={`persona-row-restore-${persona.id}`}
                            onClick={() => {
                              lastEditedId.current = persona.id
                              void lifecycle.restore(persona).then(ok => {
                                if (ok) setAnnouncement(`Restored ${persona.displayName}.`)
                              })
                            }}
                            startIcon={<FontAwesomeIcon icon={faBoxOpen} />}
                            sx={{ fontSize: 12 }}
                          >
                            Restore
                          </CobraSecondaryButton>
                        ) : (
                          <CobraSecondaryButton
                            size="small"
                            disabled={lifecycle.busy}
                            aria-label={`Archive ${persona.displayName}`}
                            data-testid={`persona-row-archive-${persona.id}`}
                            onClick={() => {
                              lastEditedId.current = persona.id
                              lifecycle.clearError()
                              setArchiving(persona)
                            }}
                            startIcon={<FontAwesomeIcon icon={faBoxArchive} />}
                            sx={{ fontSize: 12 }}
                          >
                            Archive
                          </CobraSecondaryButton>
                        )}
                        {canSaveToLibrary ? (
                          <CobraSecondaryButton
                            size="small"
                            disabled={lifecycle.busy}
                            aria-label={`Save ${persona.displayName} to library`}
                            data-testid={`persona-row-save-template-${persona.id}`}
                            onClick={() => {
                              lastEditedId.current = persona.id
                              void lifecycle.saveToLibrary(persona).then(template => {
                                if (template !== undefined) {
                                  setAnnouncement(
                                    `Saved ${persona.displayName} to the library as @${template.handle}.`,
                                  )
                                }
                              })
                            }}
                            startIcon={<FontAwesomeIcon icon={faBookBookmark} />}
                            sx={{ fontSize: 12 }}
                          >
                            Save to library
                          </CobraSecondaryButton>
                        ) : null}
                        <PersonaHistoryButton persona={persona} />
                        <PersonaCastToggle persona={persona} />
                      </Stack>
                    </td>
                  ) : null}
                </Box>
              ))}
            </tbody>
          </Box>
        </Box>
      )}

      <ArchiveConfirmDialog
        open={archiving !== null}
        title={`Archive ${archiving?.displayName ?? 'this persona'}?`}
        body={
          <Stack component="ul" sx={{ m: 0, pl: 2.5, gap: 0.5 }}>
            <Typography component="li" variant="body2">
              It is hidden from persona search and the MSEL import, and the engine will not cast it.
            </Typography>
            <Typography component="li" variant="body2">
              Its existing posts stay, and participants still see its profile.
            </Typography>
            <Typography component="li" variant="body2">
              Run-sheet items already scheduled for this persona still fire.
            </Typography>
            <Typography component="li" variant="body2">
              It keeps its handle. You can restore it any time with &quot;Show archived&quot; and
              Restore.
            </Typography>
          </Stack>
        }
        confirmLabel="Archive persona"
        busy={lifecycle.busy}
        error={archiving !== null ? lifecycle.error : undefined}
        onConfirm={() => {
          if (archiving === null) return
          const target = archiving
          void lifecycle.archive(target).then(ok => {
            if (!ok) return
            setArchiving(null)
            setAnnouncement(`Archived ${target.displayName}.`)
          })
        }}
        onCancel={() => {
          setArchiving(null)
          lifecycle.clearError()
        }}
      />

      {seeding ? (
        <SeedFromCastDialog
          onClose={() => setSeeding(false)}
          onSeeded={result => setAnnouncement(
            `Seeded from a cast: created ${result.created.length}, skipped ${result.skipped.length}.`,
          )}
        />
      ) : null}

      {editing !== null ? (
        <PersonaEditDialog
          persona={editing}
          open
          onClose={closeEdit}
          onSaved={updated => setAnnouncement(`Saved changes to ${updated.displayName}.`)}
        />
      ) : null}
    </Box>
  )
}
