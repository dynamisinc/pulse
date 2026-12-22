/**
 * features/controller/identity/controllerIdentity.test.tsx
 * ---------------------------------------------------------------------------
 * Coverage for the controller-identity seam (COR-018 attribution; console-shell/01 AC
 * "Mock controller identity", now session-backed):
 *
 *  - MOCK FALLBACK (no session, or a non-staff session): the named SIMCELL-1 controller, exercise-
 *    scoped (a different exercise yields a DIFFERENT `actingHumanId`).
 *  - REAL SESSION: role label (Controller / Lead controller / Planner / Evaluator) and
 *    `actingHumanId` come from the signed-in session; "SIMCELL-1" never appears; the identity stays
 *    exercise-scoped by construction (no module state).
 *
 * `@/core/exerciseContext` is mocked at the module boundary and the session is stubbed through
 * `useOptionalSession` (the `rolePermissions.testUtils` pattern).
 */
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExerciseScope } from '@/core/exerciseContext'
import { useExerciseContext } from '@/core/exerciseContext'
import { resetStubSession, setStubSession } from '@/core/auth/rolePermissions.testUtils'
import {
  resolveMockControllerIdentity,
  staffRoleLabel,
  useControllerIdentity,
} from './controllerIdentity'

vi.mock('@/core/exerciseContext', async () => {
  const { withExerciseScope } = await import('@/core/exerciseContext/mockScope.testUtils')
  return withExerciseScope({
    useExerciseContext: vi.fn(),
  })
})

vi.mock('@/core/auth/session', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auth/session')>()),
  useOptionalSession: (await import('@/core/auth/rolePermissions.testUtils')).stubbedSession,
}))

const mockedUseExerciseContext = vi.mocked(useExerciseContext)

function scopeFor(exerciseId: string): ExerciseScope {
  return { exerciseId, exerciseName: 'Test Exercise', timeZone: 'UTC', status: 'active' }
}

beforeEach(() => {
  resetStubSession()
  mockedUseExerciseContext.mockReturnValue(scopeFor('ex-mock-0001'))
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('resolveMockControllerIdentity', () => {
  it('returns the named SIMCELL-1 operator for the mock exercise', () => {
    expect(resolveMockControllerIdentity('ex-mock-0001')).toEqual({
      actingHumanId: 'human-controller-01',
      callSign: 'SIMCELL-1',
      role: 'controller',
      roleLabel: 'Controller',
      operatorLabel: 'SIMCELL-1',
    })
  })

  it('is exercise-scoped: a different exercise yields a different actingHumanId', () => {
    const a = resolveMockControllerIdentity('ex-alpha')
    const b = resolveMockControllerIdentity('ex-bravo')
    expect(a.actingHumanId).not.toBe(b.actingHumanId)
    expect(a.role).toBe('controller')
    expect(b.role).toBe('controller')
  })

  it("carries no lead flag: the lead is the server session's (story 17)", () => {
    expect(resolveMockControllerIdentity('ex-mock-0001')).not.toHaveProperty('isLead')
  })
})

describe('staffRoleLabel', () => {
  it('uses the staff chrome wording per role and lead flag', () => {
    expect(staffRoleLabel('controller', false)).toBe('Controller')
    expect(staffRoleLabel('controller', true)).toBe('Lead controller')
    expect(staffRoleLabel('planner', false)).toBe('Planner')
    expect(staffRoleLabel('evaluator', false)).toBe('Evaluator')
    expect(staffRoleLabel('orgAdmin', false)).toBe('Org admin')
  })

  it('never calls a non-controller the lead', () => {
    expect(staffRoleLabel('planner', true)).toBe('Planner')
    expect(staffRoleLabel('evaluator', true)).toBe('Evaluator')
  })
})

describe('useControllerIdentity: mock fallback', () => {
  it('uses the mock when there is no session (local mock development)', () => {
    setStubSession({ role: undefined })
    const { result } = renderHook(() => useControllerIdentity())
    expect(result.current).toEqual({
      actingHumanId: 'human-controller-01',
      callSign: 'SIMCELL-1',
      role: 'controller',
      roleLabel: 'Controller',
      operatorLabel: 'SIMCELL-1',
    })
  })

  it('uses the mock for a non-staff (participant) session, as the dev mock session is', () => {
    setStubSession({ role: 'participant', isLead: false })
    const { result } = renderHook(() => useControllerIdentity())
    expect(result.current.callSign).toBe('SIMCELL-1')
    expect(result.current.role).toBe('controller')
  })

  it('re-scopes the mock when mounted under a different exercise', () => {
    setStubSession({ role: undefined })
    mockedUseExerciseContext.mockReturnValue(scopeFor('ex-one'))
    const first = renderHook(() => useControllerIdentity())
    const firstId = first.result.current.actingHumanId
    first.unmount()

    mockedUseExerciseContext.mockReturnValue(scopeFor('ex-two'))
    const second = renderHook(() => useControllerIdentity())
    expect(second.result.current.actingHumanId).not.toBe(firstId)
  })
})

describe('useControllerIdentity: real staff session', () => {
  it('an org-scope org admin (no exercise bound) gets its own label, id and no call sign', () => {
    setStubSession({ role: 'orgAdmin', isLead: false })
    const { result } = renderHook(() => useControllerIdentity())
    expect(result.current.callSign).toBe('')
    expect(result.current.roleLabel).toBe('Org admin')
    expect(result.current.actingHumanId).toBe('human-orgAdmin')
    expect(result.current.actingHumanId).not.toMatch(/^human-controller-/)
  })

  it.each([
    ['controller', false, 'Controller'],
    ['controller', true, 'Lead controller'],
    ['planner', false, 'Planner'],
    ['evaluator', false, 'Evaluator'],
    ['orgAdmin', false, 'Org admin'],
  ] as const)('%s (lead=%s) reads as "%s", from the session', (role, isLead, label) => {
    setStubSession({ role, isLead })
    const { result } = renderHook(() => useControllerIdentity())
    expect(result.current.role).toBe(role)
    expect(result.current.roleLabel).toBe(label)
    expect(result.current.operatorLabel).toBe(label)
    // The acting human is the session's own, never the mock's.
    expect(result.current.actingHumanId).toBe(`human-${role}`)
    expect(result.current.actingHumanId.length).toBeGreaterThan(0)
  })

  it('never shows SIMCELL-1 when a real session is present', () => {
    for (const role of ['controller', 'planner', 'evaluator', 'orgAdmin'] as const) {
      setStubSession({ role, isLead: false })
      const { result } = renderHook(() => useControllerIdentity())
      expect(JSON.stringify(result.current)).not.toMatch(/SIMCELL/)
    }
  })

  it('stays exercise-scoped: the real identity is derived per render, with no cross-exercise state', () => {
    setStubSession({ role: 'planner', isLead: false })
    mockedUseExerciseContext.mockReturnValue(scopeFor('ex-one'))
    const first = renderHook(() => useControllerIdentity())
    first.unmount()

    setStubSession({ role: undefined })
    mockedUseExerciseContext.mockReturnValue(scopeFor('ex-two'))
    const second = renderHook(() => useControllerIdentity())
    // Nothing from the planner session leaks into the next (mock) mount.
    expect(second.result.current.roleLabel).toBe('Controller')
    expect(second.result.current.actingHumanId).toBe('human-controller-ex-two')
  })
})
