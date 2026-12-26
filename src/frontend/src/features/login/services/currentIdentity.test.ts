/** easy-login story 15: who the group-link page believes this browser already is. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAccessToken, resolveSession } from '@/core/auth'
import { resolveExerciseContext } from '@/core/exerciseContext'
import { resolvePersonas } from '@/features/personas/personaService'
import { resolveCurrentIdentity } from './currentIdentity'

vi.mock('@/core/auth', () => ({ getAccessToken: vi.fn(), resolveSession: vi.fn() }))
vi.mock('@/core/exerciseContext', () => ({ resolveExerciseContext: vi.fn() }))
vi.mock('@/features/personas/personaService', () => ({ resolvePersonas: vi.fn() }))

const SESSION = { world: 'participant', isReadOnly: false, personaId: 'p1', exerciseId: 'ex' }
const session = (changes: object) =>
  vi.mocked(resolveSession).mockResolvedValue({ ...SESSION, ...changes } as never)

beforeEach(() => {
  vi.mocked(getAccessToken).mockReturnValue('token')
  session({})
  vi.mocked(resolveExerciseContext).mockResolvedValue({ exerciseId: 'ex' } as never)
  vi.mocked(resolvePersonas).mockResolvedValue([{ id: 'p1', displayName: 'Maria Lopez' }] as never)
})

describe('resolveCurrentIdentity', () => {
  it('names a live participant of this exercise', async () => {
    expect(await resolveCurrentIdentity()).toEqual({ kind: 'participant', name: 'Maria Lopez' })
  })

  it('asks nothing when no token is stored', async () => {
    vi.mocked(getAccessToken).mockReturnValue(null)
    vi.mocked(resolveSession).mockClear()
    expect(await resolveCurrentIdentity()).toEqual({ kind: 'nobody' })
    expect(resolveSession).not.toHaveBeenCalled()
  })

  it.each([
    ['another exercise', { exerciseId: 'other' }],
    ['a view-only session', { isReadOnly: true }],
    ['no persona', { personaId: undefined }],
    ['a persona that is gone', { personaId: 'p2' }],
  ])('is nobody for %s', async (_what, changes) => {
    session(changes)
    expect(await resolveCurrentIdentity()).toEqual({ kind: 'nobody' })
  })

  it('recognises staff, and treats a failure as nobody', async () => {
    session({ world: 'staff' })
    expect(await resolveCurrentIdentity()).toEqual({ kind: 'staff' })
    vi.mocked(resolveSession).mockRejectedValue(new Error('401'))
    expect(await resolveCurrentIdentity()).toEqual({ kind: 'nobody' })
  })
})
