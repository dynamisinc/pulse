/**
 * features/weather/staff/deliveryOptions/DeliveryOptions.tsx
 * ---------------------------------------------------------------------------
 * The product editor's delivery block (weather-source story 11 AC "Delivery options"; D4-010,
 * D4-011 #10; FC-7a). STAFF world. The shell HIDES its generic alert / post block for this kind
 * (`ownsDeliveryOptions`), so these controls are the only place delivery is chosen; they persist
 * into the payload `delivery` block, which the scheduler and inject fire honour at publish time
 * with no dialog (story 04).
 *
 *  "Raise alert": shows the severity the product type maps to as READ-ONLY text ("Warning -
 *  emergency band on every channel"); locked ON for a warning; a cancel clears the earlier alert
 *  and raises none, so it shows that instead of a checkbox. No severity is stored or chosen.
 *
 *  "Post from @WeatherDesk": the exact link card is shown (the text, then the product's link);
 *  the default text is the HEADLINE VERBATIM (editable before publish, capped at 280 code points,
 *  "Use the headline" restores the default). The default checked state follows Q2: on for a watch
 *  or warning, off for an advisory.
 *
 * Read-only: the text of each choice, no controls.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBell, faLock, faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import { ContentButton } from '@/features/controller/content/ContentButton'
import type { WeatherProductAction, WeatherProductType } from '@/features/weather/contract'
import {
  ALERT_BANDS,
  POST_TEXT_MAX,
  alertLocked,
  alertSkipped,
  effectivePostText,
} from '../model/deliveryModel'
import { codePoints, cleanBlock, measured } from '../model/text'
import { ProblemText } from '../components/FieldProblem'

export interface DeliveryOptionsProps {
  readonly productType: WeatherProductType | ''
  readonly action: WeatherProductAction
  readonly headline: string
  readonly raiseAlert: boolean
  readonly postEnabled: boolean
  /** `null` = the headline verbatim. */
  readonly postText: string | null
  /** The product's host-relative link, once it has one (saved); else the card says it follows. */
  readonly permalink: string | null
  readonly readOnly: boolean
  readonly postError?: string | null
  readonly onChange: (patch: {
    readonly raiseAlert?: boolean
    readonly postEnabled?: boolean
    readonly postText?: string | null
  }) => void
}

export function DeliveryOptions(props: DeliveryOptionsProps) {
  const {
    productType, action, headline, raiseAlert, postEnabled, postText, permalink, readOnly,
    postError, onChange,
  } = props
  const band = productType === '' ? null : ALERT_BANDS[productType]
  const locked = alertLocked(productType, action)
  const skipped = alertSkipped(action)
  const text = effectivePostText(postText, headline)
  const length = codePoints(measured(text))
  return (
    <Box
      component="fieldset"
      data-testid="weather-delivery"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.5, m: 0, display: 'flex', flexDirection: 'column', gap: 1.25, minWidth: 0 }}
    >
      <Box component="legend" sx={{ fontSize: 14, fontWeight: 700, px: 0.5 }}>Delivery when it publishes</Box>

      <Box data-testid="delivery-alert" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
        {skipped ? (
          <Box sx={{ fontSize: 14 }} data-testid="delivery-alert-cancel">
            <FontAwesomeIcon icon={faBell} aria-hidden="true" />{' '}
            A cancellation clears the earlier alert and raises none.
          </Box>
        ) : (
          <Box component="label" sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center', fontSize: 14 }}>
            <input
              type="checkbox"
              checked={locked ? true : raiseAlert}
              disabled={readOnly || locked}
              onChange={event => onChange({ raiseAlert: event.target.checked })}
              data-testid="delivery-raise-alert"
            />
            Raise alert
            {locked ? (
              <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 12, fontWeight: 700 }}>
                <FontAwesomeIcon icon={faLock} aria-hidden="true" />
                locked on for a warning
              </Box>
            ) : null}
          </Box>
        )}
        {!skipped ? (
          <Box data-testid="delivery-alert-band" sx={{ fontSize: 13, color: 'text.secondary', pl: 3 }}>
            {band !== null ? band.text : 'Choose a product type to see the alert it raises.'}
          </Box>
        ) : null}
      </Box>

      <Box data-testid="delivery-post" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        <Box component="label" sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center', fontSize: 14 }}>
          <input
            type="checkbox"
            checked={postEnabled}
            disabled={readOnly}
            onChange={event => onChange({ postEnabled: event.target.checked })}
            data-testid="delivery-post-enabled"
          />
          Post from @WeatherDesk
        </Box>
        {postEnabled ? (
          <>
            <CobraTextField
              size="small"
              fullWidth
              multiline
              minRows={2}
              label="Post text"
              value={text}
              error={Boolean(postError) || length > POST_TEXT_MAX}
              helperText={postError
                ? <ProblemText message={postError} />
                : `${length} of ${POST_TEXT_MAX}. ${postText === null ? 'The headline, verbatim.' : 'Edited from the headline.'}`}
              onChange={event => onChange({ postText: cleanBlock(event.target.value) })}
              slotProps={{ htmlInput: { readOnly, 'data-testid': 'delivery-post-text' } }}
            />
            {!readOnly && postText !== null ? (
              <Box>
                <ContentButton
                  label="Use the headline"
                  icon={faRotateLeft}
                  testId="delivery-post-reset"
                  onClick={() => onChange({ postText: null })}
                />
              </Box>
            ) : null}
            <Box
              data-testid="delivery-link-card"
              sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '6px', p: 1, fontSize: 13, bgcolor: 'background.default' }}
            >
              <Box sx={{ fontWeight: 700 }}>@WeatherDesk</Box>
              <Box data-testid="delivery-link-card-text" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</Box>
              <Box sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }} data-testid="delivery-link-card-link">
                {permalink ?? 'The link to this product is added when it is saved.'}
              </Box>
            </Box>
          </>
        ) : null}
      </Box>
    </Box>
  )
}
