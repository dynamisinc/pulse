import type { ReactElement } from 'react'
import { IconButton, Tooltip, type IconButtonProps } from '@mui/material'

export interface CobraIconButtonProps
  extends Omit<IconButtonProps, 'aria-label' | 'aria-labelledby' | 'title' | 'children'> {
  /** The button's accessible name, also shown as its tooltip. An icon alone names nothing. */
  label: string
  children: ReactElement
}

/** CobraIconButton - an icon-only button that cannot be built without a name (#960). */
export function CobraIconButton({ label, children, ...rest }: CobraIconButtonProps) {
  return (
    <Tooltip title={label}>
      <IconButton {...rest} aria-label={label}>
        {children}
      </IconButton>
    </Tooltip>
  )
}
