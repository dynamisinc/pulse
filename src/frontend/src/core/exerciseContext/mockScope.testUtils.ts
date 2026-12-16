/**
 * core/exerciseContext/mockScope.testUtils.ts
 * ---------------------------------------------------------------------------
 * For tests that replace `@/core/exerciseContext` with a `vi.mock` factory mocking
 * `useExerciseContext` (#967). Shared staff chrome reads `useResolvedScope()` and
 * `useOptionalExerciseScopeRefresh()` since the provider gained its org state; this wraps a
 * factory's module object so those two follow the test's own `useExerciseContext` /
 * `useExerciseScopeRefresh`, read at CALL time (so `vi.mocked(...).mockReturnValue` still works).
 *
 *   vi.mock('@/core/exerciseContext', async () =>
 *     (await import('@/core/exerciseContext/mockScope.testUtils'))
 *       .withExerciseScope({ useExerciseContext: vi.fn() }))
 *
 * It always reports an EXERCISE scope. Org scope is covered with the REAL provider and resolvers
 * (`features/app-shell/orgScopeConsole.test.tsx`), never by a mocked context.
 *
 * Types only: importing `@/core/exerciseContext` here would load the module being mocked.
 */
import type { ExerciseScope, ExerciseScopeRefresh, ResolvedScope } from './exerciseContext'

/** Loose on purpose: test factories return partial scopes and bare `vi.fn()` refreshes. */
interface MockedExerciseContextModule {
  readonly useExerciseContext: () => unknown
  readonly useExerciseScopeRefresh?: () => unknown
}

export function withExerciseScope<T extends MockedExerciseContextModule>(mod: T): T & {
  useResolvedScope: () => ResolvedScope
  useOptionalExerciseScopeRefresh: () => ExerciseScopeRefresh | undefined
} {
  return {
    ...mod,
    useResolvedScope: () => ({
      kind: 'exercise',
      scope: mod.useExerciseContext() as ExerciseScope,
    }),
    useOptionalExerciseScopeRefresh: () =>
      mod.useExerciseScopeRefresh?.() as ExerciseScopeRefresh | undefined,
  }
}
