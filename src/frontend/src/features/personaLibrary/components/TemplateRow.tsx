/**
 * features/personaLibrary/components/TemplateRow.tsx
 * ---------------------------------------------------------------------------
 * One dense row of the persona-library table (persona-management story 01, #53). STAFF world:
 * COBRA buttons, FontAwesome, MUI 9 `sx`-only. Verified and Archived are each icon + WORDS
 * (NFR-001: never colour alone). The voice-notes excerpt is a CSS two-line clamp (the full text
 * stays in the DOM and in the editor; user text is never cut in code).
 */

import { Box, Stack } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBoxArchive,
  faBoxOpen,
  faCircleCheck,
  faCircleXmark,
  faClone,
  faPenToSquare,
} from '@fortawesome/free-solid-svg-icons'
import type { PersonaLibraryTemplate } from '@/features/personas'
import { initialsForDisplayName } from '@/features/controller/personaEdit/personaEditMock'
import { BAND_LABEL, TYPE_LABEL } from '../templateLabels'
import { CobraSecondaryButton } from '@/theme/styledComponents'

const CELL_SX = { padding: '6px 8px', borderBottom: '1px solid', borderColor: 'divider' } as const

export interface TemplateRowProps {
  readonly template: PersonaLibraryTemplate
  readonly canWrite: boolean
  readonly busy: boolean
  readonly onEdit: (template: PersonaLibraryTemplate) => void
  readonly onClone: (template: PersonaLibraryTemplate) => void
  readonly onArchive: (template: PersonaLibraryTemplate) => void
  readonly onRestore: (template: PersonaLibraryTemplate) => void
}

export function TemplateRow({
  template,
  canWrite,
  busy,
  onEdit,
  onClone,
  onArchive,
  onRestore,
}: TemplateRowProps) {
  const id = template.id
  return (
    <Box
      component="tr"
      data-testid={`template-row-${id}`}
      sx={{ '& td, & th': CELL_SX, fontSize: 13, verticalAlign: 'top' }}
    >
      <Box component="th" scope="row" sx={{ textAlign: 'left', fontWeight: 600 }}>
        <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
          <Box
            aria-hidden
            sx={{
              width: 28,
              height: 28,
              borderRadius: '50%',
              flex: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: 'grey.200',
              fontSize: 11,
              fontWeight: 700,
            }}
          >
            {initialsForDisplayName(template.displayName)}
          </Box>
          <span>{template.displayName}</span>
          {template.archived ? (
            <Stack
              direction="row"
              component="span"
              data-testid={`template-archived-${id}`}
              sx={{ gap: 0.5, alignItems: 'center', fontWeight: 400, fontStyle: 'italic' }}
            >
              <FontAwesomeIcon icon={faBoxArchive} aria-hidden />
              Archived
            </Stack>
          ) : null}
        </Stack>
      </Box>
      <td>@{template.handle}</td>
      <td>{TYPE_LABEL[template.personaType] ?? template.personaType}</td>
      <td>
        <Stack direction="row" component="span" sx={{ gap: 0.5, alignItems: 'center' }}>
          <FontAwesomeIcon icon={template.verified ? faCircleCheck : faCircleXmark} aria-hidden />
          {template.verified ? 'Verified' : 'Not verified'}
        </Stack>
      </td>
      <td>{BAND_LABEL[template.audienceBand] ?? template.audienceBand}</td>
      <td>
        <Box
          data-testid={`template-voice-${id}`}
          sx={{
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            maxWidth: 360,
          }}
        >
          {template.voiceNotes}
        </Box>
      </td>
      {canWrite ? (
        <td>
          <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap' }}>
            <CobraSecondaryButton
              size="small"
              disabled={busy}
              aria-label={`Edit ${template.displayName}`}
              data-testid={`template-edit-${id}`}
              onClick={() => onEdit(template)}
              startIcon={<FontAwesomeIcon icon={faPenToSquare} />}
              sx={{ fontSize: 12 }}
            >
              Edit
            </CobraSecondaryButton>
            <CobraSecondaryButton
              size="small"
              disabled={busy}
              aria-label={`Clone ${template.displayName}`}
              data-testid={`template-clone-${id}`}
              onClick={() => onClone(template)}
              startIcon={<FontAwesomeIcon icon={faClone} />}
              sx={{ fontSize: 12 }}
            >
              Clone
            </CobraSecondaryButton>
            {template.archived ? (
              <CobraSecondaryButton
                size="small"
                disabled={busy}
                aria-label={`Restore ${template.displayName}`}
                data-testid={`template-restore-${id}`}
                onClick={() => onRestore(template)}
                startIcon={<FontAwesomeIcon icon={faBoxOpen} />}
                sx={{ fontSize: 12 }}
              >
                Restore
              </CobraSecondaryButton>
            ) : (
              <CobraSecondaryButton
                size="small"
                disabled={busy}
                aria-label={`Archive ${template.displayName}`}
                data-testid={`template-archive-${id}`}
                onClick={() => onArchive(template)}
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
  )
}
