import { type ReactNode } from 'react'

/** The `themeScope` of a channel whose pages mount their own skins. */
export function UnskinnedScope({ children }: { readonly children: ReactNode }) {
  return <>{children}</>
}
