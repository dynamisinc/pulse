/**
 * How an exercise dresses its participant sign-in pages: the logo, brand name and colors a planner
 * set, read before anyone has signed in. With nothing set the pages keep their standard look.
 *
 * ANY COLOR STAYS READABLE (NFR-001, Section 508). A planner may pick any color, so none is used as
 * picked where it carries text: button text is black or white, whichever reads better on the fill,
 * and links, labels, focus rings and the button's edge use the color darkened until it clears 4.5:1
 * on white. The card itself stays white with fixed dark text, whatever the page behind it is.
 *
 * World: PARTICIPANT. Data and pure functions; `SignInBrand` draws the logo row.
 */

import type { CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AxiosRequestConfig } from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api, type PulseRequestFlags } from '@/core/services/api'
import { onColor, parseHex } from '@/features/channels/skin/contrast'
import { accessibleAccent } from '@/features/social/theme/accent'

export interface SignInBranding {
  readonly name: string | null
  readonly logoUrl: string | null
  readonly primary: string | null
  readonly accent: string | null
  readonly surface: string | null
}

export const NO_BRANDING: SignInBranding = {
  name: null, logoUrl: null, primary: null, accent: null, surface: null,
}

const NO_TOKEN: AxiosRequestConfig & PulseRequestFlags = { _pulseSkipAuthAttach: true }

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

/** Only `#rgb` and `#rrggbb` can be measured for contrast, so nothing else is used. */
const hex = (value: unknown): string | null => {
  const color = text(value)
  return color !== null && parseHex(color) !== null ? color : null
}

export async function getSignInBranding(): Promise<SignInBranding> {
  if (USE_MOCK_DATA) return NO_BRANDING
  const { data } = await api.get<Partial<Record<keyof SignInBranding, unknown>> | null>(
    '/auth/participant/branding', NO_TOKEN)
  return {
    name: text(data?.name),
    logoUrl: text(data?.logoUrl),
    primary: hex(data?.primary),
    accent: hex(data?.accent),
    surface: hex(data?.surface),
  }
}

/** Never throws and never blocks a render: until it answers, and if it fails, the standard look. */
export function useSignInBranding(): SignInBranding {
  const { data } = useQuery({
    queryKey: ['login', 'participant-branding'],
    queryFn: getSignInBranding,
    retry: false,
  })
  return data ?? NO_BRANDING
}

/** The custom properties the sign-in stylesheets read, each with the standard color as fallback. */
export function signInBrandStyle(branding: SignInBranding): CSSProperties {
  const vars: Record<`--signin-${string}`, string> = {}
  // Accent is "buttons and links" in the settings; either color stands in for a missing other one.
  const action = hex(branding.accent) ?? hex(branding.primary)
  const main = hex(branding.primary) ?? action
  const surface = hex(branding.surface)
  if (action !== null) {
    vars['--signin-fill'] = action
    vars['--signin-on-fill'] = onColor(action)
    vars['--signin-ink'] = accessibleAccent(action)
  }
  if (main !== null) {
    vars['--signin-band'] = main
    vars['--signin-name'] = accessibleAccent(main)
  }
  if (surface !== null) vars['--signin-page'] = surface
  return vars as CSSProperties
}
