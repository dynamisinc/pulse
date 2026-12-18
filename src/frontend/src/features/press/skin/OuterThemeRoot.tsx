/**
 * features/press/skin/OuterThemeRoot.tsx
 * ---------------------------------------------------------------------------
 * A plain, neutral MUI theme ROOT for the press subtree (press-room story 07; gate-1 B-2).
 *
 * WHY. `SkinScope` (channels foundation, not edited here) mounts its skin with a FUNCTION theme
 * (`<ThemeProvider theme={() => skinTheme}>`) so the skin replaces, never merges over, an outer
 * theme. MUI warns ("You are providing a theme function prop ... no outer theme is present") when
 * there is NO outer `ThemeProvider`, and the participant shell has none: `BrandThemeProvider`
 * is a CSS-variable scope, not an MUI provider. Social mounts its own `ThemeProvider` first, so
 * it never warns; any outlet skin mounted directly under the shell does. Mounting this root
 * above the press skin gives the function theme an outer theme to replace.
 *
 * It paints nothing and carries no look: the default theme is discarded the moment the skin
 * scope mounts, and press renders no MUI component. It is NOT the COBRA theme.
 *
 * World: participant.
 */

import { useMemo, type ReactNode } from 'react'
import { ThemeProvider, createTheme } from '@mui/material/styles'

export function OuterThemeRoot({ children }: { readonly children: ReactNode }) {
  const theme = useMemo(() => createTheme(), [])
  return <ThemeProvider theme={theme}>{children}</ThemeProvider>
}
