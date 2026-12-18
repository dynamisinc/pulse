/**
 * features/personaLibrary/pages/PersonaLibraryPage.tsx
 * ---------------------------------------------------------------------------
 * The PERSONA LIBRARY page (persona-management story 01, #53; COR-020): the organization's
 * reusable persona templates. STAFF world: COBRA components, dense table, FontAwesome only, MUI 9
 * `sx`-only. Org-level (not exercise-scoped): the server resolves the organization from the
 * session.
 *
 * Read: any live staff session of the org. Write (New, Edit, Clone, Archive, Restore): offered per
 * `useCanWriteLibrary` (org admin, planner, and a controller who may hold a planner assignment
 * elsewhere; the server's 403 is shown as clear copy). Without the gate the page is a read-only
 * view: no write control is rendered at all, and a note says why.
 *
 * Table: name, @handle, type, verified (icon + words), audience band, voice-notes excerpt; a
 * filter box (name, handle, type, voice notes), "Show archived" (off by default: the server list
 * omits archived templates), and per-row Edit / Clone / Archive / Restore. Archive asks first and
 * says what happens (hidden from the template picker; personas already created from it are
 * unaffected; restorable). Successes are announced in a polite `role="status"` region; failures
 * (the server's sentence verbatim) in a `role="alert"` banner.
 *
 * Below the template table sits the CASTS section (`CastsSection`, story 02, #54): named, ordered
 * sets of templates that a planner seeds an exercise from.
 *
 * Template actions are outside any exercise: the server writes an operational log line only, so
 * this page emits no telemetry event.
 */

import { useId, useMemo, useRef, useState, type InputHTMLAttributes } from 'react'
import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBookOpen,
  faCircleCheck,
  faCircleInfo,
  faCircleNotch,
  faMagnifyingGlass,
  faPlus,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import type { PersonaLibraryTemplate } from '@/features/personas'
