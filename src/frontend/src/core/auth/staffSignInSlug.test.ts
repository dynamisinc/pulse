import { afterEach, describe, expect, it } from 'vitest'
import {
  STAFF_SIGN_IN_SLUG_KEY,
  rememberStaffSignInSlug,
  staffSignOutPath,
  storedStaffSignInSlug,
} from './staffSignInSlug'

afterEach(() => window.sessionStorage.removeItem(STAFF_SIGN_IN_SLUG_KEY))

describe('staffSignInSlug (#835)', () => {
  it('returns to /staff/login with nothing stored', () => {
    expect(staffSignOutPath()).toBe('/staff/login')
  })

  it('returns to the remembered org address', () => {
    rememberStaffSignInSlug('county-em')
    expect(storedStaffSignInSlug()).toBe('county-em')
    expect(staffSignOutPath()).toBe('/o/county-em')
  })

  it('forgets the slug when told to remember none', () => {
    rememberStaffSignInSlug('county-em')
    rememberStaffSignInSlug(undefined)
    expect(staffSignOutPath()).toBe('/staff/login')
  })

  it('never builds a path from a malformed or tampered value', () => {
    rememberStaffSignInSlug('../evil')
    expect(staffSignOutPath()).toBe('/staff/login')
    window.sessionStorage.setItem(STAFF_SIGN_IN_SLUG_KEY, '//evil.example')
    expect(staffSignOutPath()).toBe('/staff/login')
  })
})

describe('staffSignInSlug fallback (#835 review S-004)', () => {
  it('matches the app-shell staff sign-in path (core cannot import it, so pin it here)', async () => {
    const { STAFF_LOGIN_PATH } = await import('@/features/app-shell/constants')
    const { STAFF_SIGN_IN_FALLBACK_PATH } = await import('./staffSignInSlug')
    expect(STAFF_SIGN_IN_FALLBACK_PATH).toBe(STAFF_LOGIN_PATH)
  })
})
