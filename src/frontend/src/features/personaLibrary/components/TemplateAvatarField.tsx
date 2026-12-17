/**
 * features/personaLibrary/components/TemplateAvatarField.tsx
 * ---------------------------------------------------------------------------
 * The AVATAR field of the persona-template editor (persona-management story 05, #57; COR-024).
 * STAFF world: COBRA buttons, FontAwesome, MUI 9 `sx`-only. The preview uses the participant
 * `Avatar` component UNCHANGED (so what staff see is what a persona gets: the photo, else the org
 * monogram / human silhouette fallback), inside a plainly bordered staff frame.
 *
 * Three actions, each said in words (never colour or icon alone):
 *   - "Choose from avatar library": the bundled library picker, the template's type first, ->
 *     `{ source: 'library', libraryId, url }` (the editor stores `avatarLibraryId`);
 *   - "Upload image...": checked client-side (size / type), then `POST
 *     /api/staff/persona-templates/avatar` -> `{ source: 'upload', mediaId, url }` (the editor
 *     stores `avatarOrganizationMediaId`); progress is a word ("Uploading..."), a failure is a
 *     sentence;
 *   - "Remove avatar": `null`.
 *
 * Nothing here talks to the server about the TEMPLATE: the field only reports the new
 * `TemplateAvatar | null`; the dialog's Save turns it into the request. The org-level upload is
 * the only call it makes. Focus stays on a button that remains in the DOM after every action.
 */

import { useRef, useState, type ChangeEvent } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faIdBadge,
  faTrashCan,
  faTriangleExclamation,
  faUpload,
} from '@fortawesome/free-solid-svg-icons'
import { ACCEPT_IMAGES_ONLY } from '@/core/media'
import type { PersonaType, TemplateAvatar } from '@/features/personas'
import { useAuthedImageUrl } from '@/features/controller/avatarLibrary/useAuthedImageUrl'
import { resolveSafeMediaUrl } from '@/features/social/components/media/safeMediaUrl'
import { Avatar } from '@/features/social/components/Avatar'
import { AvatarLibraryPicker } from '@/features/controller/avatarLibrary/AvatarLibraryPicker'
import { initialsForDisplayName } from '@/features/controller/personaEdit/personaEditMock'
import { typeOption } from '@/features/controller/personaEdit/personaCreateForm'
import { MUTED_TEXT } from '@/features/controller/personaEdit/personaEditStyles'
import { CobraLinkButton, CobraSecondaryButton } from '@/theme/styledComponents'
import { uploadTemplateAvatar } from '../services/templateService'

export interface TemplateAvatarFieldProps {
  readonly avatar: TemplateAvatar | null
  /** The template's type (`''` until chosen): the preview fallback and the picker's first tab. */
  readonly personaType: PersonaType | ''
  readonly displayName: string
  readonly disabled?: boolean
  readonly onChange: (avatar: TemplateAvatar | null) => void
}

