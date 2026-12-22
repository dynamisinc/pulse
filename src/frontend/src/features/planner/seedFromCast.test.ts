/**
 * features/planner/seedFromCast.test.ts
 * The lifecycle gate of "Seed from cast": build and staged, plus the legacy `scheduled` (the server
 * treats it as build), are seedable; every later state gets the reason in words.
 */
import { describe, expect, it } from 'vitest'
import { seedUnavailableReason } from './seedFromCast'

describe('seedUnavailableReason', () => {
  it.each(['build', 'scheduled', 'staged', undefined])('allows %s', status => {
    expect(seedUnavailableReason(status)).toBeUndefined()
  })
  it.each(['live', 'paused', 'completed', 'archived'])('refuses %s in words', status => {
    expect(seedUnavailableReason(status)).toContain(`this exercise is ${status}`)
  })
})
