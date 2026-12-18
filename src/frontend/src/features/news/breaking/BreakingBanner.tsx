/**
 * features/news/breaking/BreakingBanner.tsx
 * ---------------------------------------------------------------------------
 * The breaking-news banner (news-network 07; NWS-012, NWS-002, NFR-001; D3-P4). ONE component,
 * drawn by the article's `breaking` slot (`BreakingSlot`) and by the outlet home's lead story
 * (`LeadBreakingBanner`), so a skin renders identically in both places.
 *
 * The OUTLET screams BREAKING, Pulse never does:
 *  - the label is `skin.breaking.vocabulary` verbatim ("BREAKING NEWS", "News Alert", ...);
 *    when the skin's vocabulary is empty there is no label element at all;
 *  - the treatment is `skin.breaking.style` (`bar | rule | slug | rotated-flag`), applied as a
 *    `data-breaking-style` hook the CSS module keys on;
 *  - the body is the controller's `text`, rendered as a React TEXT node (never as HTML) and never
 *    rewritten, trimmed or uppercased by the platform;
 *  - there is no other string: no "Breaking", "Alert", "Exercise" or icon text of ours. The
 *    shape cue (a dot / square / rules / tilt) is CSS-only and carries no text.
 *
 * NOT COLOR-ONLY (NFR-001): the label text, a weight cue and a shape cue all accompany the
 * colour. Text sits on `--pulse-skin-on-breaking` over `--pulse-skin-breaking`, a pair the skin
 * scope clamps to AA. A rotated flag is a static tilt; nothing here animates.
 *
 * Not a landmark and not live: it is a plain block. The polite announcement belongs to
 * `BreakingSlot` (a banner that is simply on the page at load is never announced).
 *
 * World: participant. Skin custom properties only; no COBRA, no MUI.
 */

import type { OutletSkinTokens } from '@/features/channels'
import styles from './BreakingBanner.module.css'

export interface BreakingBannerProps {
  /** The controller's `payload.breaking.text`, verbatim. */
  readonly text: string
  /** The enclosing outlet scope's finalized tokens (`useSkin().tokens`). */
  readonly skin: OutletSkinTokens
}

export function BreakingBanner({ text, skin }: BreakingBannerProps) {
  const { style, vocabulary } = skin.breaking
  const label = vocabulary.trim()
  return (
    <div className={styles.banner} data-breaking-banner data-breaking-style={style}>
      {label !== '' && <span className={styles.label}>{label}</span>}
      <p className={styles.text}>{text}</p>
    </div>
  )
}
