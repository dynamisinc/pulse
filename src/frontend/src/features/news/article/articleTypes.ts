/**
 * features/news/article/articleTypes.ts
 * ---------------------------------------------------------------------------
 * The slot contract for the article page (news-network 04, E4-C2). Every slot
 * the page does NOT own (breaking 07, hero 05, share 09, correction 08,
 * discussion footer 09, rail) is an injectable component typed to the same
 * props: `{ item, skin }`. Story 02's container (or each slot story, once it
 * merges) supplies them; `ArticlePage` fixes WHERE each one sits, so no slot,
 * skin or caller can reorder the page.
 *
 * SLOT RULES: a slot is presentational content inside the page. It renders no `h1` (the head
 * block owns the page's one), no `main` or other page landmark, and no portals. Each slot is
 * wrapped in a `SlotBoundary`: a slot that throws renders nothing and the article stays up.
 *
 * `skin` is the FINALIZED token set of the enclosing outlet scope (`useSkin().tokens`,
 * F13); the epic's "OutletSkin" is that type, `OutletSkinTokens`.
 *
 * World: participant. Types only.
 */

import type { ComponentType } from 'react'
import type {
  ChannelContentDto,
  ChannelContentTombstoneDto,
  OutletSkinTokens,
} from '@/features/channels'

/** The props every injectable slot component takes (implementation.md E4-C2). */
export interface ArticleSlotProps {
  readonly item: ChannelContentDto
  readonly skin: OutletSkinTokens
}

/** The retraction tombstone slot (08) gets the tombstone read, which has no body or headline. */
export interface TombstoneSlotProps {
  readonly item: ChannelContentTombstoneDto
  readonly skin: OutletSkinTokens
}

export type ArticleSlotComponent = ComponentType<ArticleSlotProps>
export type TombstoneSlotComponent = ComponentType<TombstoneSlotProps>

/**
 * A view-telemetry hook (foundation 15's `useContentViewTelemetry`, wired by story 02).
 * Called once per mounted published item; it must be a stable function reference. The
 * page never shows anything it measures (NWS-030).
 */
export type ArticleViewTelemetryHook = (item: ChannelContentDto) => void
