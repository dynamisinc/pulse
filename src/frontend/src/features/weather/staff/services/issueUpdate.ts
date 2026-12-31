/**
 * features/weather/staff/services/issueUpdate.ts
 * ---------------------------------------------------------------------------
 * The issue-update helper's client seam (weather-source story 11 -> story 05).
 * STAFF world, no UI.
 *
 *   POST /api/weather/products/{id}/issue-update   body { action: update | upgrade | cancel }
 *   -> 200 ChannelContentStaffDto   a DRAFT pre-filled from the original; it never publishes
 *   -> 409                          an invalid transition (upgrade of a warning; any action on an
 *                                   expired, cancelled, replaced, retracted or ahead-of-clock
 *                                   product); its `detail` is a readable sentence and is shown
 *   -> 400                          `invalid`: the copied payload no longer validates (a
 *                                   retry cannot help); a fixed sentence says to create a new
 *                                   product. Its detail can name a field path
 *                                   (`payload.ibw: ...`), which is not for people, so it is
 *                                   never shown
 *   -> other                        a fixed message
 *
 * The story-05 server route is not live yet, so with mock data on (`USE_MOCK_DATA`, the one flip
 * point every service uses) the helper is answered by the in-memory content mock: it applies the
 * same transition rules and creates the draft through the content service's `create`, exactly as
 * the server does through `IContentPublishService.CreateDraftAsync`. With mock data off the call
 * goes to the real route through the shared axios client. Neither path sends an exercise id or an
 * acting human (the session supplies both, XC-001, COR-018). A 2xx body that is not a staff
 * content DTO is rejected (fail closed).
 */

import axios from 'axios'
import { api } from '@/core/services/api'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { scenarioNow } from '@/core/clock'
import { isChannelContentStaffDto, type ChannelContentStaffDto } from '@/features/channels/contract'
import { getContentService } from '@/features/controller/content/contentService'
import { availableFollowUps, buildFollowUpDraft, type FollowUpAction } from '../model/followUp'

export type IssueUpdateErrorKind = 'conflict' | 'invalid' | 'not-found' | 'forbidden' | 'failed'

export class IssueUpdateError extends Error {
  readonly kind: IssueUpdateErrorKind

  constructor(kind: IssueUpdateErrorKind, message: string) {
    super(message)
    this.name = 'IssueUpdateError'
    this.kind = kind
  }
}

const MESSAGES: Readonly<Record<IssueUpdateErrorKind, string>> = {
  conflict:
    'That follow-up no longer applies to this product (it may be expired, cancelled or already replaced).',
  // A 400: the funnel refused the copied payload (a zone deleted since, or old data that fails
  // today's rules). Retrying cannot help, so the sentence says what to do instead.
  invalid: 'This product can\'t be copied as it stands. Create a new product instead.',
  'not-found': 'That product could not be found.',
  forbidden: 'Only controllers can issue a follow-up once the exercise is staged.',
  failed: 'The follow-up could not be created. Try again.',
}

function problemDetail(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null
  const body: unknown = error.response?.data
  if (typeof body === 'object' && body !== null && 'detail' in body) {
    const detail = (body as { detail?: unknown }).detail
    if (typeof detail === 'string' && detail.trim() !== '') return detail
  }
  return null
}

function kindOf(status: number | undefined): IssueUpdateErrorKind {
  if (status === 409) return 'conflict'
  if (status === 400) return 'invalid'
  if (status === 404) return 'not-found'
  if (status === 401 || status === 403) return 'forbidden'
  return 'failed'
}

function toError(error: unknown): IssueUpdateError {
  if (error instanceof IssueUpdateError) return error
  const status = axios.isAxiosError(error) ? error.response?.status : undefined
  const kind = kindOf(status)
  // Only a 409's detail is shown (the server's readable transition sentence); anything else
  // gets the fixed message, so a raw field path (`payload.ibw: ...`) never reaches the screen.
  const detail = kind === 'conflict' ? problemDetail(error) : null
  return new IssueUpdateError(kind, detail ?? MESSAGES[kind])
}

type Created = Promise<ChannelContentStaffDto>

async function issueUpdateMock(id: string, action: FollowUpAction): Created {
  const content = getContentService()
  const original = await content.get(id)
  const now = scenarioNow()
  if (!availableFollowUps(original, now).some(option => option.action === action)) {
    throw new IssueUpdateError('conflict', MESSAGES.conflict)
  }
  return content.create(buildFollowUpDraft(original, action, now))
}

async function issueUpdateLive(id: string, action: FollowUpAction): Created {
  const response = await api.post<unknown>(
    `/weather/products/${encodeURIComponent(id)}/issue-update`,
    { action },
  )
  if (!isChannelContentStaffDto(response.data)) {
    throw new IssueUpdateError('failed', 'The server answered with something this screen cannot read.')
  }
  return response.data
}

/** Creates the follow-up DRAFT for a published product and returns it. Never publishes. */
export async function issueUpdate(id: string, action: FollowUpAction): Created {
  try {
    return USE_MOCK_DATA ? await issueUpdateMock(id, action) : await issueUpdateLive(id, action)
  } catch (error) {
    throw toError(error)
  }
}
