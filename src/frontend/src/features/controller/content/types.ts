/**
 * features/controller/content/types.ts
 * ---------------------------------------------------------------------------
 * The staff authoring seam's own types (channels-foundation story 17, #713).
 * STAFF world, types only.
 *
 * The WIRE shapes (`ChannelContentStaffDto`, `ContentWriteRequest`, `PublishOptions`,
 * `ChannelContentDto` ...) are story 02's, in `@/features/channels/contract`; this
 * file only adds the things the staff API's bodies and errors need that the frozen
 * contract does not name:
 *
 *   - the request bodies of `schedule`, `revise`, `feature` (the live
 *     `StaffContentRequests.cs`, which the story text does not spell out);
 *   - the `publish` response (`{ item, sideEffectWarnings }`);
 *   - the staff outlet row (`GET /api/outlets/staff`);
 *   - the typed error the service throws (`ContentApiError`);
 *   - the list filters.
 *
 * LIVE API vs STORY WORDING (reported to the orchestrator): the list is a plain JSON ARRAY (no
 * `{ items, nextCursor }`), its `outlet` filter is an outlet ID (not a slug), and there is no
 * `mine` filter, so "mine" is applied client-side by `actingHumanId`.
 */

import type {
  ChannelContentDto,
  ChannelContentStaffDto,
  ChannelContentTombstoneDto,
  ChannelId,
  ContentKind,
  ContentStatus,
  ContentWriteRequest,
  OutletDto,
  PublishOptions,
} from '@/features/channels/contract'

/** What a participant would see for an item (`GET /content-items/{id}/preview`). */
export type ContentPreviewDto = ChannelContentDto | ChannelContentTombstoneDto

/** `GET /api/outlets/staff` row: the participant outlet plus the staff-only fields. */
export interface StaffOutletDto extends OutletDto {
  readonly logoMediaId: string | null
  readonly enabled: boolean
  readonly sortOrder: number
  readonly version: number
}

/** The list's filters. `mine` is client-side (the API has no such filter). */
export interface ContentListFilters {
  readonly channel: ChannelId | ''
  /** An outlet ID (the live API filters by id, not slug). */
  readonly outletId: string
  readonly status: ContentStatus | ''
  readonly kind: ContentKind | ''
  readonly mine: boolean
}

export const EMPTY_FILTERS: ContentListFilters = {
  channel: '',
  outletId: '',
  status: '',
  kind: '',
  mine: false,
}

/** `POST /content-items/{id}/schedule` body. */
export interface ContentScheduleBody {
  /** ISO-8601 with an offset or Z; must not be in the past (scenario time). */
  readonly scenarioTime: string
  /** Persisted with the schedule (FC-7a); omitted keeps what is persisted. */
  readonly options?: PublishOptions
}

/** The three revise kinds the API accepts. */
export type ReviseKind = 'update' | 'correction' | 'silent_rewrite'

/** `POST /content-items/{id}/revise` body. */
export interface ContentReviseBody {
  readonly kind: ReviseKind
  /** Required for `update` and `correction`; the participant-visible note. */
  readonly note?: string
  /** The revised fields; `fields.version` is the version being revised. */
  readonly fields: ContentWriteRequest
  /** Whether the Updated stamp moves; absent means true. */
  readonly touchUpdatedStamp?: boolean
}

/** `POST /content-items/{id}/publish` response. */
export interface ContentPublishResponse {
  readonly item: ChannelContentStaffDto
  /** Side effects (alert, paired post) that failed without blocking the publish. */
  readonly sideEffectWarnings: readonly string[]
}

/** What went wrong, in the terms the UI reacts to. */
export type ContentApiErrorKind =
  | 'conflict'
  | 'held'
  | 'invalid'
  | 'notFound'
  | 'unauthorized'
  | 'forbidden'
  | 'rateLimited'
  | 'other'

/**
 * A staff content call that the server refused. `messages` are the server's readable messages
 * (ProblemDetails `errors`, else `detail`); `current` is the item as it is now on a 409.
 */
export class ContentApiError extends Error {
  readonly kind: ContentApiErrorKind
  readonly status: number
  readonly messages: readonly string[]
  readonly current: ChannelContentStaffDto | null

  constructor(
    kind: ContentApiErrorKind,
    status: number,
    messages: readonly string[],
    current: ChannelContentStaffDto | null = null,
  ) {
    super(messages.join(' ') || `Content request failed (${status})`)
    this.name = 'ContentApiError'
    this.kind = kind
    this.status = status
    this.messages = messages
    this.current = current
  }
}

/** The staff service the hooks program against (live axios or the in-memory mock). */
export interface ContentService {
  list(filters: Pick<ContentListFilters, 'channel' | 'outletId' | 'status' | 'kind'>): Promise<ChannelContentStaffDto[]>
  get(id: string): Promise<ChannelContentStaffDto>
  preview(id: string): Promise<ContentPreviewDto>
  outlets(): Promise<StaffOutletDto[]>
  /** Adds the channel's standard outlets; safe to repeat. Resolves to the ones this call created. */
  addDefaultOutlets(channelId: string): Promise<StaffOutletDto[]>
  create(body: ContentWriteRequest): Promise<ChannelContentStaffDto>
  update(id: string, body: ContentWriteRequest): Promise<ChannelContentStaffDto>
  /** Resolves to any side-effect warnings (a 200 body); [] for the usual 204. */
  remove(id: string): Promise<readonly string[]>
  publish(id: string, options: PublishOptions | null): Promise<ContentPublishResponse>
  schedule(id: string, body: ContentScheduleBody): Promise<ChannelContentStaffDto>
  unschedule(id: string): Promise<ChannelContentStaffDto>
  /** `clearAlerts` also takes the alerts this item raised off the bar. */
  retract(id: string, clearAlerts?: boolean): Promise<ChannelContentStaffDto>
  restore(id: string): Promise<ChannelContentStaffDto>
  revise(id: string, body: ContentReviseBody): Promise<ChannelContentStaffDto>
  feature(id: string, rank: number | null): Promise<ChannelContentStaffDto>
}
