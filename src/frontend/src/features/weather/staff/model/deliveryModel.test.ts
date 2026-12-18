/**
 * Weather story 11, AC "Delivery options": the alert mapping is shown, never stored; a warning's
 * alert is locked on; the post defaults on for a watch or warning (Q2) with the headline verbatim.
 * The table is pinned against story 04's `WeatherAlertSeverityMap` (warning -> emergency for every
 * hazard "for now", watch -> advisory, advisory -> info).
 */
import { describe, expect, it } from 'vitest'
import {
  ALERT_BANDS,
  POST_TEXT_MAX,
  alertLocked,
  alertSkipped,
  defaultDelivery,
  defaultPostEnabled,
  effectivePostText,
} from './deliveryModel'

describe('alert mapping', () => {
  it('pins the severity table to story 04', () => {
    expect(ALERT_BANDS.warning.severity).toBe('emergency')
    expect(ALERT_BANDS.watch.severity).toBe('advisory')
    expect(ALERT_BANDS.advisory.severity).toBe('info')
  })

  it('words the warning exactly as D4-010 does', () => {
    expect(ALERT_BANDS.warning.text).toBe('Warning — emergency band on every channel')
  })

  it('every band names its product type in words (never colour alone)', () => {
    for (const [type, band] of Object.entries(ALERT_BANDS)) {
      expect(band.text.toLowerCase()).toContain(type)
    }
  })

  it('locks the alert on for a warning that is not a cancel, and skips it for a cancel', () => {
    expect(alertLocked('warning', 'new')).toBe(true)
    expect(alertLocked('warning', 'upgrade')).toBe(true)
    expect(alertLocked('warning', 'cancel')).toBe(false)
    expect(alertLocked('watch', 'new')).toBe(false)
    expect(alertLocked('', 'new')).toBe(false)
    expect(alertSkipped('cancel')).toBe(true)
    expect(alertSkipped('update')).toBe(false)
  })
})

describe('post defaults (Q2, D4-011)', () => {
  it('checked for a watch or warning, unchecked for an advisory or no type', () => {
    expect(defaultPostEnabled('watch')).toBe(true)
    expect(defaultPostEnabled('warning')).toBe(true)
    expect(defaultPostEnabled('advisory')).toBe(false)
    expect(defaultPostEnabled('')).toBe(false)
  })

  it('the default delivery raises the alert, with the post text null (the headline verbatim)', () => {
    expect(defaultDelivery('watch', 'new')).toEqual({ raiseAlert: true, post: { enabled: true, text: null } })
    expect(defaultDelivery('advisory', 'new')).toEqual({ raiseAlert: true, post: { enabled: false, text: null } })
    expect(defaultDelivery('warning', 'cancel').raiseAlert).toBe(false)
  })

  it('the post says the headline verbatim until it is edited', () => {
    const headline = 'TORNADO WARNING for Kestrel County until 3:15 PM'
    expect(effectivePostText(null, headline)).toBe(headline)
    expect(effectivePostText('Take shelter now.', headline)).toBe('Take shelter now.')
  })

  it('caps the post at 280 code points', () => {
    expect(POST_TEXT_MAX).toBe(280)
  })
})
