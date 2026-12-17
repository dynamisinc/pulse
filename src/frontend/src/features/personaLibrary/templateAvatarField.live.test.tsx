/**
 * features/personaLibrary/templateAvatarField.live.test.tsx
 * The template avatar preview in LIVE mode (persona-management story 05, #57): a `library` avatar's
 * URL is the bearer-only `/api/staff/avatar-library/...` route, so it is fetched through the shared
 * client as a blob and the OBJECT URL reaches the `<img>`; an upload keeps its signed URL as is;
 * an avatar with no url (storage outage) renders the fallback instead of a broken image.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { ThemeProvider } from '@mui/material/styles'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { api } from '@/core/services/api'
import type { TemplateAvatar } from '@/features/personas'
import { TemplateAvatarField } from './components/TemplateAvatarField'

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))

// A real object URL embeds the page origin; the shared allow-list only accepts a same-origin one.
const OBJECT_URL = `blob:${window.location.origin}/preview-1`
const create = vi.fn(() => OBJECT_URL)
const revoke = vi.fn()

beforeEach(() => {
  create.mockClear()
  revoke.mockClear()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
})
afterEach(() => vi.restoreAllMocks())

function renderField(avatar: TemplateAvatar | null) {
  return render(
    <ThemeProvider theme={cobraTheme}>
      <TemplateAvatarField
        avatar={avatar}
        personaType="agency"
        displayName="Kestrel Water"
        onChange={() => undefined}
      />
    </ThemeProvider>,
  )
}

const previewImg = () => screen.getByTestId('template-avatar-preview').querySelector('img')

describe('TemplateAvatarField (live)', () => {
  it('fetches a library avatar as a blob and shows the object URL', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: new Blob(['png']) })
    renderField({
      source: 'library',
      libraryId: 'agency/agency-shield-cross-navy',
      url: '/api/staff/avatar-library/agency/agency-shield-cross-navy',
    })
    await waitFor(() => expect(previewImg()).not.toBeNull())
    expect(get).toHaveBeenCalledWith(
      '/staff/avatar-library/agency/agency-shield-cross-navy',
      { responseType: 'blob' },
    )
    expect(previewImg()).toHaveAttribute('src', OBJECT_URL)
  })

  it('keeps an uploaded avatar\'s signed URL as is (no authed fetch)', () => {
    const get = vi.spyOn(api, 'get')
    renderField({ source: 'upload', mediaId: 'm1', url: 'http://localhost/signed/a.png' })
    expect(get).not.toHaveBeenCalled()
    expect(previewImg()).toHaveAttribute('src', 'http://localhost/signed/a.png')
  })

  it('renders the fallback for a library avatar with no url', () => {
    const get = vi.spyOn(api, 'get')
    renderField({ source: 'library', libraryId: 'agency/agency-shield-cross-navy' })
    expect(get).not.toHaveBeenCalled()
    expect(previewImg()).toBeNull()
    expect(screen.getByTestId('template-avatar-status')).toHaveTextContent('Avatar from the avatar library')
  })
})
