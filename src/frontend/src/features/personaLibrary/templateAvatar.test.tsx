/**
 * features/personaLibrary/templateAvatar.test.tsx
 * Template avatars (persona-management story 05, #57), end to end through the real editor dialog,
 * `templateForm` and the template MOCK adapter:
 *   - request bodies: a library pick sends `avatarLibraryId`; an upload sends
 *     `avatarOrganizationMediaId`; switching source nulls the other; Remove sends `null`;
 *   - the mock mirrors the server: `avatar` on the template, 400
 *     "Unknown avatar library item: {id}."
 *     and 400 "That image does not belong to this organization's library.", `null` clears;
 *   - the dialog shows the current avatar and says each state in words; a refused upload is said.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import type { PersonaLibraryTemplate } from '@/features/personas'
import { TemplateEditorDialog } from './components/TemplateEditorDialog'
import { TEMPLATE_MESSAGES, echoSafe, resetMockTemplates } from './services/templateMock'
import * as service from './services/templateService'
import { buildCreateBody, buildPatchBody, draftFromTemplate } from './templateForm'

beforeEach(() => resetMockTemplates())
afterEach(() => vi.restoreAllMocks())

const LIBRARY_AVATAR = {
  source: 'library',
  libraryId: 'agency/agency-shield-cross-navy',
  url: '/mock-media/avatar-library/agency/agency-shield-cross-navy.svg',
} as const
const UPLOAD_AVATAR = { source: 'upload', mediaId: 'org-media-1', url: '/x.png' } as const

const base: PersonaLibraryTemplate = {
  id: 'tmpl-t',
  displayName: 'Kestrel Water',
  handle: 'KestrelWater',
  kind: 'org',
  personaType: 'agency',
  verified: false,
  audienceBand: 'mid',
  voiceNotes: 'Measured.',
  archived: false,
}

describe('request bodies (templateForm)', () => {
  it('create sends the one id that is set', () => {
    const draft = { ...draftFromTemplate(base), avatar: LIBRARY_AVATAR }
    expect(buildCreateBody(draft)).toMatchObject({ avatarLibraryId: LIBRARY_AVATAR.libraryId })
    expect(buildCreateBody(draft)).not.toHaveProperty('avatarOrganizationMediaId')
    const upload = { ...draftFromTemplate(base), avatar: UPLOAD_AVATAR }
    expect(buildCreateBody(upload)).toMatchObject({ avatarOrganizationMediaId: 'org-media-1' })
    expect(buildCreateBody(draftFromTemplate(base))).not.toHaveProperty('avatarLibraryId')
  })

  it('patch: nothing when unchanged; set; switch nulls the other; remove sends null', () => {
    const withLibrary = { ...base, avatar: LIBRARY_AVATAR }
    expect(buildPatchBody(withLibrary, draftFromTemplate(withLibrary))).toEqual({})
    expect(buildPatchBody(base, { ...draftFromTemplate(base), avatar: LIBRARY_AVATAR }))
      .toEqual({ avatarLibraryId: LIBRARY_AVATAR.libraryId })
    const withUpload = { ...base, avatar: UPLOAD_AVATAR }
    const draftWith = (avatar: typeof LIBRARY_AVATAR | typeof UPLOAD_AVATAR | null) =>
      ({ ...draftFromTemplate(base), avatar })
    expect(buildPatchBody(withLibrary, draftWith(UPLOAD_AVATAR)))
      .toEqual({ avatarOrganizationMediaId: 'org-media-1', avatarLibraryId: null })
    expect(buildPatchBody(withUpload, draftWith(LIBRARY_AVATAR)))
      .toEqual({ avatarLibraryId: LIBRARY_AVATAR.libraryId, avatarOrganizationMediaId: null })
    expect(buildPatchBody(withLibrary, { ...draftFromTemplate(withLibrary), avatar: null }))
      .toEqual({ avatarLibraryId: null })
    expect(buildPatchBody(withUpload, draftWith(null)))
      .toEqual({ avatarOrganizationMediaId: null })
  })
})

describe('mock parity (templateService)', () => {
  it('returns `avatar` for a library id and clears it with null', async () => {
    const created = await service.createTemplate({
      displayName: 'A', handle: 'A1', personaType: 'agency', voiceNotes: 'v',
      avatarLibraryId: LIBRARY_AVATAR.libraryId,
    })
    expect(created.avatar).toEqual(LIBRARY_AVATAR)
    const cleared = await service.patchTemplate(created.id, { avatarLibraryId: null })
    expect(cleared.avatar).toBeUndefined()
  })

  it('refuses an unknown library id with the server text', async () => {
    await expect(service.createTemplate({
      displayName: 'A', handle: 'A2', personaType: 'agency', voiceNotes: 'v',
      avatarLibraryId: 'agency/nope',
    })).rejects.toMatchObject({ message: 'Unknown avatar library item: agency/nope.' })
    expect(TEMPLATE_MESSAGES.unknownLibraryAvatar('x')).toBe('Unknown avatar library item: x.')
  })

  it('echoes the trimmed, markup-stripped, 64-capped id like the server (EchoSafe)', async () => {
    await expect(service.createTemplate({
      displayName: 'A', handle: 'A5', personaType: 'agency', voiceNotes: 'v',
      avatarLibraryId: '  agency/<b>nope</b>  ',
    })).rejects.toMatchObject({ message: 'Unknown avatar library item: agency/nope.' })
    expect(TEMPLATE_MESSAGES.unknownLibraryAvatar('x'.repeat(100)))
      .toBe(`Unknown avatar library item: ${'x'.repeat(64)}….`)
    // A cut never splits a surrogate pair.
    expect(echoSafe(`${'x'.repeat(63)}😀tail`)).toBe(`${'x'.repeat(63)}…`)
  })

  it('treats a blank library id as a clear, like the server', async () => {
    const created = await service.createTemplate({
      displayName: 'A', handle: 'A6', personaType: 'agency', voiceNotes: 'v',
      avatarLibraryId: LIBRARY_AVATAR.libraryId,
    })
    const cleared = await service.patchTemplate(created.id, { avatarLibraryId: '   ' })
    expect(cleared.avatar).toBeUndefined()
  })

  it('refuses an organization media id it never issued, with the server text', async () => {
    await expect(service.createTemplate({
      displayName: 'A', handle: 'A3', personaType: 'agency', voiceNotes: 'v',
      avatarOrganizationMediaId: 'someone-elses',
    })).rejects.toMatchObject({
      message: 'That image does not belong to this organization\'s library.',
    })
  })

  it('accepts an uploaded image id on a patch and switches source', async () => {
    const created = await service.createTemplate({
      displayName: 'A', handle: 'A4', personaType: 'agency', voiceNotes: 'v',
      avatarLibraryId: LIBRARY_AVATAR.libraryId,
    })
    const uploaded = await service.uploadTemplateAvatar(new File(['x'], 'a.png', { type: 'image/png' }))
    expect(uploaded.id).toMatch(/^org-media-mock-/)
    const switched = await service.patchTemplate(created.id, {
      avatarOrganizationMediaId: uploaded.id, avatarLibraryId: null,
    })
    expect(switched.avatar).toMatchObject({ source: 'upload', mediaId: uploaded.id, url: uploaded.url })
  })

  it('words the avatar upload multipart refusals like the server', () => {
    expect(TEMPLATE_MESSAGES.avatarImageRequired).toBe("A 'file' part is required.")
    expect(TEMPLATE_MESSAGES.avatarNotMultipart)
      .toBe("The request must be multipart/form-data with a 'file' part.")
    expect(TEMPLATE_MESSAGES.avatarTooManyFiles).toBe("Exactly one 'file' part is allowed.")
  })

  it('refuses a non-image upload before sending, in words', async () => {
    await expect(service.uploadTemplateAvatar(new File(['x'], 'a.mp4', { type: 'video/mp4' })))
      .rejects.toMatchObject({ message: service.TEMPLATE_AVATAR_ERROR_TEXT.notImage })
  })
})

function renderEditor(template?: PersonaLibraryTemplate) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <ThemeProvider theme={cobraTheme}>
      <QueryClientProvider client={client}>
        <TemplateEditorDialog
          open
          {...(template !== undefined ? { template } : {})}
          onClose={() => undefined}
          onSaved={() => undefined}
        />
      </QueryClientProvider>
    </ThemeProvider>,
  )
}

describe('the editor dialog', () => {
  it('picks from the library and saves it as avatarLibraryId', async () => {
    const user = userEvent.setup()
    const patch = vi.spyOn(service, 'patchTemplate')
    const seeded = await service.createTemplate({
      displayName: 'Kestrel', handle: 'Kestrel9', personaType: 'agency', voiceNotes: 'v',
    })
    renderEditor(seeded)
    expect(screen.getByTestId('template-avatar-status')).toHaveTextContent('No avatar')
    await user.click(screen.getByRole('button', { name: 'Choose from avatar library' }))
    const region = screen.getByRole('region', { name: 'Choose the avatar from the avatar library' })
    await user.click(await within(region).findByRole('option', { name: 'Shield with cross, navy' }))
    expect(screen.getByTestId('template-avatar-status')).toHaveTextContent('Avatar from the avatar library')
    await user.click(screen.getByRole('button', { name: 'Save template' }))
    await waitFor(() => expect(patch).toHaveBeenCalled())
    expect(patch.mock.calls[0]?.[1]).toEqual({ avatarLibraryId: 'agency/agency-shield-cross-navy' })
  })

  it('uploads an image and saves it as avatarOrganizationMediaId', async () => {
    const user = userEvent.setup()
    const create = vi.spyOn(service, 'createTemplate')
    renderEditor()
    await user.type(screen.getByTestId('template-display-name'), 'Kestrel Water')
    await user.type(screen.getByTestId('template-handle'), 'KestrelUp')
    await user.selectOptions(screen.getByTestId('template-type'), 'agency')
    await user.type(screen.getByTestId('template-voice-notes'), 'Measured and procedural.')
    await user.upload(
      screen.getByTestId('template-avatar-file'),
      new File(['png-bytes'], 'logo.png', { type: 'image/png' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('template-avatar-status')).toHaveTextContent('Uploaded image'))
    await user.click(screen.getByRole('button', { name: 'Create template' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      avatarOrganizationMediaId: expect.stringMatching(/^org-media-mock-/) as unknown as string,
    })
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('avatarLibraryId')
  })

  it('removes the avatar and saves null', async () => {
    const user = userEvent.setup()
    const patch = vi.spyOn(service, 'patchTemplate')
    const seeded = await service.createTemplate({
      displayName: 'Kestrel', handle: 'Kestrel8', personaType: 'agency', voiceNotes: 'v',
      avatarLibraryId: LIBRARY_AVATAR.libraryId,
    })
    renderEditor(seeded)
    expect(screen.getByTestId('template-avatar-preview').querySelector('img')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Remove avatar' }))
    expect(screen.getByTestId('template-avatar-status')).toHaveTextContent('No avatar')
    expect(screen.getByTestId('template-avatar-preview').querySelector('img')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save template' }))
    await waitFor(() => expect(patch).toHaveBeenCalled())
    expect(patch.mock.calls[0]?.[1]).toEqual({ avatarLibraryId: null })
  })

  it('says a refused upload in words and keeps the avatar', async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderEditor()
    await user.upload(
      screen.getByTestId('template-avatar-file'),
      new File(['x'], 'clip.mp4', { type: 'video/mp4' }),
    )
    expect(await screen.findByTestId('template-avatar-problem'))
      .toHaveTextContent('The avatar must be an image')
    expect(screen.getByTestId('template-avatar-status')).toHaveTextContent('No avatar')
  })
})
