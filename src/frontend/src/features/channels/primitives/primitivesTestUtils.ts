/**
 * features/channels/primitives/primitivesTestUtils.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY helpers for the primitives' specs: a fixed scenario clock, an axe run that
 * reports serious / critical violations, and a media fixture. Never import from app code.
 */

import { resetExerciseClock, setExerciseClock } from '@/core/clock'
import type { ContentMediaDto } from '../contract'

/** Pins `scenarioNow()` to `iso` until `resetExerciseClock()`. */
export function pinScenarioClock(iso: string): void {
  const epoch = Date.parse(iso)
  setExerciseClock({ scenarioNow: () => new Date(epoch) })
}

export { resetExerciseClock }

export { seriousAxeViolations } from '@/test/axe'

export function mediaFixture(overrides: Partial<ContentMediaDto> = {}): ContentMediaDto {
  return {
    id: 'media-1',
    kind: 'image',
    role: 'hero',
    url: '/mock-media/flood-hero.jpg',
    posterUrl: null,
    contentType: 'image/jpeg',
    width: 1600,
    height: 900,
    durationSec: null,
    alt: 'Floodwater covering Main Street',
    caption: 'Main Street at noon.',
    ...overrides,
  }
}
