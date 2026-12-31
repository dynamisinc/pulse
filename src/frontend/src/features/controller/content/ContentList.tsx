/**
 * features/controller/content/ContentList.tsx
 * ---------------------------------------------------------------------------
 * The "Channel content" list (story 17 AC "List"; ENGINE DRAFTS AC). STAFF world: COBRA fields and
 * buttons, FontAwesome, MUI 9 `sx`-only; presentational (the shell owns the data and the polling).
 *
 *  - FILTERS: channel, outlet, status, kind and "Last changed by me" (client-side; the API has no
 *    such filter, and the staff DTO carries the LAST ACTOR, not the author, so the label says so).
 *  - ROWS: status as ICON + TEXT + colour (`ContentStatusChip`, never colour alone), an "Engine
 *    draft" flag for `origin: engine` drafts (published only by a controller action, NWS-022), the
 *    kind, headline, channel / outlet, a scenario / wall time pair where there is one, and
 *    "Featured #n" / "Background" tags (staff only, XC-002), and "Alert on the bar" while an alert
 *    it raised is still up (#1101).
 *  - DIDN'T PUBLISH: a draft whose scheduled publish failed says when it was due and why (#1008).
 *  - ACTIONS: Preview for everyone. A controller also gets Edit (draft / scheduled), Revise
 *    (published) or Open (retracted) on EVERY row. A kind with no registered editor says "No editor
 *    for this kind" on the row and opens as "Manage": the item view still offers Publish, Schedule,
 *    Unschedule, Retract, Restore, Delete and Feature (review H-1), only editing needs an editor.
 *    Read-only roles get NO mutating control: absent, not disabled (COR-015 parity).
 *  - TRUNCATION (review M-5): the service asks for `limit` rows; when exactly that many come back a
 *    note says so ("Showing the newest N. Filter to narrow.").
 *  - SWITCHED-OUT CHANNELS (#936, `core/config/offeredFeatures`): their kinds' rows, their channel
 *    and kind filter options and their outlets are left out, so nobody lands on a half-built
 *    channel.
 *  - A polite status line announces the row count when it changes, so the live list is not silent
 *    to a screen reader and does not thrash on every poll.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faEye, faPen, faPenToSquare, faRobot, faStar, faTag } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import {
  CHANNEL_LABELS,
  KIND_LABELS,
  STATUS_TONES,
  isContentKindOffered,
  isEngineDraft,
} from './contentVocabulary'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import {
  CONTENT_CHANNEL_IDS,
  CONTENT_KINDS,
  CONTENT_STATUSES,
  isContentKind,
  isContentStatus,
  isContentChannelId,
  type ChannelContentStaffDto,
} from '@/features/channels/contract'
import { AlertOnBarTag } from './AlertOnBarTag'
import { ContentButton } from './ContentButton'
import { COARSE_GAP_SX } from '../consoleTouch'
import { ContentStatusChip } from './ContentStatusChip'
import { ScenarioWallPair } from './ScenarioWallPair'
import { ScheduleFailureNotice } from './ScheduleFailureNotice'
import type { ContentListFilters, StaffOutletDto } from './types'

export interface ContentListProps {
  readonly items: readonly ChannelContentStaffDto[]
  readonly outlets: readonly StaffOutletDto[]
  readonly filters: ContentListFilters
  readonly onFiltersChange: (next: ContentListFilters) => void
  /** Whether a kind has a registered editor (decides Edit vs the disabled "No editor" row). */
  readonly hasEditor: (kind: ChannelContentStaffDto['kind']) => boolean
  /** A controller: the only role that sees any mutating control. */
  readonly canControl: boolean
  /** The caller's staff id, for "Mine" and the "(you)" suffix; `undefined` until known. */
  readonly me: string | undefined
  readonly nameOf: (id: string | undefined) => string | undefined
  readonly onOpen: (item: ChannelContentStaffDto) => void
  readonly onPreview: (item: ChannelContentStaffDto) => void
  readonly loading: boolean
  readonly failed: boolean
  /** The items whose alert is on the participants' alert bar now. */
  readonly alertItemIds?: ReadonlySet<string>
  /** The page size requested from the API; reaching it means the list may be cut off. */
  readonly limit?: number
}

/**
 * The filter selects always show a value ("All channels"...), so their label must stay shrunk above
 * the outline. MUI does not shrink a native select whose value is the empty string by itself, and
 * the label would be drawn on top of the selected text.
 */
