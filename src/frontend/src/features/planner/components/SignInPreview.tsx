/**
 * What participants will see on the sign-in page with the values being edited. It draws the page's
 * own stylesheet and brand row, so it cannot drift from the real one. A picture of a participant
 * surface inside a staff page: one labeled image, nothing in it can be used.
 */

import { Box, Typography } from '@mui/material'
import { SignInBrand } from '@/features/login/branding/SignInBrand'
import { signInBrandStyle, type SignInBranding } from '@/features/login/branding/signInBranding'
import styles from '@/features/login/pages/ParticipantSignInPage.module.css'

interface SignInPreviewProps {
  readonly branding: SignInBranding
  readonly exerciseName: string
}

export function SignInPreview({ branding, exerciseName }: SignInPreviewProps) {
  const ink = (signInBrandStyle(branding) as Record<string, string | undefined>)['--signin-ink']
  const adjusted = ink !== undefined
    && ![branding.accent, branding.primary].some(color => color?.toLowerCase() === ink.toLowerCase())
  return (
    <Box>
      <Typography component="div" sx={{ fontSize: 14, fontWeight: 700, mb: 0.75 }}>Preview</Typography>
      <Box role="img" aria-label="Preview of the participant sign-in page" sx={{ maxWidth: 420 }}>
        <div
          className={styles.page}
          style={{ ...signInBrandStyle(branding), minHeight: 0, padding: 20 }}
        >
          <div className={styles.card} style={{ padding: 24 }}>
            <SignInBrand branding={branding} classes={styles} />
            <div className={styles.heading}>
              {exerciseName ? `Sign in to ${exerciseName}` : 'Sign in'}
            </div>
            <div className={styles.field}>
              <span className={styles.label}>Sign-in name</span>
              <div className={styles.input} />
            </div>
            <div className={styles.submitLink}>Sign in</div>
            <span className={styles.staffLink} style={{ alignSelf: 'center', fontSize: 14 }}>
              Example link
            </span>
          </div>
        </div>
      </Box>
      {adjusted ? (
        <Typography variant="body2" sx={{ mt: 0.75 }}>
          Your color is too light for text on white, so links use a darker shade of it.
        </Typography>
      ) : null}
    </Box>
  )
}
