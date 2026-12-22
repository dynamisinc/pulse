/**
 * features/weather/layout/WeatherMasthead.tsx
 * ---------------------------------------------------------------------------
 * The Weather Desk masthead (weather-source story 06, AC "Fictional identity"; D4-009).
 *
 * Name, tagline and logo come from the outlet (`OutletDto` via `useOutlets('weather')`, F03):
 * "The Weather Desk", never a real agency name or seal. The logo is the outlet's media; when it
 * is missing (null) or fails to load, the name is drawn as a plain text wordmark. The band colour
 * is the skin's `ext.weather.mastheadFill`; text on it is black or white via F13's `onColor`
 * (always AA). Falls back to the skin `accent` when the key is absent.
 *
 * The name is a `p`, not a heading: each page owns the single `h1`. It links to the site home
 * (`/weather`), >= 44 px on coarse pointers. It must sit inside the outlet's `OutletSkinScope`.
 *
 * World: participant. No COBRA, no MUI; no icons needed.
 */

import { useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { onColor, useSkin, type OutletDto } from '@/features/channels'
import { WEATHER_SITE_PATH } from '../routes/paths'
import styles from './layout.module.css'

export interface WeatherMastheadProps {
  readonly outlet: Pick<OutletDto, 'name' | 'tagline' | 'logo'>
}

export function WeatherMasthead({ outlet }: WeatherMastheadProps) {
  const { tokens } = useSkin()
  // Keyed on the URL that failed: a refreshed (re-signed) URL gets a fresh try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const configured = tokens.ext?.weather?.mastheadFill
  const fill = typeof configured === 'string' ? configured : tokens.palette.accent
  const style = { '--wx-band': fill, '--wx-on-band': onColor(fill) } as CSSProperties
  const tagline = outlet.tagline?.trim() ?? ''
  const logo = outlet.logo !== null && outlet.logo.url === failedUrl ? null : outlet.logo

  return (
    <section className={styles.masthead} style={style} aria-label={outlet.name} data-testid="weather-masthead">
      <div className={styles.mastheadWell}>
        <p className={styles.mastheadName}>
          <Link to={WEATHER_SITE_PATH} className={styles.mastheadLink}>
            {logo
              ? (
                <img
                  className={styles.logo}
                  src={logo.url}
                  alt={outlet.name}
                  width={logo.width ?? undefined}
                  height={logo.height ?? undefined}
                  onError={() => setFailedUrl(logo.url)}
                />
              )
              : <span data-testid="weather-wordmark">{outlet.name}</span>}
          </Link>
        </p>
        {tagline !== '' && <p className={styles.mastheadTagline}>{tagline}</p>}
      </div>
    </section>
  )
}
