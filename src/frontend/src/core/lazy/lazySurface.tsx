/**
 * core/lazy/lazySurface.tsx
 * ---------------------------------------------------------------------------
 * A surface whose code is loaded when it is first opened, so a participant's phone does not
 * download the staff consoles.
 *
 * World-neutral: the caller supplies the loading and failed states, because the two worlds
 * must not share a look (D0 §2).
 *
 * A failed load is caught HERE. Left alone it would reach the app-shell's fail-closed
 * boundary, which sends a signed-in user to the login page.
 */

import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type FC,
  type ReactNode,
} from 'react'
import { loadWithRecovery } from './chunkRecovery'

export interface LazySurfaceStates {
  readonly Loading: ComponentType
  readonly Failed: ComponentType<{ onRetry: () => void }>
}

export interface LazySurfaceOptions {
  /**
   * Default true. `false` never reloads the page: a failed load shows `Failed` with its retry.
   * For a surface opened over unsaved input, which a reload would lose.
   */
  readonly reloadOnFailure?: boolean
}

export interface LazySurface extends FC {
  /** Fetches the code ahead of time. Never rejects and never reloads the page. */
  preload: () => Promise<void>
}

/**
 * Moves focus to the app-shell's focus scope (`RouteFocusScope`), as opening the surface does.
 * Retrying removes the button that has focus, which would leave a keyboard user on `<body>`.
 */
function focusEnclosingScope(): void {
  document.activeElement?.closest<HTMLElement>('[data-app-shell-focus-scope]')?.focus()
}

/** Marks a failed code load, so that an error thrown by the surface itself is not caught here. */
class SurfaceLoadError extends Error {}

interface LoadBoundaryProps {
  readonly failed: ReactNode
  readonly children: ReactNode
}

class LoadBoundary extends Component<LoadBoundaryProps, { error: unknown }> {
  state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  render(): ReactNode {
    const { error } = this.state
    if (error === null) return this.props.children
    if (error instanceof SurfaceLoadError) return this.props.failed
    throw error
  }
}

export function lazySurface(
  load: () => Promise<ComponentType>,
  { Loading, Failed }: LazySurfaceStates,
  { reloadOnFailure = true }: LazySurfaceOptions = {},
): LazySurface {
  let loaded: ComponentType | null = null
  let pending: Promise<ComponentType> | null = null

  const fetchSurface = () => {
    pending ??= load().then(
      component => (loaded = component),
      (error: unknown) => {
        // Forget the failure, so that the next attempt fetches again.
        pending = null
        throw error
      },
    )
    return pending
  }

  // React.lazy suspends for a moment even when the code is already here, so a surface that has
  // been fetched is rendered directly.
  const resolveComponent = (isWanted: () => boolean): ComponentType =>
    loaded ??
    lazy(async () => {
      try {
        const mayReload = () => reloadOnFailure && isWanted()
        return { default: await loadWithRecovery(fetchSurface, mayReload) }
      } catch (error) {
        throw new SurfaceLoadError('The code for this surface did not load', { cause: error })
      }
    })

  const Attempt: FC<{ onRetry: () => void }> = ({ onRetry }) => {
    const isMounted = useRef(true)
    useEffect(() => {
      isMounted.current = true
      return () => {
        isMounted.current = false
      }
    }, [])
    const [Surface] = useState(() => resolveComponent(() => isMounted.current))
    return (
      <LoadBoundary failed={<Failed onRetry={onRetry} />}>
        <Suspense fallback={<Loading />}>
          <Surface />
        </Suspense>
      </LoadBoundary>
    )
  }

  const Lazy: LazySurface = () => {
    const [attempt, setAttempt] = useState(0)
    const retry = useCallback(() => {
      focusEnclosingScope()
      setAttempt(n => n + 1)
    }, [])
    return <Attempt key={attempt} onRetry={retry} />
  }

  Lazy.preload = async () => {
    try {
      await fetchSurface()
    } catch {
      // It is fetched again, with recovery, when the surface is opened.
    }
  }

  return Lazy
}
