/**
 * features/controller/personaEdit/ImageChooser.avatarLibrary.test.tsx
 * The "Avatar library" option of the persona avatar chooser (persona-management story 05, #57):
 * only the AVATAR has it; opening it shows the picker on the persona's own type; a pick COPIES the
 * item into the exercise (`copyAvatarToExercise`) and reports an ordinary `ImageChoice` (the new
 * media id + url) like an upload; a failed copy is said in words and nothing is reported.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@mui/material/styles'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cobraTheme } from '@/theme/cobraTheme'
import { MediaUploadError, getMockMediaAsset, type UseMediaUploadResult } from '@/core/media'
import * as service from '@/features/controller/avatarLibrary/avatarLibraryService'
import { ImageChooser, type ImageChooserProps } from './ImageChooser'

afterEach(() => vi.restoreAllMocks())

const idleUpload: UseMediaUploadResult = {
  start: () => Promise.reject(new Error('not used')),
  state: 'idle',
  progress: 0,
  cancel: () => undefined,
}

function renderChooser(props: Partial<ImageChooserProps> = {}) {
  const onChoose = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <ThemeProvider theme={cobraTheme}>
      <QueryClientProvider client={client}>
        <ImageChooser
          slot="avatar"
          handle="kestrel"
          initials="KW"
          currentUrl={undefined}
          choice={{ mode: 'keep' }}
          onChoose={onChoose}
          upload={idleUpload}
          creating
          personaType="agency"
          {...props}
        />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return { onChoose }
}

describe('the avatar library option', () => {
  it('is offered for the avatar, not the banner', () => {
    renderChooser()
    expect(screen.getByRole('button', { name: /Avatar library/ })).toBeInTheDocument()
  })

  it('is not offered for the banner', () => {
    renderChooser({ slot: 'banner' })
    expect(screen.queryByRole('button', { name: /Avatar library/ })).not.toBeInTheDocument()
  })

  it('opens on the persona\'s own type, copies the pick and reports the new media id and url', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(service, 'copyAvatarToExercise')
    const { onChoose } = renderChooser()
    await user.click(screen.getByRole('button', { name: /Avatar library/ }))
    const region = screen.getByRole('region', { name: 'Choose the avatar from the avatar library' })
    expect(await within(region).findByRole('listbox', { name: 'Agency avatars' })).toBeInTheDocument()
    await user.click(within(region).getByRole('option', { name: 'Shield with cross, navy' }))
    await waitFor(() => expect(onChoose).toHaveBeenCalledTimes(1))
    expect(copy).toHaveBeenCalledWith('agency/agency-shield-cross-navy')
    const choice = onChoose.mock.calls[0]?.[0] as {
      mode: string, mediaId: string, previewUrl: string
    }
    expect(choice.mode).toBe('set')
    expect(choice.previewUrl).toBe('/mock-media/avatar-library/agency/agency-shield-cross-navy.svg')
    // The id is a real exercise media asset, so the persona create / patch will accept it.
    expect(getMockMediaAsset(choice.mediaId)?.kind).toBe('image')
    await waitFor(() => expect(screen.queryByRole('region', { name: /avatar library/ })).not.toBeInTheDocument())
  })

  it('says a failed copy in words, reports nothing, and keeps the picker open', async () => {
    const user = userEvent.setup()
    vi.spyOn(service, 'copyAvatarToExercise')
      .mockRejectedValueOnce(new MediaUploadError(service.AVATAR_LIBRARY_ERROR_TEXT.notFound, 404))
    const { onChoose } = renderChooser()
    await user.click(screen.getByRole('button', { name: /Avatar library/ }))
    await user.click(await screen.findByRole('option', { name: 'Shield with cross, navy' }))
    expect(await screen.findByText('That avatar is no longer in the library. Choose another one.'))
      .toBeInTheDocument()
    expect(onChoose).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox', { name: 'Agency avatars' })).toBeInTheDocument()
  })
})
