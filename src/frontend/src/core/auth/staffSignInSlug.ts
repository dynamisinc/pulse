/**
 * core/auth/staffSignInSlug.ts
 * ---------------------------------------------------------------------------
 * The stored-slug seam (#835): where a staff member goes after signing out. A staff session signed
 * in at an org address (`/o/{slug}`) returns there, so the next sign-in skips the org choice again;
 * every other staff session returns to the staff sign-in page.
 *
 * The slug is kept in `sessionStorage`, the same tab scope as the staff token (one tab, one staff
 * sign-in). The shared `completeSignIn` writes it for every staff sign-in: the `/o/{slug}` slug
 * the email form passes, or (no slug: the bare host, an org picked from the choice list, the
 * exercise-bound form, the invite landing) clears it. Sign-out does NOT clear it: it is read
 * after the session has ended, to pick the destination, and stays so the same tab keeps returning
 * to the same org address.
 *
 * Not secret: a slug is the public part of an org address. It is re-validated on read (the same
 * shape the sign-in page accepts), so a tampered value can only ever produce `/o/<valid-slug>`.
 * Leaf module: no imports from features (core cannot import features).
 */

/** The `sessionStorage` key. */
export const STAFF_SIGN_IN_SLUG_KEY = 'pulse.staff.signInSlug'

/** Where staff sign in when there is no stored org address (mirrors `STAFF_LOGIN_PATH`). */
export const STAFF_SIGN_IN_FALLBACK_PATH = '/staff/login'

/**
 * The slug shape the org address accepts: a `/o/:slug` value is trimmed and lower-cased, then
 * shown and sent only if it matches. Shared by the sign-in page, the forgot-password page and the
 * stored slug.
 */
export const ORG_SLUG_PATTERN = /^[a-z0-9-]{1,63}$/

/** Remembers this tab's org address slug, or forgets it (`undefined`). Never throws. */
export function rememberStaffSignInSlug(slug: string | undefined): void {
  try {
    if (slug && ORG_SLUG_PATTERN.test(slug)) {
      window.sessionStorage.setItem(STAFF_SIGN_IN_SLUG_KEY, slug)
    } else {
      window.sessionStorage.removeItem(STAFF_SIGN_IN_SLUG_KEY)
    }
  } catch {
    // Storage unavailable: sign-out falls back to the staff sign-in page.
  }
}

/** The stored slug when it is still well-formed, else `undefined`. Never throws. */
export function storedStaffSignInSlug(): string | undefined {
  try {
    const raw = window.sessionStorage.getItem(STAFF_SIGN_IN_SLUG_KEY)
    return raw !== null && ORG_SLUG_PATTERN.test(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

/** Where a staff sign-out lands: `/o/{slug}` for an org-address sign-in, else `/staff/login`. */
export function staffSignOutPath(): string {
  const slug = storedStaffSignInSlug()
  return slug ? `/o/${slug}` : STAFF_SIGN_IN_FALLBACK_PATH
}
