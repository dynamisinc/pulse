/**
 * Portal setup, masthead and modules (exercise-portal story 16): save with `version`, the 409
 * reload-and-reapply that keeps typed input, one PUT for module order and flags, the disabled
 * channel row, the city notice and the logo round trip. Runs against the in-memory mock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { api } from '@/core/services/api'
import { uploadPickedMedia } from '@/core/media/uploadMedia'
import { installFakeUploader, type FakeUploader } from '@/test/fakeMediaUploader'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'
import { PortalSetup } from './PortalSetup'
import {
  editPortalSetupMockConfig,
  resetPortalSetupMock,
  setPortalSetupMockChannels,
} from './portalSetupMock'

vi.mock('@/core/config/offeredFeatures', async () =>
  (await import('@/test/offeredFeatures')).offeredFeaturesMock())
vi.mock('@/core/media/uploadMedia', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/media/uploadMedia')>()
  return { ...actual, uploadPickedMedia: vi.fn() }
})

let uploader: FakeUploader

beforeEach(() => {
  resetPortalSetupMock()
  resetOfferedFeatures()
  uploader = installFakeUploader(vi.mocked(uploadPickedMedia))
})
afterEach(() => vi.restoreAllMocks())

const field = (label: RegExp) => screen.getByRole('textbox', { name: label }) as HTMLInputElement
const type = (label: RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } })
const save = () => fireEvent.click(screen.getByTestId('settings-save'))

async function open() {
  renderRunSheet(<PortalSetup />)
  await screen.findByRole('textbox', { name: /^City/ })
}

const moduleIds = () => within(screen.getByRole('list', { name: 'Modules in portal order' }))
  .getAllByRole('listitem')
  .map(row => row.getAttribute('data-testid')?.replace('module-row-', ''))

describe('the masthead form', () => {
  it('saves the whole config with the version it read', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    type(/^City/, 'Harbor City')
    type(/^Tagline/, 'News you can use')
    save()
    await screen.findByText('Portal settings saved.')
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0]?.[0]).toBe('/portal/config')
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      cityName: 'Harbor City',
      tagline: 'News you can use',
      portalName: null,
      layoutKey: 'anchor',
      skinOverrides: null,
      version: 1,
    })
    expect(put.mock.calls[0]?.[1]).not.toHaveProperty('exerciseId')
    expect(screen.getByTestId('settings-state')).toHaveTextContent('No unsaved changes')

    // The next save carries the new version.
    type(/^Tagline/, 'Updated')
    save()
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put.mock.calls[1]?.[1]).toMatchObject({ version: 2 })
  })

  it('echoes the stored layout overrides byte for byte', async () => {
    const skinOverrides = { color: { accent: '#123456' }, ext: { portal: { band: 2 } } }
    editPortalSetupMockConfig({ skinOverrides })
    const put = vi.spyOn(api, 'put')
    await open()
    type(/^Tagline/, 'x')
    save()
    await waitFor(() => expect(put).toHaveBeenCalled())
    const sent = put.mock.calls[0]?.[1] as { skinOverrides: unknown }
    expect(JSON.stringify(sent.skinOverrides)).toBe(JSON.stringify(skinOverrides))
  })

  it('says it is still saving when Save is pressed again, and sends once', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const real = api.put.bind(api)
    const put = vi.spyOn(api, 'put').mockImplementationOnce(async (...args) => {
      await gate
      return real(...args)
    })
    await open()
    type(/^Tagline/, 'x')
    save()
    save()
    expect(screen.getByTestId('settings-announce')).toHaveTextContent('Still saving…')
    release()
    await screen.findByText('Portal settings saved.')
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('shows the live default name, and says in words when no city is set', async () => {
    await open()
    expect(screen.getByText('Default name from the city: "Atlanta Today"')).toBeInTheDocument()
    type(/^City/, '')
    expect(screen.getByTestId('city-not-set'))
      .toHaveTextContent("City not set: participants will see 'Local Today'")
    type(/^Portal name/, 'Harbor Herald')
    expect(screen.getByTestId('city-not-set'))
      .toHaveTextContent("City not set: participants will see 'Harbor Herald'")
    expect(screen.getByTestId('masthead-preview')).toHaveTextContent('Harbor Herald')
  })

  it('keeps typed input on a 409, then reloads and reapplies over the other change', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    type(/^City/, 'Harbor City')
    editPortalSetupMockConfig({ tagline: 'Set by someone else' })
    save()

    expect(await screen.findByTestId('settings-problem')).toHaveTextContent('changed by someone else')
    expect(screen.getByTestId('settings-problem')).toHaveAttribute('role', 'alert')
    expect(field(/^City/).value).toBe('Harbor City')
    const reapply = screen.getByTestId('settings-reapply')
    await waitFor(() => expect(reapply).toHaveFocus())

    fireEvent.click(reapply)
    await waitFor(() => expect(field(/^Tagline/).value).toBe('Set by someone else'))
    expect(field(/^City/).value).toBe('Harbor City')
    expect(screen.queryByTestId('settings-problem')).not.toBeInTheDocument()

    save()
    await screen.findByText('Portal settings saved.')
    expect(put.mock.calls.at(-1)?.[1]).toMatchObject({
      cityName: 'Harbor City', tagline: 'Set by someone else', version: 2,
    })
  })

  it('keeps what is typed while Reload and reapply is running', async () => {
    await open()
    type(/^City/, 'Mine')
    editPortalSetupMockConfig({ portalName: 'Theirs' })
    save()
    const reapply = await screen.findByTestId('settings-reapply')
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url === '/portal/config') await gate
      return real(url, config)
    })
    fireEvent.click(reapply)
    type(/^Tagline/, 'typed during the reload')
    release()
    await waitFor(() => expect(field(/^Portal name/).value).toBe('Theirs'))
    expect(field(/^Tagline/).value).toBe('typed during the reload')
    expect(field(/^City/).value).toBe('Mine')
  })

  it('puts an unusable logo\'s refusal beside the logo', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(Object.assign(new Error('400'), {
      isAxiosError: true,
      response: {
        status: 400,
        data: { detail: 'logoMediaId does not name an image in this exercise.' },
      },
    }))
    await open()
    type(/^Tagline/, 'x')
    save()
    expect(await screen.findByTestId('logo-error')).toHaveAttribute('role', 'alert')
    expect(screen.queryByTestId('settings-problem')).not.toBeInTheDocument()
    expect(screen.getByTestId('logo-field-choose')).toHaveFocus()
  })

  it('does not take focus from a field being typed in when a reload finishes', async () => {
    await open()
    type(/^City/, 'Mine')
    editPortalSetupMockConfig({ portalName: 'Theirs' })
    save()
    const reapply = await screen.findByTestId('settings-reapply')
    // The conflict moves focus here in an effect that can run after the button appears. Wait for
    // it, or it lands after the focus below and takes it (flaky on a loaded machine).
    await waitFor(() => expect(reapply).toHaveFocus())
    fireEvent.click(reapply)
    field(/^Tagline/).focus()
    await waitFor(() => expect(field(/^Portal name/).value).toBe('Theirs'))
    expect(field(/^Tagline/)).toHaveFocus()
  })

  it('still shows a save failure that says more than the logo refusal', async () => {
    const detail = 'logoMediaId does not name an image in this exercise. cityName is too long.'
    vi.spyOn(api, 'put').mockRejectedValueOnce(Object.assign(new Error('400'), {
      isAxiosError: true,
      response: { status: 400, data: { detail } },
    }))
    await open()
    type(/^Tagline/, 'x')
    save()
    expect(await screen.findByTestId('settings-problem')).toHaveTextContent('cityName is too long.')
    expect(screen.getByTestId('logo-error')).toBeInTheDocument()
  })

  it('names a field both people changed, and keeps the typed value', async () => {
    await open()
    type(/^City/, 'Mine')
    editPortalSetupMockConfig({ cityName: 'Theirs' })
    save()
    fireEvent.click(await screen.findByTestId('settings-reapply'))
    await waitFor(() => expect(screen.getByTestId('settings-announce'))
      .toHaveTextContent('showing yours: City'))
    expect(field(/^City/).value).toBe('Mine')
  })

  it('marks a too-long city and does not send it', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    type(/^City/, 'x'.repeat(55))
    save()
    expect(await screen.findByText('55 characters; the limit is 54.')).toBeInTheDocument()
    expect(put).not.toHaveBeenCalled()
    expect(field(/^City/)).toHaveFocus()
    expect(field(/^City/)).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows a server refusal and keeps the input', async () => {
    vi.spyOn(api, 'put').mockRejectedValueOnce(Object.assign(new Error('400'), {
      isAxiosError: true,
      response: { status: 400, data: { detail: 'tagline contains control or invisible characters.' } },
    }))
    await open()
    type(/^Tagline/, 'bad')
    save()
    expect(await screen.findByTestId('settings-problem'))
      .toHaveTextContent('tagline contains control or invisible characters.')
    expect(field(/^Tagline/).value).toBe('bad')
  })

  it('uploads a logo and saves its media id, and can remove it', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    fireEvent.change(screen.getByTestId('logo-field-input'), {
      target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(uploader.pending).toHaveLength(1))
    // Saving waits for the upload.
    type(/^Tagline/, 'With logo')
    save()
    expect(put).not.toHaveBeenCalled()

    const asset = uploader.byName('logo.png').resolve()
    await screen.findByAltText('Current portal logo')
    save()
    await screen.findByText('Portal settings saved.')
    expect(put.mock.calls[0]?.[1]).toMatchObject({ logoMediaId: asset.id })

    fireEvent.click(screen.getByTestId('logo-field-remove'))
    save()
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put.mock.calls[1]?.[1]).toMatchObject({ logoMediaId: null })
  })

  it('refuses a file that is not an image', async () => {
    await open()
    fireEvent.change(screen.getByTestId('logo-field-input'), {
      target: { files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] },
    })
    expect(await screen.findByText(/Choose an image file/)).toBeInTheDocument()
    expect(uploader.pending).toHaveLength(0)
  })

  it('echoes a stored logo id whose preview could not be signed', async () => {
    editPortalSetupMockConfig({ logoMediaId: 'kept-logo', logo: null })
    const put = vi.spyOn(api, 'put')
    await open()
    expect(screen.getByTestId('logo-field')).toHaveTextContent('preview is unavailable')
    type(/^Tagline/, 'x')
    save()
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect(put.mock.calls[0]?.[1]).toMatchObject({ logoMediaId: 'kept-logo' })
  })
})

describe('the modules', () => {
  it('saves order and flags as one PUT, using buttons', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    expect(moduleIds())
      .toEqual(['topStories', 'socialStream', 'pressLatest', 'weather', 'trending'])
    expect(screen.getByRole('button', { name: 'Move up: Top Stories' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move down: Trending' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Move up: Social Stream' }))
    expect(screen.getByText('Moved Social Stream to position 1 of 5. Save to apply.'))
      .toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move down: Social Stream' })).toHaveFocus())
    fireEvent.click(screen.getByRole('switch', { name: 'Show Weather' }))
    save()
    await screen.findByText('Portal settings saved.')

    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      modules: [
        { id: 'socialStream', enabled: true },
        { id: 'topStories', enabled: true },
        { id: 'pressLatest', enabled: true },
        { id: 'weather', enabled: false },
        { id: 'trending', enabled: true },
      ],
    })
  })

  it('says "Not available yet" for a channel the staff UI does not offer (#936)', async () => {
    hideChannels('press')
    await open()
    const row = await screen.findByTestId('module-row-pressLatest')
    await within(row).findByText('Not available yet')
    expect(within(row).queryByText('Press Room channel is off')).not.toBeInTheDocument()
    expect(within(row).getByRole('switch')).toHaveAccessibleDescription('Not available yet')
  })

  it('says when the Portal channel itself is off for the exercise', async () => {
    setPortalSetupMockChannels(['social', 'news', 'weather'])
    await open()
    const notice = await screen.findByTestId('portal-channel-off')
    expect(notice).toHaveTextContent('Portal is off for this exercise.')
    expect(notice).toHaveTextContent('Exercise Settings')
    expect(notice).toHaveTextContent('Changes here are saved and show once Portal is on.')
    expect(notice).not.toHaveTextContent('Pins')
  })

  it('shows no Portal-off notice while Portal is on', async () => {
    await open()
    await screen.findByTestId('module-row-pressLatest')
    await waitFor(() => expect(screen.getByText('Press Room channel is off')).toBeInTheDocument())
    expect(screen.queryByTestId('portal-channel-off')).not.toBeInTheDocument()
  })

  it('disables a row whose channel is off and says why, keeping its stored flag', async () => {
    const put = vi.spyOn(api, 'put')
    await open()
    const row = await screen.findByTestId('module-row-pressLatest')
    await within(row).findByText('Press Room channel is off')
    expect(within(row).getByRole('switch', { name: 'Show Press Room' })).toBeDisabled()
    expect(within(row).getByRole('switch')).toHaveAccessibleDescription('Press Room channel is off')
    for (const button of within(row).getAllByRole('button')) expect(button).toBeDisabled()

    fireEvent.click(screen.getByRole('switch', { name: 'Show Weather' }))
    save()
    await waitFor(() => expect(put).toHaveBeenCalled())
    expect((put.mock.calls[0]?.[1] as { modules: unknown[] }).modules)
      .toContainEqual({ id: 'pressLatest', enabled: true })
  })

  it('holds the rows while channel status is loading, without calling it a failure', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url === '/channel-nav-config') await gate
      return real(url, config)
    })
    await open()
    expect(screen.getByText('Checking channel status…')).toBeInTheDocument()
    expect(screen.queryByText(/could not be checked/)).not.toBeInTheDocument()
    for (const toggle of screen.getAllByRole('switch', { name: /^Show / })) {
      expect(toggle).toBeDisabled()
    }
    for (const move of screen.getAllByRole('button', { name: /^Move (up|down): (Top|Weather)/ })) {
      expect(move).toBeDisabled()
    }
    release()
    await screen.findByText('Press Room channel is off')
    expect(screen.queryByText('Checking channel status…')).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Show Weather' })).toBeEnabled()
  })

  it('says channel status could not be checked only when the read fails', async () => {
    const real = api.get.bind(api)
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url === '/channel-nav-config') throw new Error('offline')
      return real(url, config)
    })
    await open()
    expect(await screen.findByText(/Channel status could not be checked/)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Show Press Room' })).toBeEnabled()
  })

  it('reads channel status from the server list', async () => {
    setPortalSetupMockChannels(['social'])
    await open()
    expect(await screen.findByText('News channel is off')).toBeInTheDocument()
    expect(screen.getByText('Weather channel is off')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Show Social Stream' })).toBeEnabled()
  })
})