import CobraStyles from '@/theme/CobraStyles'
import { CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { ArchiveConfirmDialog } from '@/features/controller/personaEdit/ArchiveConfirmDialog'
import { CastsSection } from '../components/CastsSection'
import { TemplateEditorDialog } from '../components/TemplateEditorDialog'
import { TemplateRow } from '../components/TemplateRow'
import { BAND_LABEL, TYPE_LABEL } from '../templateLabels'
import { invalidateTemplates, usePersonaLibrary } from '../hooks/usePersonaLibrary'
import { useCanWriteLibrary } from '../hooks/useCanWriteLibrary'
import {
  archiveTemplate,
  cloneTemplate,
  restoreTemplate,
  toTemplateError,
} from '../services/templateService'

const HEAD_CELL_SX = {
  padding: '6px 8px',
  borderBottom: '1px solid',
  borderColor: 'divider',
  textAlign: 'left',
  fontSize: 12,
  fontWeight: 700,
} as const

function matches(template: PersonaLibraryTemplate, query: string): boolean {
  if (query === '') return true
  return [
    template.displayName,
    template.handle,
    TYPE_LABEL[template.personaType] ?? template.personaType,
    BAND_LABEL[template.audienceBand] ?? template.audienceBand,
    template.voiceNotes,
  ].join(' ').toLowerCase().includes(query)
}

export function PersonaLibraryPage() {
  const headingId = useId()
  const canWrite = useCanWriteLibrary()
  const [showArchived, setShowArchived] = useState(false)
  const { templates, loading, error } = usePersonaLibrary({ includeArchived: showArchived })
  const [filter, setFilter] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ readonly template?: PersonaLibraryTemplate } | null>(null)
  const [archiving, setArchiving] = useState<PersonaLibraryTemplate | null>(null)
  const [archiveError, setArchiveError] = useState<string | undefined>(undefined)
  const tableRef = useRef<HTMLDivElement>(null)
  const lastActionId = useRef<string | null>(null)

  const query = filter.trim().toLowerCase()
  const rows = useMemo(
    () => templates
      .filter(template => showArchived || !template.archived)
      .filter(template => matches(template, query))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [templates, showArchived, query],
  )

  /** Returns focus to the row's Edit button after a dialog closes (the row re-renders). */
  const refocusRow = () => {
    const id = lastActionId.current
    if (id === null) return
    queueMicrotask(() => {
      tableRef.current
        ?.querySelector<HTMLButtonElement>(`[data-testid="template-edit-${CSS.escape(id)}"]`)
        ?.focus()
    })
  }

  const run = async (
    template: PersonaLibraryTemplate,
    action: () => Promise<PersonaLibraryTemplate>,
    done: (result: PersonaLibraryTemplate) => string,
  ) => {
    lastActionId.current = template.id
    setBusy(true)
    setActionError(undefined)
    try {
      const result = await action()
      invalidateTemplates()
      setAnnouncement(done(result))
    } catch (failure) {
      setActionError(toTemplateError(failure).message)
    } finally {
      setBusy(false)
    }
  }

  const confirmArchive = async () => {
    if (archiving === null) return
    setBusy(true)
    setArchiveError(undefined)
    lastActionId.current = archiving.id
    try {
      await archiveTemplate(archiving.id)
      invalidateTemplates()
      setAnnouncement(`Archived ${archiving.displayName}.`)
      setArchiving(null)
    } catch (failure) {
      setArchiveError(toTemplateError(failure).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      data-testid="persona-library"
      sx={{ padding: CobraStyles.Padding.MainWindow, maxWidth: 1180 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        <FontAwesomeIcon icon={faBookOpen} aria-hidden />
        <Typography id={headingId} variant="h5" component="h1" sx={{ fontWeight: 700 }}>
          Persona library
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
        Your organization&apos;s reusable persona templates. Start a persona from a template when
        you build or run any exercise; the template is copied, so editing it later never changes a
        persona that already exists.
      </Typography>

      {!canWrite ? (
        <Stack
          direction="row"
          data-testid="library-readonly-note"
          sx={{ gap: 0.75, alignItems: 'center', mt: 1.5 }}
        >
          <FontAwesomeIcon icon={faCircleInfo} aria-hidden />
          <Typography variant="body2">
            You can view the library. Only an organization admin or a planner can change it.
          </Typography>
        </Stack>
      ) : null}

      <Stack direction="row" sx={{ gap: 1.5, mt: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <CobraTextField
          size="small"
          placeholder="Filter by name, handle, type or voice notes…"
          autoComplete="off"
          value={filter}
          onChange={event => setFilter(event.target.value)}
          sx={{ minWidth: 320 }}
          slotProps={{
            input: {
              startAdornment: (
                <Box component="span" aria-hidden sx={{ mr: 1, display: 'inline-flex', opacity: 0.6 }}>
                  <FontAwesomeIcon icon={faMagnifyingGlass} size="xs" />
                </Box>
              ),
            },
            htmlInput: { 'aria-label': 'Filter templates', 'data-testid': 'library-filter' },
          }}
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={showArchived}
              onChange={event => setShowArchived(event.target.checked)}
              slotProps={{ input: { 'data-testid': 'library-show-archived' } as InputHTMLAttributes<HTMLInputElement> }}
            />
          }
          label="Show archived"
        />
        <Box sx={{ flex: 1 }} />
        {canWrite ? (
          <CobraSecondaryButton
            size="small"
            aria-haspopup="dialog"
            data-testid="library-new"
            onClick={() => {
              lastActionId.current = null
              setEditor({})
            }}
            startIcon={<FontAwesomeIcon icon={faPlus} />}
            sx={{ fontSize: 12, whiteSpace: 'nowrap' }}
          >
            New template
          </CobraSecondaryButton>
        ) : null}
      </Stack>

      <Box role="status" aria-live="polite" data-testid="library-status" sx={{ mt: 1 }}>
        {announcement !== '' ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
            <Typography variant="body2">{announcement}</Typography>
          </Stack>
        ) : null}
      </Box>
      <Box role="status" aria-live="polite" data-testid="library-refresh-error">
        {error !== undefined && error !== null && templates.length > 0 ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center', mt: 0.5 }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            <Typography variant="body2">
              Couldn&apos;t refresh the library. You are looking at the last list that loaded.
            </Typography>
          </Stack>
        ) : null}
      </Box>
      <Box role="alert" data-testid="library-action-error">
        {actionError !== undefined ? (
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center', color: 'notifications.errorText' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
            <Typography variant="body2">{actionError}</Typography>
          </Stack>
        ) : null}
      </Box>

      {loading && templates.length === 0 ? (
        <Stack role="status" direction="row" sx={{ gap: 1, mt: 2, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faCircleNotch} spin aria-hidden />
          <Typography variant="body2">Loading the library&hellip;</Typography>
        </Stack>
      ) : error !== undefined && error !== null && templates.length === 0 ? (
        <Stack
          role="alert"
          direction="row"
          sx={{ gap: 1, mt: 2, color: 'notifications.errorText', alignItems: 'center' }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
          <Typography variant="body2">The persona library could not be loaded.</Typography>
        </Stack>
      ) : rows.length === 0 ? (
        <Typography variant="body2" sx={{ mt: 2 }} data-testid="library-empty">
          {templates.length === 0
            ? 'The library has no templates yet.'
            : 'No templates match this filter.'}
        </Typography>
      ) : (
        <Box ref={tableRef} sx={{ overflowX: 'auto', mt: 1 }}>
          <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse' }}>
            <Box
              component="caption"
              sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden',
                clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}
            >
              Persona templates in the library
            </Box>
            <thead>
              <tr>
                {['Template', 'Handle', 'Type', 'Verified', 'Audience', 'Voice notes',
                  ...(canWrite ? ['Actions'] : [])].map(heading => (
                  <Box component="th" scope="col" key={heading} sx={HEAD_CELL_SX}>{heading}</Box>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(template => (
                <TemplateRow
                  key={template.id}
                  template={template}
                  canWrite={canWrite}
                  busy={busy}
                  onEdit={target => {
                    lastActionId.current = target.id
                    setEditor({ template: target })
                  }}
                  onClone={target => void run(
                    target,
                    () => cloneTemplate(target.id),
                    copy => `Cloned ${target.displayName} as @${copy.handle}.`,
                  )}
                  onArchive={target => {
                    lastActionId.current = target.id
                    setArchiveError(undefined)
                    setArchiving(target)
                  }}
                  onRestore={target => void run(
                    target,
                    () => restoreTemplate(target.id),
                    () => `Restored ${target.displayName}.`,
                  )}
                />
              ))}
            </tbody>
          </Box>
        </Box>
      )}

      {editor !== null ? (
        <TemplateEditorDialog
          open
          {...(editor.template !== undefined ? { template: editor.template } : {})}
          onClose={() => {
            setEditor(null)
            refocusRow()
          }}
          onSaved={saved => setAnnouncement(
            editor.template !== undefined
              ? `Saved changes to ${saved.displayName}.`
              : `Created the template ${saved.displayName} (@${saved.handle}).`,
          )}
        />
      ) : null}

      <ArchiveConfirmDialog
        open={archiving !== null}
        title={`Archive ${archiving?.displayName ?? 'this template'}?`}
        body={
          <Typography variant="body2">
            The template is hidden from the template picker when starting a persona. Personas
            already created from it are not affected. You can restore it any time with
            &quot;Show archived&quot; and Restore.
          </Typography>
        }
        confirmLabel="Archive template"
        busy={busy}
        error={archiveError}
        onConfirm={() => void confirmArchive()}
        onCancel={() => {
          setArchiving(null)
          refocusRow()
        }}
      />

      <CastsSection />
    </Box>
  )
}
