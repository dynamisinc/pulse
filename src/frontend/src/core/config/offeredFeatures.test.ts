/**
 * The switch helpers' rules (#936). Deliberately does NOT assert which channels are hidden today:
 * turning a feature back on is a one-line change to `offeredFeatures.ts` with no test edits.
 */

import { describe, expect, it } from 'vitest'
import { isChannelOffered, isScheduledPublishOffered } from './offeredFeatures'
import { readSrcFile } from '@/test/readSource'

describe('offeredFeatures', () => {
  it('always offers the channels the demo runs on', () => {
    expect(isChannelOffered('social')).toBe(true)
    expect(isChannelOffered('news')).toBe(true)
  })

  it('offers an id it does not name', () => {
    expect(isChannelOffered('not-a-channel')).toBe(true)
  })

  it('answers the schedule switch with a boolean', () => {
    expect(typeof isScheduledPublishOffered()).toBe('boolean')
  })

  it('imports nothing, so any world may ask it', () => {
    const source = readSrcFile('core/config/offeredFeatures.ts')
    expect(source).not.toMatch(/^\s*import\s/m)
  })
})
