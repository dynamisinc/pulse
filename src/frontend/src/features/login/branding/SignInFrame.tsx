/**
 * The page and card every participant sign-in page sits in, dressed with the exercise's branding.
 * It never waits for that branding: the page shows at once in the standard look.
 *
 * World: PARTICIPANT.
 */

import type { ReactNode, Ref } from 'react'
import { SignInBrand } from './SignInBrand'
import { signInBrandStyle, useSignInBranding } from './signInBranding'

interface SignInFrameProps {
  /** The page's own stylesheet: `page`, `card` and the standard brand row. */
  readonly classes: Readonly<Record<string, string | undefined>>
  readonly cardRef?: Ref<HTMLDivElement>
  /** Leaves out the "Pulse" label (the home-screen app, #606). */
  readonly hideProduct?: boolean
  readonly children: ReactNode
}

export function SignInFrame({ classes, cardRef, hideProduct = false, children }: SignInFrameProps) {
  const branding = useSignInBranding()
  return (
    <main className={classes.page} style={signInBrandStyle(branding)}>
      <div ref={cardRef} className={classes.card}>
        <SignInBrand branding={branding} classes={classes} hideProduct={hideProduct} />
        {children}
      </div>
    </main>
  )
}
