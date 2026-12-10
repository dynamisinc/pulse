/**
 * features/controller/content/ParticipantContentPreview.tsx
 * ---------------------------------------------------------------------------
 * The PARTICIPANT-WORLD half of "Preview as participant" for content (story 17, COR-041). It
 * renders the participant DTO the server returns from `GET /content-items/{id}/preview` inside the
 * outlet's own skin scope (`OutletSkinScope`), using the shared channel primitives (scenario
 * dateline, sanitized body, content media). It is the thing inside the staff frame that must not
 * pick the frame up.
 *
 * ## Two worlds (D0 §2)
 * World: PARTICIPANT. This file imports NO COBRA (`@/theme/*`, `styledComponents`), NO staff
 * tokens and NO MUI: `previewTwoWorlds.test.ts` scans its source for exactly that. Its CSS Module
 * is
 * styled only by `--pulse-skin-*` variables with neutral fallbacks, and the stage sets its own
 * fonts, colours and background, so nothing leaks IN from the staff chrome. The skin scope
 * publishes
 * its variables on its own subtree, so nothing leaks OUT either (`SkinScope` tests own that).
 * The staff label strip around this component lives in `ContentPreviewPane.tsx`.
 *
 * ## What it shows
 * A generic article rendering of the participant DTO: kicker, headline, dek, byline, the
 * scenario-time dateline (never wall clock, COR-053), the hero, the sanitized body. A kind's own
 * layout (news article page, weather product card) is that channel's story; this is the faithful
 * generic stand-in the console needs until then. A retracted item previews as the tombstone
 * participants read: no headline, no body.
 *
 * ## It cannot navigate or write
 * Links inside the body are inert (a click is cancelled), so the staff page never moves.
 */

import type { MouseEvent } from 'react'
import {
  ContentMedia,
  SanitizedBody,
  ScenarioDateline,
} from '@/features/channels/primitives'
import { OutletSkinScope, useSkin } from '@/features/channels/skin'
import type { ChannelContentDto, ChannelContentTombstoneDto } from '@/features/channels/contract'
import type { ContentPreviewDto } from './types'
import styles from './ParticipantContentPreview.module.css'

export interface ParticipantContentPreviewProps {
  readonly preview: ContentPreviewDto
  /** The outlet's skin overrides (from the staff outlet list), when known. */
  readonly skinOverrides?: Readonly<Record<string, unknown>> | null
}

function isTombstone(preview: ContentPreviewDto): preview is ChannelContentTombstoneDto {
  return preview.state === 'retracted'
}

function Article({ content }: { readonly content: ChannelContentDto }) {
  const { tokens } = useSkin()
  return (
    <article className={styles.stage} data-testid="participant-preview-article">
      <div className={styles.masthead} data-testid="participant-preview-masthead">{content.outlet.name}</div>
      {content.kicker ? <p className={styles.kicker}>{content.kicker}</p> : null}
      <h1 className={styles.headline}>{content.headline}</h1>
      {content.dek ? <p className={styles.dek}>{content.dek}</p> : null}
      <div className={styles.meta}>
        {content.byline ? <span>{`By ${content.byline.name}`}</span> : null}
        <ScenarioDateline
          scenarioTime={content.publishedScenarioTime}
          updatedScenarioTime={content.updatedScenarioTime}
          format={tokens.dateline.format}
        />
      </div>
      {content.hero ? <ContentMedia media={content.hero} showCaption /> : null}
      <SanitizedBody bodyHtml={content.bodyHtml} className={styles.body} />
    </article>
  )
}

function Tombstone({ tombstone }: { readonly tombstone: ChannelContentTombstoneDto }) {
  const { tokens } = useSkin()
  return (
    <div className={styles.stage} data-testid="participant-preview-tombstone">
      <div className={styles.masthead}>{tombstone.outlet.name}</div>
      <div className={styles.tombstone}>
        <p className={styles.dek}>This item is no longer available.</p>
        <ScenarioDateline
          scenarioTime={tombstone.retractedScenarioTime}
          format={tokens.dateline.format}
        />
      </div>
    </div>
  )
}

export function ParticipantContentPreview({
  preview,
  skinOverrides = null,
}: ParticipantContentPreviewProps) {
  // Links in a preview never leave it: the staff page must not navigate (COR-041).
  const stopLinks = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target instanceof Element && event.target.closest('a') !== null) event.preventDefault()
  }
  return (
    <div onClickCapture={stopLinks} data-testid="participant-preview-root">
      <OutletSkinScope
        outlet={{ slug: preview.outlet.slug, skinKey: preview.outlet.skinKey, skinOverrides }}
      >
        {isTombstone(preview) ? <Tombstone tombstone={preview} /> : <Article content={preview} />}
      </OutletSkinScope>
    </div>
  )
}
