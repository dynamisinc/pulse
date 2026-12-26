import { describe, expect, it } from 'vitest'
import { orderStaffPersonas, SEEDED_PERSONAS } from './personaService'
import type { StaffPersona } from './types'

const base = SEEDED_PERSONAS[0] as StaffPersona
const make = (over: Partial<StaffPersona>): StaffPersona => ({ ...base, ...over })

describe('orderStaffPersonas', () => {
  it('lists the cast A to Z, then participants\' own accounts in number order', () => {
    const player = (n: string) => make({
      id: `p${n}`, displayName: `Player ${n}`, handle: `player_${n}`, kind: 'human',
      bio: undefined, castable: false, createdByStaff: false,
    })
    const ordered = orderStaffPersonas([
      player('10'),
      player('2'),
      make({ id: 'z', displayName: 'Zed News', kind: 'org', castable: false }),
      make({ id: 'a', displayName: 'Ana', kind: 'human', castable: true, bio: undefined }),
      make({ id: 's', displayName: 'Sam', kind: 'human', castable: false, createdByStaff: true, bio: undefined }),
    ])
    expect(ordered.map(p => p.displayName)).toEqual(['Ana', 'Sam', 'Zed News', 'Player 2', 'Player 10'])
  })
})
