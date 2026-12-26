/**
 * features/evaluator/timeline.testKit.tsx
 * ---------------------------------------------------------------------------
 * Shared fixtures for the timeline tests (evaluation-timeline story 06): a story-05 row factory
 * and a page factory.
 */

import type { TimelinePage, TimelineRow } from './services/timelineService'

export function row(id: string, minute: number, overrides: Partial<TimelineRow> = {}): TimelineRow {
  return {
    id,
    kind: 'post',
    channel: 'social',
    scenarioTime: new Date(Date.UTC(2031, 2, 5, 15, minute)).toISOString(),
    wallClockTime: new Date(Date.UTC(2026, 11, 2, 20, minute)).toISOString(),
    actorName: `Actor ${id}`,
    personaHandle: null,
    origin: 'participant',
    actingHumanName: null,
    text: `Text of ${id}`,
    mediaCount: 0,
    flags: {
      takenDown: false,
      retracted: false,
      edited: false,
      revised: false,
      setup: false,
      preStart: false,
    },
    target: { type: 'post', id },
    ...overrides,
  }
}

export function page(items: TimelineRow[], nextBefore: string | null = null): TimelinePage {
  return { timeZone: 'America/New_York', items, nextBefore }
}
