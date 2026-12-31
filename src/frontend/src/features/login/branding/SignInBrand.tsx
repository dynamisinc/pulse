/**
 * The top row of a participant sign-in card: the exercise's logo, else its brand name, else the
 * standard "Pulse" label. World: PARTICIPANT.
 */

import { useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTowerBroadcast } from '@fortawesome/free-solid-svg-icons'
import type { SignInBranding } from './signInBranding'
import styles from './SignInBrand.module.css'

interface SignInBrandProps {
  readonly branding: SignInBranding
  /** The page's own classes for the standard row. */
  readonly classes: Readonly<Record<string, string | undefined>>
  /** Leaves out the "Pulse" label (the home-screen app, #606). The exercise's own brand still shows. */
  readonly hideProduct?: boolean
}

export function SignInBrand({ branding, classes, hideProduct = false }: SignInBrandProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const { name, logoUrl } = branding

  if (logoUrl !== null && logoUrl !== failedUrl) {
    return (
      <img
        src={logoUrl}
        alt={name ?? 'Exercise logo'}
        className={styles.logo}
        onError={() => setFailedUrl(logoUrl)}
      />
    )
  }
  if (name !== null) return <div className={styles.name}>{name}</div>
  if (hideProduct) return null
  return (
    <div className={classes.brandRow}>
      <FontAwesomeIcon icon={faTowerBroadcast} aria-hidden className={classes.brandIcon} />
      <span className={classes.brandLabel}>Pulse</span>
    </div>
  )
}
