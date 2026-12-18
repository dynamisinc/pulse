/**
 * features/news/revisions/RetractedTombstone.tsx
 * ---------------------------------------------------------------------------
 * The retraction tombstone (news-network 08; XC-010, NWS-013, COR-053): what a retracted
 * story's permalink shows, in the OUTLET's skin, beneath the masthead.
 *
 * WHO OWNS WHAT. `ArticlePage` renders the masthead, `main` and the page's ONE `h1` ("This
 * story is no longer available") for any non-published read and mounts this beneath it. This
 * adds the skin-voiced notice (`ext.news.tombstoneNotice`) and the retraction SCENARIO time
 * (`ScenarioDateline`). It renders no `h1`, no landmark.
 *
 * WHAT IT CANNOT SHOW. Its input is `ChannelContentTombstoneDto`: identity and
 * `retractedScenarioTime` only (the server projects it that way; the client swap on
 * `ContentRetracted` builds the same shape). There is no headline or body to leak, and nothing
 * here reaches for one. No share, link, embed or "read more": the notice stands alone. The
 * discussion footer is the page's and only renders for a published item.
 *
 * FOCUS. When this mounts and focus was stranded (on `body` or the channel scope: a first load,
 * or a LIVE retraction removed the focused body link), focus moves to the page's `h1` so a
 * keyboard / screen-reader reader lands on the notice. Focus the reader put elsewhere is left.
 *
 * Not colour-only (NFR-001): text label, FontAwesome icon (`aria-hidden`), heavy border.
 * Nothing reader-visible says who has seen it (NWS-030).
 * World: participant. Skin variables only; no COBRA, no MUI.
 */

import { useLayoutEffect, useRef } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faFileCircleXmark } from '@fortawesome/free-solid-svg-icons'
import { ScenarioDateline } from '@/features/channels'
import type { TombstoneSlotProps } from '../article/articleTypes'
import { tombstoneLabel, tombstoneNotice } from './revisionModel'
import styles from './revisions.module.css'

export function RetractedTombstone({ item, skin }: TombstoneSlotProps) {
  const root = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const node = root.current
    if (node === null) return
    const active = document.activeElement
    const scope = node.closest('[data-news-channel]')
    const stranded = active === null || active === document.body || active === scope
    if (!stranded) return
    const heading = node.closest('[data-article-state]')?.querySelector<HTMLElement>('h1')
    if (heading === null || heading === undefined) return
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
    heading.focus({ preventScroll: true })
  }, [])

  return (
    <div ref={root} className={styles.tombstone} role="note" data-retraction-notice>
      <p className={styles.notice}>
        <FontAwesomeIcon icon={faFileCircleXmark} className={styles.icon} aria-hidden="true" />
        {' '}
        {tombstoneNotice(skin)}
      </p>
      <p className={styles.retractedAt}>
        <span className={styles.label}>{tombstoneLabel(skin)}</span>
        <ScenarioDateline scenarioTime={item.retractedScenarioTime} format={skin.dateline.format} />
      </p>
    </div>
  )
}
