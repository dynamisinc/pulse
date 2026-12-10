/**
 * features/controller/content/article/BreakingField.tsx
 * ---------------------------------------------------------------------------
 * The "Breaking banner text" field (news-network story 17, NWS-012). STAFF world (COBRA).
 *
 * Maps to the article payload's `breaking.text` (plain text, 1..120 code points). EMPTY MEANS NO
 * BANNER: the payload then carries `breaking: null`. The help text says what a banner does and does
 * not do, because the publish dialog (not this field) owns alerts: a breaking article only SUGGESTS
 * an advisory there, and a banner never raises an alert-bar entry by itself (NWS-012).
 * The parent strips forbidden characters (`plainText`) before calling `onChange`.
 */

import { CobraTextField } from '@/theme/styledComponents'
import { BREAKING_MAX, PLAIN_TEXT_HINT } from './articleModel'

export interface BreakingFieldProps {
  readonly value: string
  readonly readOnly: boolean
  readonly onChange: (text: string) => void
}

export function BreakingField({ value, readOnly, onChange }: BreakingFieldProps) {
  return (
    <CobraTextField
      size="small"
      fullWidth
      label="Breaking banner text"
      value={value}
      onChange={event => onChange(event.target.value)}
      helperText={`${PLAIN_TEXT_HINT} Leave empty for no banner. A banner only suggests an advisory when you publish; it never raises an alert by itself. ${Array.from(value).length}/${BREAKING_MAX}`}
      slotProps={{
        htmlInput: { maxLength: BREAKING_MAX, readOnly, 'data-testid': 'article-breaking' },
      }}
    />
  )
}
