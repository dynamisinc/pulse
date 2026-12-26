/**
 * features/weather/staff/model/followUp.ts
 * ---------------------------------------------------------------------------
 * Follow-up actions on a PUBLISHED weather product (weather-source story 11 AC "Follow-up
 * actions"; story 05 owns the server helper). STAFF world, pure, no React.
 *
 *   update   a new issuance replacing this one (new times, new wording)
 *   upgrade  watch or advisory -> warning, IBW to be completed
 *   cancel   ends the product early; clears the earlier alert and raises none (story 04)
 *
 * `availableFollowUps` decides which of them EXIST for a product, so an action that cannot work is
 * absent rather than disabled with no reason. It mirrors the server's 409 rules from what the
 * client can see: only a published, in-time product, never a retracted or expired one, never a
 * cancellation itself, and never an upgrade of a warning. What the client cannot see (a later
 * published cancel already superseding it) the server still refuses, and the UI says so.
 *
 * `buildFollowUpDraft` is the same pre-fill the server helper performs (zones, hazard, IBW copied;
 * `supersedesContentId` set; upgrade sets the type to warning; cancel clears the IBW and seeds a
 * "has been cancelled" body). It is used ONLY by the mock service until story 05 is live; the live
 * server builds its own draft and the client never constructs one for the live path.
 */

import type { ChannelContentStaffDto, ContentWriteRequest } from '@/features/channels/contract'
import { toWriteRequest } from '@/features/controller/content/draftModel'
import { instantToZonedLocal } from '@/features/controller/content/zonedTime'
import { defaultDelivery } from './deliveryModel'
import { BLANK_IBW, readProductForm, writeProductPayload } from './productModel'

export const FOLLOW_UP_ACTIONS = ['update', 'upgrade', 'cancel'] as const
export type FollowUpAction = (typeof FOLLOW_UP_ACTIONS)[number]

export interface FollowUpOption {
  readonly action: FollowUpAction
  readonly label: string
  /** What it does, shown as the button's description. */
  readonly effect: string
}

const OPTIONS: Readonly<Record<FollowUpAction, FollowUpOption>> = {
  update: {
    action: 'update',
    label: 'Draft an update',
    effect: 'Draft a new issuance that replaces this product.',
  },
  upgrade: {
    action: 'upgrade',
    label: 'Upgrade to warning',
    effect: 'Draft a warning that replaces this product. You complete the impact fields.',
  },
  cancel: {
    action: 'cancel',
    label: 'Cancel this product',
    effect: 'Draft a cancellation. It ends this product and clears its alert when published.',
  },
}

/** The follow-ups that exist for `item` at scenario time `now` (empty when none). */
export function availableFollowUps(item: ChannelContentStaffDto, now: Date): FollowUpOption[] {
  if (item.kind !== 'weather_product' || item.status !== 'published' || item.state !== 'published') return []
  const form = readProductForm(item.payload, 'UTC')
  if (form.productType === '' || form.action === 'cancel') return []
  const expires = Date.parse(asString(item.payload.expiresScenarioTime))
  if (Number.isNaN(expires) || now.getTime() >= expires) return []
  const options: FollowUpOption[] = [OPTIONS.update]
  if (form.productType !== 'warning') options.push(OPTIONS.upgrade)
  options.push(OPTIONS.cancel)
  return options
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Why no follow-up exists, in words (shown instead of silently hiding the group). */
export function noFollowUpReason(item: ChannelContentStaffDto, now: Date): string {
  if (item.status !== 'published' || item.state !== 'published') return 'Only a published product can be followed up.'
  const form = readProductForm(item.payload, 'UTC')
  if (form.action === 'cancel') return 'This is a cancellation; nothing follows it.'
  const expires = Date.parse(asString(item.payload.expiresScenarioTime))
  if (!Number.isNaN(expires) && now.getTime() >= expires) {
    return 'This product has expired. Issue a new product instead.'
  }
  return 'No follow-up applies to this product.'
}

const HOUR_MS = 60 * 60 * 1000

/** The draft a follow-up starts as (mock path only; see the header). */
export function buildFollowUpDraft(
  original: ChannelContentStaffDto,
  action: FollowUpAction,
  now: Date,
): ContentWriteRequest {
  const form = readProductForm(original.payload, 'UTC')
  const type = action === 'upgrade' ? 'warning' : form.productType
  const originalExpires = Date.parse(asString(original.payload.expiresScenarioTime))
  const expires = !Number.isNaN(originalExpires) && originalExpires > now.getTime()
    ? new Date(originalExpires)
    : new Date(now.getTime() + HOUR_MS)
  // An update or upgrade of a product not yet in effect keeps its later start (the server rule,
  // story 05 Gate 1 L-3); a cancel takes effect now.
  const originalEffective = Date.parse(asString(original.payload.effectiveScenarioTime))
  const effective = action !== 'cancel' && !Number.isNaN(originalEffective)
    && originalEffective > now.getTime()
    ? new Date(originalEffective)
    : now
  const delivery = defaultDelivery(type, action)
  const next = {
    ...form,
    productType: type,
    action,
    supersedesContentId: original.id,
    effectiveLocal: instantToZonedLocal(effective, 'UTC'),
    expiresLocal: instantToZonedLocal(expires, 'UTC'),
    // A cancel drops the IBW, except a warning keeps it: a published warning must carry the block
    // (story 01, as amended by story 05 Gate 1 M-1), so the cancel keeps what it had.
    ibw: action === 'cancel' && type !== 'warning' ? BLANK_IBW : form.ibw,
    raiseAlert: delivery.raiseAlert,
    postEnabled: delivery.post.enabled,
    postText: null,
  }
  const base = toWriteRequest(original)
  return {
    ...base,
    bodyHtml: action === 'cancel' ? 'This product has been cancelled.' : base.bodyHtml,
    heroMediaId: null,
    media: [],
    payload: writeProductPayload(next, 'UTC'),
    scheduledScenarioTime: null,
    featuredRank: null,
    externalSource: null,
    externalRef: null,
    version: 0,
  }
}