const FILTER_LABEL = { shrink: true } as const

export function ContentList({
  items,
  outlets,
  filters,
  onFiltersChange,
  hasEditor,
  canControl,
  me,
  nameOf,
  onOpen,
  onPreview,
  loading,
  failed,
  limit,
  alertItemIds,
}: ContentListProps) {
  const set = (patch: Partial<ContentListFilters>): void =>
    onFiltersChange({ ...filters, ...patch })
  // A kind whose channel is switched out (#936) has no rows, filter options or outlets here.
  const offeredItems = items.filter(item => isContentKindOffered(item.kind))
  const visible = filters.mine && me !== undefined
    ? offeredItems.filter(item => item.actingHumanId === me)
    : offeredItems
  const outletChoices = outlets.filter(outlet =>
    isChannelOffered(outlet.channelId)
    && (filters.channel === '' || outlet.channelId === filters.channel))

  return (
    <Box component="section" aria-label="Channel content" data-testid="content-list" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box
        role="group"
        aria-label="Filter content"
        sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}
      >
        <CobraTextField
          select
          size="small"
          label="Channel"
          value={filters.channel}
          onChange={event => {
            const value = event.target.value
            set({ channel: isContentChannelId(value) ? value : '', outletId: '' })
          }}
          slotProps={{
            select: { native: true },
            htmlInput: { 'data-testid': 'filter-channel' },
            inputLabel: FILTER_LABEL,
          }}
        >
          <option value="">All channels</option>
          {CONTENT_CHANNEL_IDS.filter(isChannelOffered).map(id => (
            <option key={id} value={id}>{CHANNEL_LABELS[id]}</option>
          ))}
        </CobraTextField>
        <CobraTextField
          select
          size="small"
          label="Outlet"
          value={filters.outletId}
          onChange={event => set({ outletId: event.target.value })}
          slotProps={{
            select: { native: true },
            htmlInput: { 'data-testid': 'filter-outlet' },
            inputLabel: FILTER_LABEL,
          }}
        >
          <option value="">All outlets</option>
          {outletChoices.map(outlet => (
            <option key={outlet.id} value={outlet.id}>{outlet.name}</option>
          ))}
        </CobraTextField>
        <CobraTextField
          select
          size="small"
          label="Status"
          value={filters.status}
          onChange={event => set({ status: isContentStatus(event.target.value) ? event.target.value : '' })}
          slotProps={{
            select: { native: true },
            htmlInput: { 'data-testid': 'filter-status' },
            inputLabel: FILTER_LABEL,
          }}
        >
          <option value="">All statuses</option>
          {CONTENT_STATUSES.map(status => (
            <option key={status} value={status}>{STATUS_TONES[status].label}</option>
          ))}
        </CobraTextField>
        <CobraTextField
          select
          size="small"
          label="Kind"
          value={filters.kind}
          onChange={event => set({ kind: isContentKind(event.target.value) ? event.target.value : '' })}
          slotProps={{
            select: { native: true },
            htmlInput: { 'data-testid': 'filter-kind' },
            inputLabel: FILTER_LABEL,
          }}
        >
          <option value="">All kinds</option>
          {CONTENT_KINDS.filter(isContentKindOffered).map(kind => (
            <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
          ))}
        </CobraTextField>
        <Box component="label" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 14 }}>
          <input
            type="checkbox"
            checked={filters.mine}
            onChange={event => set({ mine: event.target.checked })}
            data-testid="filter-mine"
          />
          Last changed by me
        </Box>
      </Box>

      <Box role="status" aria-live="polite" data-testid="content-count" sx={{ fontSize: 12, color: 'text.secondary' }}>
        {loading ? 'Loading content…' : `${visible.length} ${visible.length === 1 ? 'item' : 'items'}`}
      </Box>
      {limit !== undefined && items.length >= limit ? (
        <Box data-testid="content-truncated" sx={{ fontSize: 12, color: 'text.secondary' }}>
          {`Showing the newest ${limit}. Filter to narrow.`}
        </Box>
      ) : null}
      {failed ? (
        <Box role="alert" data-testid="content-list-error" sx={{ fontSize: 13 }}>
          The content list could not be refreshed. Showing the last rows; trying again.
        </Box>
      ) : null}

      {visible.length === 0 && !loading ? (
        <Box data-testid="content-empty" sx={{ fontSize: 14, color: 'text.secondary', py: 2 }}>
          No content matches these filters.
        </Box>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {visible.map(item => {
            const engine = isEngineDraft(item)
            const editorExists = hasEditor(item.kind)
            const owner = nameOf(item.actingHumanId)
            const openLabel = !editorExists
              ? 'Manage'
              : item.status === 'published' ? 'Revise' : item.status === 'retracted' ? 'Open' : 'Edit'
            return (
              <Box
                component="li"
                key={item.id}
                data-testid="content-row"
                data-item-id={item.id}
                data-status={item.status}
                sx={{
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: '8px',
                  bgcolor: 'background.paper',
                  p: 1.25,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 0.75,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 }}>
                  <ContentStatusChip status={item.status} />
                  {engine ? (
                    <Box
                      component="span"
                      data-testid="engine-draft-flag"
                      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 12, fontWeight: 700, border: '1px solid', borderColor: 'divider', borderRadius: '999px', px: 0.875 }}
                    >
                      <FontAwesomeIcon icon={faRobot} aria-hidden="true" />
                      Engine draft
                    </Box>
                  ) : null}
                  <Box component="span" sx={{ fontSize: 12, color: 'text.secondary' }}>{KIND_LABELS[item.kind]}</Box>
                  <Box component="span" data-testid="content-headline" sx={{ fontSize: 14, fontWeight: 700, flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>
                    {item.headline}
                  </Box>
                  {item.featuredRank !== null ? (
                    <Box component="span" data-testid="featured-tag" sx={{ fontSize: 12, display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                      <FontAwesomeIcon icon={faStar} aria-hidden="true" />
                      {`Featured #${item.featuredRank}`}
                    </Box>
                  ) : null}
                  {alertItemIds?.has(item.id) ? <AlertOnBarTag /> : null}
                  {item.background ? (
                    <Box component="span" data-testid="background-tag" sx={{ fontSize: 12, display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                      <FontAwesomeIcon icon={faTag} aria-hidden="true" />
                      Background
                    </Box>
                  ) : null}
                </Box>

                <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center', fontSize: 12, color: 'text.secondary' }}>
                  <span>{`${CHANNEL_LABELS[item.channelId]} · ${item.outlet.name}`}</span>
                  {item.status === 'scheduled' && item.scheduledScenarioTime ? (
                    <Box component="span" sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center' }}>
                      <span>Publishes</span>
                      <ScenarioWallPair scenarioTime={item.scheduledScenarioTime} testId="row-scheduled-pair" />
                    </Box>
                  ) : null}
                  {item.publishedScenarioTime && (item.status === 'published' || item.status === 'retracted') ? (
                    <Box component="span" sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center' }}>
                      <span>Published</span>
                      <ScenarioWallPair
                        scenarioTime={item.publishedScenarioTime}
                        wall={item.publishedWallClock}
                        testId="row-published-pair"
                      />
                    </Box>
                  ) : null}
                  <span data-testid="content-owner">
                    {owner ? `Last changed by ${owner}${item.actingHumanId === me ? ' (you)' : ''}` : item.origin === 'controller' ? '' : `Origin: ${item.origin}`}
                  </span>
                </Box>

                <ScheduleFailureNotice item={item} />

                {engine ? (
                  <Box sx={{ fontSize: 12, color: 'text.secondary' }} data-testid="engine-draft-note">
                    Only a controller can publish this. The engine review queue is the primary place
                    to review it.
                  </Box>
                ) : null}

                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', ...COARSE_GAP_SX }}>
                  <ContentButton
                    icon={faEye}
                    label="Preview"
                    ariaLabel={`Preview ${item.headline}`}
                    testId="row-preview"
                    onClick={() => onPreview(item)}
                  />
                  {canControl ? (
                    <ContentButton
                      icon={item.status === 'published' ? faPenToSquare : faPen}
                      label={openLabel}
                      ariaLabel={`${openLabel} ${item.headline}`}
                      testId="row-open"
                      onClick={() => onOpen(item)}
                    />
                  ) : null}
                  {canControl && !editorExists ? (
                    <Box component="span" data-testid="row-no-editor" sx={{ fontSize: 12, color: 'text.secondary' }}>
                      No editor for this kind
                    </Box>
                  ) : null}
                </Box>
              </Box>
            )
          })}
        </Box>
      )}
    </Box>
  )
}
