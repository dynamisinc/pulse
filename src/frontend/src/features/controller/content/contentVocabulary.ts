/**
 * features/controller/content/contentVocabulary.ts
 * ---------------------------------------------------------------------------
 * Staff-facing words and rules for the authoring seam: status labels + icons, kind and channel
 * labels, which channel a kind belongs to, and which actions each status offers (the client mirror
 * of the FC-1 state machine in `ContentTransitions.cs`). STAFF world; no UI.
 *
 * The server owns the state machine; these helpers decide only which controls EXIST, so a
 * stale row can still be refused with a 409 and the shell then shows the reload prompt.
 */

import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBan,
  faCalendarCheck,
  faCircleCheck,
  faPencil,
} from '@fortawesome/free-solid-svg-icons'
import type {
  ChannelContentStaffDto,
  ChannelId,
  ContentKind,
  ContentStatus,
} from '@/features/channels/contract'
import { isChannelOffered } from '@/core/config/offeredFeatures'

/** A status's presentation: TEXT + ICON + colour (never colour alone, NFR-001). */
export interface StatusTone {
  readonly label: string
  readonly icon: IconDefinition
  readonly color: string
}

/**
 * The tone colours are the COBRA light-theme palette values
 * (`text.muted`, an amber, `success.main`,
 * `error.main`), each >= 3:1 against white as a non-text mark; the WORD stays in `text.primary`.
 */
export const STATUS_TONES: Readonly<Record<ContentStatus, StatusTone>> = {
  draft: { label: 'Draft', icon: faPencil, color: '#5c5c5a' },
  scheduled: { label: 'Scheduled', icon: faCalendarCheck, color: '#8a5a00' },
  published: { label: 'Published', icon: faCircleCheck, color: '#08682a' },
  retracted: { label: 'Retracted', icon: faBan, color: '#c11b17' },
}

export const KIND_LABELS: Readonly<Record<ContentKind, string>> = {
  article: 'Article',
  release: 'Press release',
  weather_product: 'Weather product',
  forecast: 'Forecast',
}

export const CHANNEL_LABELS: Readonly<Record<ChannelId, string>> = {
  social: 'Social',
  portal: 'Portal',
  news: 'News',
  press: 'Press',
  weather: 'Weather',
}

/** The content channel that owns a kind (FC-1: a kind belongs to exactly one). */
export const KIND_CHANNEL: Readonly<Record<ContentKind, ChannelId>> = {
  article: 'news',
  release: 'press',
  weather_product: 'weather',
  forecast: 'weather',
}

/**
 * Whether the staff UI offers a kind (#936): its channel is not switched out in
 * `core/config/offeredFeatures`. A hidden kind gets no New button, no filter option and no list
 * row; its editor stays registered, so switching the channel back on is the only change needed.
 */
export function isContentKindOffered(kind: ContentKind): boolean {
  return isChannelOffered(KIND_CHANNEL[kind])
}

/** What a revision does for participants, in the words the revise dialog shows. */
export const REVISE_CHOICES = [
  {
    kind: 'update',
    label: 'Update',
    effect: 'Participants see an "Updated" time and your note in the revision history.',
    needsNote: true,
  },
  {
    kind: 'correction',
    label: 'Correction',
    effect: 'Participants see an "Updated" time and your note as an editor\'s correction.',
    needsNote: true,
  },
  {
    kind: 'silent_rewrite',
    label: 'Quiet rewrite',
    effect: 'Participants see the new text and an "Updated" time, but no note and no revision entry.',
    needsNote: false,
  },
] as const

/** The actions a status offers. Mirrors `ContentTransitions`; the server is the authority. */
export interface StatusActions {
  readonly canEdit: boolean
  readonly canPublish: boolean
  readonly canSchedule: boolean
  readonly canUnschedule: boolean
  readonly canRetract: boolean
  readonly canRestore: boolean
  readonly canRevise: boolean
  readonly canFeature: boolean
  readonly canDelete: boolean
  readonly canAttachToInject: boolean
}

export function actionsFor(status: ContentStatus): StatusActions {
  return {
    canEdit: status === 'draft' || status === 'scheduled',
    canPublish: status === 'draft' || status === 'scheduled',
    canSchedule: status === 'draft',
    canUnschedule: status === 'scheduled',
    canRetract: status === 'published',
    canRestore: status === 'retracted',
    canRevise: status === 'published',
    canFeature: status === 'published',
    // Delete is a soft delete; a PUBLISHED item is retracted first (never deleted
    // out from under readers).
    canDelete: status !== 'published',
    canAttachToInject: status === 'draft' || status === 'scheduled',
  }
}

/** An engine draft (NWS-022): flagged, and published only by a controller's own action. */
export function isEngineDraft(item: Pick<ChannelContentStaffDto, 'origin' | 'status'>): boolean {
  return item.origin === 'engine' && item.status === 'draft'
}
