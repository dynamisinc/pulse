/**
 * features/controller/content/publishOptions.test.ts
 * ---------------------------------------------------------------------------
 * Pure unit tests of the publish / schedule options (FC-7, FC-7a): the defaults (nothing checked,
 * the headline carried verbatim, severity only a suggestion), the wire shape for every combination,
 * the owns-delivery-options rule (no options on the call), the length guards
 * and the severity guard.
 */
import { describe, expect, it } from 'vitest'
import {
  ALERT_HEADLINE_MAX,
  POST_TEXT_MAX,
  defaultPublishOptionsState,
  isAlertSeverity,
  optionsError,
  toPublishOptions,
} from './publishOptions'

const item = { headline: 'Bridge closed at Mill Road' }

describe('defaultPublishOptionsState', () => {
  it('checks nothing and carries the headline verbatim', () => {
    expect(defaultPublishOptionsState(item)).toEqual({
      raiseAlert: false,
      alertSeverity: 'advisory',
      alertHeadline: 'Bridge closed at Mill Road',
      postFromOutlet: false,
      postText: 'Bridge closed at Mill Road',
    })
  })

  it('takes only the SEVERITY from a suggestion and still raises nothing', () => {
    const state = defaultPublishOptionsState(item, { severity: 'emergency' })
    expect(state.alertSeverity).toBe('emergency')
    expect(state.raiseAlert).toBe(false)
    expect(toPublishOptions(state, item, false)).toEqual({ alert: null, pairedPost: null })
  })
})

describe('toPublishOptions', () => {
  const base = defaultPublishOptionsState(item)

  it('is explicit and empty when nothing is checked', () => {
    expect(toPublishOptions(base, item, false)).toEqual({ alert: null, pairedPost: null })
  })

  it('sends a null headline when the alert headline is the content headline (the funnel uses the item\'s)', () => {
    const options = toPublishOptions({ ...base, raiseAlert: true, alertSeverity: 'emergency' }, item, false)
    expect(options?.alert).toEqual({ severity: 'emergency', headline: null, expiresScenarioTime: null })
  })

  it('sends an edited, trimmed alert headline', () => {
    const options = toPublishOptions({ ...base, raiseAlert: true, alertHeadline: '  Avoid Mill Road  ' }, item, false)
    expect(options?.alert?.headline).toBe('Avoid Mill Road')
  })

  it('treats a blank alert headline as "use the content headline"', () => {
    const options = toPublishOptions({ ...base, raiseAlert: true, alertHeadline: '   ' }, item, false)
    expect(options?.alert?.headline).toBeNull()
  })

  it('sends the paired post with its trimmed text, or null text when blank', () => {
    expect(toPublishOptions({ ...base, postFromOutlet: true, postText: ' Read more ' }, item, false)?.pairedPost)
      .toEqual({ text: 'Read more' })
    expect(toPublishOptions({ ...base, postFromOutlet: true, postText: '' }, item, false)?.pairedPost)
      .toEqual({ text: null })
  })

  it('ignores the generic block entirely for a kind that owns its delivery options', () => {
    const state = { ...base, raiseAlert: true, postFromOutlet: true }
    expect(toPublishOptions(state, item, true)).toBeNull()
  })
})

describe('optionsError', () => {
  const base = defaultPublishOptionsState(item)

  it('is null for a valid state', () => {
    expect(optionsError(base)).toBeNull()
  })

  it('refuses an alert headline over the limit only while the alert is raised', () => {
    const long = 'x'.repeat(ALERT_HEADLINE_MAX + 1)
    expect(optionsError({ ...base, alertHeadline: long })).toBeNull()
    const raised = { ...base, raiseAlert: true, alertHeadline: long }
    expect(optionsError(raised)).toMatch(/200 characters or fewer/)
  })

  it('refuses a post text over the limit only while the post is on', () => {
    const long = 'x'.repeat(POST_TEXT_MAX + 1)
    expect(optionsError({ ...base, postText: long })).toBeNull()
    const posting = { ...base, postFromOutlet: true, postText: long }
    expect(optionsError(posting)).toMatch(/280 characters or fewer/)
  })

  it('accepts exactly the limit', () => {
    expect(optionsError({ ...base, raiseAlert: true, alertHeadline: 'x'.repeat(ALERT_HEADLINE_MAX) })).toBeNull()
  })
})

describe('isAlertSeverity', () => {
  it('narrows the three severities and nothing else', () => {
    for (const ok of ['info', 'advisory', 'emergency']) expect(isAlertSeverity(ok)).toBe(true)
    for (const bad of ['', 'Emergency', 'critical', 'warning']) expect(isAlertSeverity(bad)).toBe(false)
  })
})
