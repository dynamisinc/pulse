/**
 * features/press/approval/ReviewLetterhead.tsx
 * ---------------------------------------------------------------------------
 * The org's letterhead on the approval review (press-room story 10), drawn as the composer's
 * sheet draws it and with the sheet's own styles: the logo (or the monogram when there is none
 * or it fails to load), the org name and the address. A null letterhead keeps the name.
 *
 * World: participant. CSS Module over skin variables, no COBRA, no MUI.
 */

import { useState } from 'react'
import { resolveSafeMediaUrl } from '@/core/media/player'
import type { ReleaseLetterheadDto } from '../contract'
import { monogramOf } from '../composer/sheet/draftModel'
import styles from '../composer/sheet/sheet.module.css'

export interface ReviewLetterheadProps {
  readonly name: string
  readonly letterhead: ReleaseLetterheadDto | null
}

export function ReviewLetterhead({ name, letterhead }: ReviewLetterheadProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const logo = letterhead?.logo ?? null
  const src = logo === null || logo.url === failedUrl ? undefined : resolveSafeMediaUrl(logo.url)
  const address = letterhead?.address ?? null
  return (
    <header className={styles.letterhead} data-testid="review-letterhead">
      {src !== undefined
        ? (
          // Decorative: the org name sits beside it as text.
          <img
            className={styles.logo}
            src={src}
            alt=""
            onError={() => setFailedUrl(logo?.url ?? null)}
          />
        )
        : <span className={styles.monogram} aria-hidden="true">{monogramOf(name)}</span>}
      <div className={styles.shrinkable}>
        <p className={styles.orgName}>{name}</p>
        {address === null ? null : <p className={styles.address}>{address}</p>}
      </div>
    </header>
  )
}
