/**
 * features/controller/content/PublishOptionsFields.tsx
 * ---------------------------------------------------------------------------
 * The generic "what else goes out with this" block of the publish and schedule dialogs (story 17,
 * "Publish options"; FC-7a). STAFF world: COBRA text fields, native checkboxes / select,
 * FontAwesome. The state and wire mapping live in `publishOptions.ts`.
 *
 *  - RAISE ALERT (unchecked): severity + headline. The headline starts as the content headline
 *    VERBATIM (D4-010) and the severity as the kind's suggestion; both are suggestions, and nothing
 *    is raised unless the box is checked.
 *  - POST FROM @{handle} (unchecked, D4-004): editable text and a LIVE link-card preview of what
 *  the
 *    post will carry (the item's title and the outlet's name). Without a paired account the option
 *    is shown disabled with the reason.
 *
 * A kind that owns its delivery options never mounts this (the dialogs decide), so two sets of
 * controls cannot conflict. The preview card is staff chrome (a labelled sketch), not the
 * participant link card.
 */

import { useId } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBell, faLink, faShareNodes } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import { ALERT_SEVERITIES } from '@/features/channels/contract'
import {
  ALERT_HEADLINE_MAX,
  POST_TEXT_MAX,
  isAlertSeverity,
  type AlertSeverity,
  type PublishOptionsState,
} from './publishOptions'

export interface PublishOptionsFieldsProps {
  readonly state: PublishOptionsState
  readonly onChange: (next: PublishOptionsState) => void
  /** The content item's headline and its outlet, for the link-card preview. */
  readonly headline: string
  readonly outletName: string
  readonly permalink: string
  /** The outlet's paired persona handle (no leading "@"), or `null` when it has none. */
  readonly outletHandle: string | null
  /** True while the personas that could supply that handle are still loading. */
  readonly outletHandleLoading?: boolean
  /** True when the severity came from the kind's `DefaultAlertMapping` suggestion. */
  readonly severitySuggested: boolean
  readonly error: string | null
}

const SEVERITY_LABELS: Readonly<Record<AlertSeverity, string>> = {
  info: 'Info',
  advisory: 'Advisory',
  emergency: 'Emergency',
}

export function PublishOptionsFields({
  state,
  onChange,
  headline,
  outletName,
  permalink,
  outletHandle,
  outletHandleLoading = false,
  severitySuggested,
  error,
}: PublishOptionsFieldsProps) {
  const id = useId()
  const set = (patch: Partial<PublishOptionsState>): void => onChange({ ...state, ...patch })
  const handleLabel = outletHandle ? `Post from @${outletHandle}` : 'Post from the outlet\'s account'

  return (
    <Box
      component="fieldset"
      data-testid="publish-options"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '6px', m: 0, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, px: 0.5 }}>
        Also when it goes live
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 14, fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={state.raiseAlert}
            onChange={event => set({ raiseAlert: event.target.checked })}
            data-testid="option-raise-alert"
          />
          <FontAwesomeIcon icon={faBell} aria-hidden="true" />
          Raise alert
        </Box>
        {state.raiseAlert ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, pl: 3 }}>
            <CobraTextField
              select
              size="small"
              label="Severity"
              value={state.alertSeverity}
              onChange={event => {
                const value = event.target.value
                if (isAlertSeverity(value)) set({ alertSeverity: value })
              }}
              helperText={severitySuggested
                ? 'Suggested by this kind. It is only a suggestion; nothing is raised unless this box is checked.'
                : undefined}
              slotProps={{ select: { native: true }, htmlInput: { 'data-testid': 'option-alert-severity' } }}
            >
              {ALERT_SEVERITIES.map(severity => (
                <option key={severity} value={severity}>{SEVERITY_LABELS[severity]}</option>
              ))}
            </CobraTextField>
            <CobraTextField
              size="small"
              label="Alert headline"
              value={state.alertHeadline}
              onChange={event => set({ alertHeadline: event.target.value })}
              helperText="Participants see exactly this in the alert bar. It starts as the content headline."
              slotProps={{ htmlInput: { 'data-testid': 'option-alert-headline', maxLength: ALERT_HEADLINE_MAX + 50 } }}
            />
          </Box>
        ) : null}
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box
          component="label"
          sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 14, fontWeight: 600, color: outletHandle ? 'text.primary' : 'text.secondary' }}
        >
          <input
            type="checkbox"
            checked={state.postFromOutlet}
            disabled={!outletHandle}
            onChange={event => set({ postFromOutlet: event.target.checked })}
            aria-describedby={outletHandle ? undefined : `${id}-nohandle`}
            data-testid="option-post-from-outlet"
          />
          <FontAwesomeIcon icon={faShareNodes} aria-hidden="true" />
          {handleLabel}
        </Box>
        {!outletHandle ? (
          <Box id={`${id}-nohandle`} data-testid="option-no-handle" sx={{ pl: 3, fontSize: 12, color: 'text.secondary' }}>
            {outletHandleLoading
              ? 'Checking this outlet\'s paired Social account…'
              : 'This outlet has no paired Social account, so there is nothing to post from.'}
          </Box>
        ) : null}
        {state.postFromOutlet && outletHandle ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, pl: 3 }}>
            <CobraTextField
              size="small"
              multiline
              minRows={2}
              label="Post text"
              value={state.postText}
              onChange={event => set({ postText: event.target.value })}
              helperText={`${state.postText.length}/${POST_TEXT_MAX}`}
              slotProps={{ htmlInput: { 'data-testid': 'option-post-text' } }}
            />
            <Box
              data-testid="option-link-card-preview"
              role="group"
              aria-label="Link card preview"
              sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '6px', p: 1, fontSize: 12, bgcolor: 'background.default' }}
            >
              <Box sx={{ color: 'text.secondary', display: 'flex', alignItems: 'center', gap: 0.75 }}>
                <FontAwesomeIcon icon={faLink} aria-hidden="true" />
                Link card (preview)
              </Box>
              <Box sx={{ fontWeight: 700, fontSize: 13 }} data-testid="option-link-card-title">{headline}</Box>
              <Box sx={{ color: 'text.secondary' }}>
                {outletName}
                {permalink !== '' ? <span>{` · ${permalink}`}</span> : null}
              </Box>
            </Box>
          </Box>
        ) : null}
      </Box>

      {error ? (
        <Box role="alert" data-testid="publish-options-error" sx={{ fontSize: 13 }}>{error}</Box>
      ) : null}
    </Box>
  )
}
