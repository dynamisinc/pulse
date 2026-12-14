/**
 * features/news/breaking/breakingTestUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY fixtures for news-network 07: the two real skins plus one variant per breaking style,
 * an item factory, and a slot renderer under the skin scope (StrictMode, as the app runs).
 * Never import from app code.
 */

import { StrictMode } from 'react'
import { render } from '@testing-library/react'
import { MOCK_PUBLISHED_ARTICLE } from '@/features/channels/mocks'
import {
  SkinScope,
  type BreakingStyle,
  type ChannelContentDto,
  type OutletSkinTokens,
} from '@/features/channels'
import '../skins/newsExtension'
import { tokens as courierLedger } from '../skins/courier-ledger'
import { tokens as newsline7 } from '../skins/newsline7'
import { BreakingSlot } from './BreakingSlot'

export { courierLedger, newsline7 }

export const REAL_SKINS: readonly (readonly [string, OutletSkinTokens])[] = [
  ['newsline7', newsline7],
  ['courier-ledger', courierLedger],
]

/** Every breaking style with its own vocabulary (national-wire and the-scoop are not on main). */
export const STYLE_SKINS: readonly (readonly [BreakingStyle, OutletSkinTokens])[] = [
  ['bar', newsline7],
  ['rule', courierLedger],
  ['slug', { ...newsline7, breaking: { style: 'slug', vocabulary: 'URGENT' } }],
  ['rotated-flag', { ...newsline7, breaking: { style: 'rotated-flag', vocabulary: 'EXCLUSIVE!!' } }],
]

export function itemWith(breaking: unknown, id = 'item-1'): ChannelContentDto {
  return { ...MOCK_PUBLISHED_ARTICLE, id, payload: breaking === undefined ? {} : { breaking } }
}

export function renderSlot(item: ChannelContentDto, tokens: OutletSkinTokens) {
  const tree = (next: ChannelContentDto, skin: OutletSkinTokens) => (
    <StrictMode>
      <SkinScope scopeId="outlet-breaking-test" tokens={skin}>
        <BreakingSlot item={next} skin={skin} />
      </SkinScope>
    </StrictMode>
  )
  const view = render(tree(item, tokens))
  return {
    ...view,
    update: (next: ChannelContentDto, skin: OutletSkinTokens = tokens) =>
      view.rerender(tree(next, skin)),
  }
}
