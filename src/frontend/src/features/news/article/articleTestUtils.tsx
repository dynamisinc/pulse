/* eslint-disable react-refresh/only-export-components -- test-only fixtures beside the providers */
/**
 * features/news/article/articleTestUtils.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY fixtures for news-network 04: the skins the page is rendered under (the two real
 * token files on main, plus fake token files standing in for National Wire, The Scoop and a
 * fifth outlet that does not exist), slot stubs, and a `renderArticle` that mounts the page
 * inside a skin scope in a router with the exercise clock pinned. Never import from app code.
 */

import type { ReactNode } from 'react'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import {
  MOCK_OUTLETS,
  MOCK_PUBLISHED_ARTICLE,
  MOCK_RETRACTED_RELEASE,
} from '@/features/channels/mocks'
import {
  NEUTRAL_SKIN_TOKENS,
  SkinScope,
  type ChannelContentDto,
  type OutletDto,
  type OutletSkinTokens,
} from '@/features/channels'
import '../skins/newsExtension'
import { tokens as courierLedger } from '../skins/courier-ledger'
import { tokens as newsline7 } from '../skins/newsline7'
import { ArticlePage, type ArticlePageProps } from '.'
import type { ArticleSlotProps, TombstoneSlotProps } from './articleTypes'

export const OUTLET: OutletDto = MOCK_OUTLETS[0] as OutletDto

export { MOCK_PUBLISHED_ARTICLE, MOCK_RETRACTED_RELEASE }

/** A stand-in built from the neutral tokens: a different look and rail setting per fake. */
function fake(
  type: Partial<OutletSkinTokens['type']>,
  palette: Partial<OutletSkinTokens['palette']>,
  rail: boolean,
  news: Record<string, string | boolean> = {},
  byline = '{name}',
): OutletSkinTokens {
  return {
    ...NEUTRAL_SKIN_TOKENS,
    type: { ...NEUTRAL_SKIN_TOKENS.type, ...type },
    palette: { ...NEUTRAL_SKIN_TOKENS.palette, ...palette },
    byline: { format: byline },
    layout: { ...NEUTRAL_SKIN_TOKENS.layout, rail },
    ext: { news },
  }
}

/**
 * Real: Newsline 7 and Courier-Ledger. FAKE stand-ins (their token files are not on main):
 * National Wire, The Scoop, and a fifth outlet. Said plainly in the report; the layout code
 * names no skin key, so a stand-in exercises the same path.
 */
export const SKINS: readonly (readonly [string, OutletSkinTokens])[] = [
  ['newsline7 (real)', newsline7],
  ['courier-ledger (real)', courierLedger],
  ['national-wire (fake)', fake(
    { kickerFamily: "'IBM Plex Mono', monospace" },
    { accent: '#9a3412', link: '#9a3412' },
    false,
    { kickerCase: 'uppercase', masthead: 'wire-strip' },
    'BY {name}',
  )],
  ['the-scoop (fake)', fake(
    { hedFamily: 'Anton, sans-serif', hedCase: 'uppercase' },
    { accent: '#e6007e', bg: '#ffd400', link: '#000000', text: '#000000', breaking: '#e6007e' },
    true,
    { masthead: 'tabloid-flag' },
  )],
  ['fifth-outlet (fake)', fake(
    { hedFamily: 'Georgia, serif', hedCase: 'small-caps' },
    { accent: '#145a32', link: '#145a32' },
    true,
    { masthead: 'tv-bar', kickerCase: 'small-caps' },
    'Reported by {name}',
  )],
]

export function stub(testId: string) {
  return function Stub({ item }: ArticleSlotProps) {
    return <div data-testid={testId} data-item={item.id}>{testId}</div>
  }
}

export function tombstoneStub({ item }: TombstoneSlotProps) {
  return <div data-testid="tombstone" data-item={item.id}>tombstone</div>
}

export const ALL_SLOTS = {
  breaking: stub('slot-breaking'),
  share: stub('slot-share'),
  hero: stub('slot-hero'),
  correction: stub('slot-correction'),
  footer: stub('slot-footer'),
  rail: stub('slot-rail'),
} satisfies Partial<ArticlePageProps>

/** A published article with every optional head field present. */
export const FULL_ARTICLE: ChannelContentDto = {
  ...MOCK_PUBLISHED_ARTICLE,
  kicker: 'Storm watch',
  byline: { name: 'Dana Reyes', personaId: null },
  payload: { dateline: 'FAIRHAVEN, Fulton County (NW) —' },
  bodyHtml: '<p>Dispatch centers reported longer hold times.</p><h2>What to do</h2><p>Stay calm.</p>',
}

export function renderArticle(
  props: Partial<ArticlePageProps> = {},
  tokens: OutletSkinTokens = NEUTRAL_SKIN_TOKENS,
  wrap: (node: ReactNode) => ReactNode = node => node,
) {
  return render(
    <MemoryRouter>
      <SkinScope scopeId="outlet-newsline-7" tokens={tokens}>
        {wrap(<ArticlePage outlet={OUTLET} item={FULL_ARTICLE} {...props} />)}
      </SkinScope>
    </MemoryRouter>,
  )
}
