import { afterEach, describe, expect, it, vi } from 'vitest'
import { confirmParticipantSignOut, isGroupLinkGuest, markGroupLinkGuest } from './groupLinkGuest'

afterEach(() => {
  markGroupLinkGuest(false)
  vi.restoreAllMocks()
})

describe('groupLinkGuest', () => {
  it('never questions an ordinary participant', () => {
    const ask = vi.spyOn(window, 'confirm')
    expect(confirmParticipantSignOut()).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('keeps a guest signed in, and still a guest, when they change their mind', () => {
    markGroupLinkGuest(true)
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    expect(confirmParticipantSignOut()).toBe(false)
    expect(isGroupLinkGuest()).toBe(true)
  })

  it('signs a guest out, and forgets the flag, once they agree', () => {
    markGroupLinkGuest(true)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    expect(confirmParticipantSignOut()).toBe(true)
    expect(isGroupLinkGuest()).toBe(false)
  })
})