export function TemplateAvatarField({
  avatar,
  personaType,
  displayName,
  disabled = false,
  onChange,
}: TemplateAvatarFieldProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const libraryButtonRef = useRef<HTMLButtonElement>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [problem, setProblem] = useState<string | undefined>(undefined)

  const kind = typeOption(personaType)?.kind ?? 'human'
  // A library avatar's URL is the bearer-only staff route (`/api/staff/avatar-library/...`): fetch
  // it with the token. An upload keeps its signed URL as is. A missing url (storage outage) or a
  // failed fetch leaves no avatarUrl, so the Avatar shows its monogram / silhouette fallback.
  const wireUrl = resolveSafeMediaUrl(avatar?.url)
  const needsAuth = avatar?.source === 'library'
  const authed = useAuthedImageUrl(needsAuth ? wireUrl : undefined)
  const previewUrl = needsAuth ? authed.url : wireUrl
  const busy = disabled || uploading

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file === undefined) return
    setProblem(undefined)
    setLibraryOpen(false)
    setUploading(true)
    uploadTemplateAvatar(file)
      .then(uploaded => {
        onChange({ source: 'upload', mediaId: uploaded.id, url: uploaded.url })
      })
      .catch((failure: unknown) => {
        setProblem(
          failure instanceof Error ? failure.message : 'The image could not be uploaded. Try again.',
        )
      })
      .finally(() => setUploading(false))
  }

  const status = uploading
    ? 'Uploading...'
    : avatar === null
      ? kind === 'org'
        ? 'No avatar. Personas from this template show the organization monogram.'
        : 'No avatar. Personas from this template show a silhouette.'
      : avatar.source === 'library'
        ? 'Avatar from the avatar library. Takes effect when you save.'
        : 'Uploaded image. Takes effect when you save.'

  return (
    <Box
      component="fieldset"
      data-testid="template-avatar"
      sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}
    >
      <Typography component="legend" sx={{ p: 0, mb: 0.75, fontSize: 13, fontWeight: 700 }}>
        Avatar (optional)
      </Typography>
      <Stack direction="row" sx={{ gap: 2, alignItems: 'flex-start' }}>
        <Box
          data-testid="template-avatar-preview"
          sx={{
            flex: 'none',
            border: '1px solid',
            borderColor: 'text.secondary',
            borderRadius: '50%',
            lineHeight: 0,
          }}
        >
          <Avatar
            size={72}
            persona={{
              kind,
              avatarColor: '#5b6b8c',
              initials: initialsForDisplayName(displayName),
              displayName,
              ...(previewUrl !== undefined ? { avatarUrl: previewUrl } : {}),
            }}
          />
        </Box>
        <Stack sx={{ gap: 1, minWidth: 0, flex: 1 }}>
          <Typography variant="body2" data-testid="template-avatar-status">
            {status}
          </Typography>
          <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <CobraSecondaryButton
              ref={libraryButtonRef}
              size="small"
              disabled={busy}
              aria-expanded={libraryOpen}
              onClick={() => setLibraryOpen(open => !open)}
              startIcon={<FontAwesomeIcon icon={faIdBadge} />}
            >
              Choose from avatar library
            </CobraSecondaryButton>
            <CobraSecondaryButton
              size="small"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              startIcon={<FontAwesomeIcon icon={faUpload} />}
            >
              Upload image…
            </CobraSecondaryButton>
            {avatar !== null ? (
              <CobraLinkButton
                size="small"
                disabled={busy}
                onClick={() => {
                  setProblem(undefined)
                  onChange(null)
                  libraryButtonRef.current?.focus()
                }}
                startIcon={<FontAwesomeIcon icon={faTrashCan} />}
              >
                Remove avatar
              </CobraLinkButton>
            ) : null}
          </Stack>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT_IMAGES_ONLY}
            aria-label="Upload avatar image file"
            data-testid="template-avatar-file"
            onChange={handleFile}
            style={{ display: 'none' }}
          />
          <Typography variant="caption" sx={{ color: MUTED_TEXT }}>
            An uploaded image belongs to your organization. Without an avatar, organizations show a
            monogram and people a silhouette.
          </Typography>
          <Box role="alert">
            {problem !== undefined ? (
              <Stack
                direction="row"
                sx={{ alignItems: 'flex-start', gap: 0.75, color: 'notifications.errorText' }}
              >
                <Box component="span" sx={{ mt: '2px' }}>
                  <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
                </Box>
                <Typography variant="body2" data-testid="template-avatar-problem">
                  {problem}
                </Typography>
              </Stack>
            ) : null}
          </Box>
        </Stack>
      </Stack>

      {libraryOpen ? (
        <Box
          role="region"
          aria-label="Choose the avatar from the avatar library"
          sx={{ mt: 1.5, p: 1, border: '1px solid', borderColor: 'divider', borderRadius: '4px' }}
        >
          <AvatarLibraryPicker
            {...(personaType !== '' ? { personaType } : {})}
            {...(avatar?.libraryId !== undefined ? { selectedId: avatar.libraryId } : {})}
            onSelect={item => {
              setProblem(undefined)
              onChange({ source: 'library', libraryId: item.id, url: item.url })
              setLibraryOpen(false)
              libraryButtonRef.current?.focus()
            }}
          />
        </Box>
      ) : null}
    </Box>
  )
}
