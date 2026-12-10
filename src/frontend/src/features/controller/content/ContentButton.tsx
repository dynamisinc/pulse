/**
 * features/controller/content/ContentButton.tsx
 * ---------------------------------------------------------------------------
 * The authoring surface's action button: a thin wrapper over the COBRA buttons
 * (`@/theme/styledComponents`) that gives every action an icon + visible text and an accessible
 * name that STARTS with the visible label (WCAG 2.5.3), at the COBRA light look and a 44 x 44 hit
 * area under a coarse pointer. STAFF world. (The run sheet's `RunSheetButton` is tuned for the dark
 * console chrome; this surface is on the light COBRA work area, so it has its own.)
 */

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  CobraDeleteButton,
  CobraPrimaryButton,
  CobraSecondaryButton,
} from '@/theme/styledComponents'
import { COARSE_TARGET_SX } from '../consoleTouch'

export interface ContentButtonProps {
  readonly label: string
  /** Accessible name; defaults to `label`. Should start with `label`. */
  readonly ariaLabel?: string
  readonly icon?: IconDefinition
  readonly onClick: () => void
  readonly kind?: 'primary' | 'secondary' | 'danger'
  readonly disabled?: boolean
  readonly title?: string
  readonly testId?: string
  readonly pressed?: boolean
  /** Id of the element that describes this button (forwarded as `aria-describedby`). */
  readonly describedBy?: string
}

const dense = { px: 1.5, py: 0.25, fontSize: 13, fontWeight: 600, ...COARSE_TARGET_SX } as const

export function ContentButton({
  label,
  ariaLabel,
  icon,
  onClick,
  kind = 'secondary',
  disabled,
  title,
  testId,
  pressed,
  describedBy,
}: ContentButtonProps) {
  const common = {
    type: 'button' as const,
    size: 'small' as const,
    disabled,
    title,
    onClick,
    'aria-label': ariaLabel ?? label,
    'aria-pressed': pressed,
    'aria-describedby': describedBy,
    'data-testid': testId,
    startIcon: icon ? <FontAwesomeIcon icon={icon} aria-hidden="true" /> : undefined,
    sx: dense,
  }
  if (kind === 'primary') return <CobraPrimaryButton {...common}>{label}</CobraPrimaryButton>
  if (kind === 'danger') return <CobraDeleteButton {...common}>{label}</CobraDeleteButton>
  return <CobraSecondaryButton {...common}>{label}</CobraSecondaryButton>
}
