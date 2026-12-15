/**
 * features/weather/routes/WeatherRouteBoundary.tsx
 * ---------------------------------------------------------------------------
 * Route error boundary (as news's `NewsRouteBoundary`): a render throw in the frame or a page slot
 * shows the channel's participant-world error state with a retry, never a white screen. A change
 * of `resetKey` (the pathname) clears a caught error. World: participant. No COBRA, no MUI.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { WeatherError } from '../layout/WeatherStates'

interface WeatherRouteBoundaryProps {
  readonly resetKey: string
  readonly children: ReactNode
}

interface WeatherRouteBoundaryState {
  readonly failed: boolean
  readonly resetKey: string
}

export class WeatherRouteBoundary
  extends Component<WeatherRouteBoundaryProps, WeatherRouteBoundaryState> {
  state: WeatherRouteBoundaryState = { failed: false, resetKey: this.props.resetKey }

  static getDerivedStateFromProps(
    props: WeatherRouteBoundaryProps,
    state: WeatherRouteBoundaryState,
  ): WeatherRouteBoundaryState | null {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey }
  }

  static getDerivedStateFromError(): Partial<WeatherRouteBoundaryState> {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Development only: nothing internal is logged for a participant with devtools open.
    if (import.meta.env.DEV) console.error('Weather route failed', error, info)
  }

  render(): ReactNode {
    return this.state.failed
      ? <WeatherError onRetry={() => this.setState({ failed: false })} />
      : this.props.children
  }
}
