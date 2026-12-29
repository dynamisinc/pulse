/**
 * features/deviceCheck/deviceCheckService.ts
 * ---------------------------------------------------------------------------
 * The checks behind `/check` (exercise-isolation story 09, COR-009). Each one takes the same
 * path as the real app: the API host, the live-updates transport, the picture host, storage.
 *
 * No session: nothing here sends a token or names an exercise.
 */
import {
  HttpTransportType,
  HubConnectionBuilder,
  LogLevel,
  type HubConnection,
} from '@microsoft/signalr'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'

/** `limited` works with a drawback; `unknown` means our side could not check it. */
export type CheckOutcome = 'ok' | 'limited' | 'failed' | 'unknown'

export const CHECK_IDS = ['server', 'live', 'pictures', 'storage'] as const
export type CheckId = (typeof CHECK_IDS)[number]

export type CheckResults = Readonly<Partial<Record<CheckId, CheckOutcome>>>

/** The addresses a network has to allow, for the visitor's IT team. */
export interface CheckedHosts {
  readonly app: string
  readonly server: string
  /** Known only once the server answered. */
  readonly pictures?: string
}

const TIMEOUT_MS = 12_000
const HUB_PATH = '/hubs/device-check'

/** The API's origin: `VITE_API_URL`, or this page's own when the API is proxied. */
export function serverOrigin(): string {
  const base = import.meta.env.VITE_API_URL
  try {
    return new URL(typeof base === 'string' ? base : '', window.location.origin).origin
  } catch {
    return window.location.origin
  }
}

function within<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS)
  })
  return Promise.race([work, limit]).finally(() => clearTimeout(timer))
}

/**
 * Posts a value of our own making and expects it back. A web filter's block page answers 200 too,
 * but cannot echo. The route sits beside the real sign-in routes, so a filter there fails it.
 */
async function checkServer(): Promise<{ outcome: CheckOutcome; imageUrl?: string }> {
  const echo = Math.random().toString(36).slice(2) + Date.now().toString(36)
  try {
    const { data } = await api.post<unknown>('/auth/device-check', { echo }, {
      timeout: TIMEOUT_MS,
      headers: { Authorization: false },
    })
    const body = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
    if (body.echo !== echo) return { outcome: 'failed' }
    return {
      outcome: 'ok',
      ...(typeof body.imageUrl === 'string' ? { imageUrl: body.imageUrl } : {}),
    }
  } catch {
    return { outcome: 'failed' }
  }
}

function buildHub(transport?: HttpTransportType): HubConnection {
  return new HubConnectionBuilder()
    .withUrl(serverOrigin() + HUB_PATH, transport === undefined ? {} : { transport })
    .configureLogging(LogLevel.None)
    .build()
}

async function canTalk(connection: HubConnection): Promise<boolean> {
  try {
    return await within(connection.start().then(() => connection.invoke<boolean>('Ping')))
  } catch {
    return false
  } finally {
    void connection.stop().catch(() => undefined)
  }
}

/** WebSocket first, then whatever the real app would fall back to. */
async function checkLive(): Promise<CheckOutcome> {
  if (await canTalk(buildHub(HttpTransportType.WebSockets))) return 'ok'
  const fallback = HttpTransportType.ServerSentEvents | HttpTransportType.LongPolling
  return await canTalk(buildHub(fallback)) ? 'limited' : 'failed'
}

async function checkPictures(url: string): Promise<CheckOutcome> {
  try {
    await within(new Promise<void>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('blocked'))
      image.src = url
    }))
    return 'ok'
  } catch {
    return 'failed'
  }
}

/** Sign-in is kept in browser storage; some locked-down browsers refuse it. */
function checkStorage(): CheckOutcome {
  const key = 'pulse.deviceCheck'
  try {
    for (const store of [window.localStorage, window.sessionStorage]) {
      store.setItem(key, key)
      const kept = store.getItem(key) === key
      store.removeItem(key)
      if (!kept) return 'failed'
    }
    return 'ok'
  } catch {
    return 'failed'
  }
}

/** Runs every check, reporting each as it finishes. Resolves when all have. */
export async function runDeviceCheck(
  report: (id: CheckId, outcome: CheckOutcome) => void,
): Promise<CheckedHosts> {
  const hosts: CheckedHosts = { app: window.location.host, server: new URL(serverOrigin()).host }
  report('storage', checkStorage())
  if (USE_MOCK_DATA) {
    report('server', 'ok')
    report('live', 'ok')
    report('pictures', 'ok')
    return hosts
  }

  const live = checkLive().then(outcome => report('live', outcome))
  const { outcome, imageUrl } = await checkServer()
  report('server', outcome)
  report('pictures', imageUrl === undefined ? 'unknown' : await checkPictures(imageUrl))
  await live
  return imageUrl === undefined ? hosts : { ...hosts, pictures: new URL(imageUrl).host }
}
