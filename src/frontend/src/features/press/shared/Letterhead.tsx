/**
 * features/press/shared/Letterhead.tsx
 * ---------------------------------------------------------------------------
 * An organization's letterhead on the read pages (press-room story 09; PRS-010/011/012): its
 * logo (decorative, the name is text beside it) or a monogram, the name and the address. A logo
 * that fails to load falls back to the monogram. `as` picks the name's element: `h1` on a
 * newsroom, `p` elsewhere. `compact` is the wire row.
 *
 * World: participant. Skin variables, no COBRA, no MUI.
 */

import { useState } from 'react'
import { resolveSafeMediaUrl } from '@/core/media/player'
import type { ContentMediaDto } from '@/features/channels/contract'
import { monogramOf } from '../composer/sheet/draftModel'
import styles from './press.module.css'

export interface LetterheadProps {
  readonly name: string
  readonly logo: ContentMediaDto | null
  readonly address?: string | null
  readonly as?: 'h1' | 'p'
  readonly compact?: boolean
}

export function Letterhead({ name, logo, address, as = 'p', compact = false }: LetterheadProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const src = logo === null || logo.url === failedUrl ? undefined : resolveSafeMediaUrl(logo.url)
  const Name = as
  return (
    <div
      className={compact ? `${styles.letterhead} ${styles.compact}` : styles.letterhead}
      data-testid="press-letterhead"
    >
      {src !== undefined
        ? (
          <img
            className={styles.logo}
            src={src}
            alt=""
            onError={() => setFailedUrl(logo?.url ?? null)}
          />
        )
        : <span className={styles.monogram} aria-hidden="true">{monogramOf(name)}</span>}
      <div className={styles.shrinkable}>
        <Name className={styles.orgName}>{name}</Name>
        {address !== null && address !== undefined
          ? <p className={styles.address}>{address}</p>
          : null}
      </div>
    </div>
  )
}
