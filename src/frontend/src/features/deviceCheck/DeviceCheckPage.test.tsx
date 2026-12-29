/** exercise-isolation story 09: the device check page and its checks. */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpTransportType } from '@microsoft/signalr'
import { api } from '@/core/services/api'
import { seriousAxeViolations } from '@/test/axe'
import { DeviceCheckPage } from './DeviceCheckPage'

/** Which transports reach the server, set per test. */
const net = vi.hoisted(() => ({ open: [] as number[], tokens: 0 }))

vi.mock('@/core/config/mockData', () => ({ USE_MOCK_DATA: false }))
vi.mock('@/core/services/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@microsoft/signalr', async importOriginal => {
  const real = await importOriginal<typeof import('@microsoft/signalr')>()
  class FakeBuilder {
    private transport = 0
    withUrl(_: string, options: { transport?: number; accessTokenFactory?: unknown }) {
      this.transport = options.transport ?? 0
      if (options.accessTokenFactory) net.tokens++
      return this
    }
    configureLogging() {
      return this
    }
    build() {
      const reaches = net.open.some(open => (open & this.transport) !== 0)
      return {
        start: () => reaches ? Promise.resolve() : Promise.reject(new Error('blocked')),
        invoke: () => Promise.resolve(true),
        stop: () => Promise.resolve(),
      }
    }
  }
  return { ...real, HubConnectionBuilder: FakeBuilder }
})

const post = vi.mocked(api.post)
let picturesLoad = true

/** The server's echo, with a picture to load. */
const answer = (imageUrl: string | null) => post.mockImplementation((_, body) =>
  Promise.resolve({ data: { echo: (body as { echo: string }).echo, imageUrl } }))

beforeEach(() => {
  picturesLoad = true
  net.open = [HttpTransportType.WebSockets, HttpTransportType.LongPolling]
  net.tokens = 0
  post.mockReset()
  answer('https://pictures.example.com/x.png')
  vi.stubGlobal('Image', class {
    onload?: () => void
    onerror?: () => void
    set src(_: string) {
      queueMicrotask(() => (picturesLoad ? this.onload : this.onerror)?.())
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DeviceCheckPage', () => {
  it('says the device is ready when every check works, and sends no sign-in', async () => {
    const { container } = render(<DeviceCheckPage />)

    expect(await screen.findByText('This device is ready for Pulse.')).toBeInTheDocument()
    expect(screen.getAllByText(/: Works$/)).toHaveLength(4)
    expect(screen.queryByText('What to do')).not.toBeInTheDocument()
    expect(post.mock.calls[0]?.[2]?.headers).toEqual({ Authorization: false })
    expect(net.tokens).toBe(0)
    expect(await seriousAxeViolations(container)).toEqual([])
  })

  it('names the addresses to allow when the network blocks Pulse', async () => {
    post.mockRejectedValue(new Error('Network Error'))
    net.open = []
    render(<DeviceCheckPage />)

    expect(await screen.findByText(/^Pulse will not work on this device/)).toBeInTheDocument()
    expect(screen.getByText('Signing in: Does not work')).toBeInTheDocument()
    expect(screen.getByText('Live updates: Does not work')).toBeInTheDocument()
    expect(screen.getByText('Pictures: Not checked')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'What to do' })).toBeInTheDocument()
    expect(screen.getByText(window.location.host)).toBeInTheDocument()
  })

  it('is not fooled by a block page that answers 200', async () => {
    post.mockResolvedValue({ data: '<html>Blocked by policy</html>' })
    render(<DeviceCheckPage />)
    expect(await screen.findByText('Signing in: Does not work')).toBeInTheDocument()
  })

  it('says live updates are slower when only WebSockets are blocked', async () => {
    net.open = [HttpTransportType.LongPolling]
    render(<DeviceCheckPage />)
    expect(await screen.findByText('Live updates: Works, but slower')).toBeInTheDocument()
    expect(await screen.findByText('This device is ready, with the note below.')).toBeInTheDocument()
  })

  it('finds a network that blocks only the picture address', async () => {
    picturesLoad = false
    render(<DeviceCheckPage />)
    expect(await screen.findByText('Pictures: Does not work')).toBeInTheDocument()
    expect(await screen.findByText('pictures.example.com')).toBeInTheDocument()
  })

  it('finds a browser that keeps nothing', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    render(<DeviceCheckPage />)
    expect(await screen.findByText('Staying signed in: Does not work')).toBeInTheDocument()
  })

  it('copies the results for an IT team, and checks again', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    render(<DeviceCheckPage />)
    await user.click(await screen.findByRole('button', { name: 'Copy results' }))

    expect(await screen.findByText(/^Copied/)).toBeInTheDocument()
    expect(write.mock.calls[0]?.[0]).toContain('Signing in: Works')
    expect(write.mock.calls[0]?.[0]).toContain('pictures.example.com')

    await user.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  })
})
