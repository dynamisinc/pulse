/**
 * features/controller/content/contentErrors.ts
 * ---------------------------------------------------------------------------
 * Turns what a failed content call throws into the messages the UI shows. STAFF world, no UI.
 * The server's own messages are readable ("Changed by someone else...", "Cannot publish an item
 * that is published."), so they are shown as they are; only the cases with no message get words.
 */

import { ContentApiError } from './types'

export const GENERIC_ERROR = 'Something went wrong. Try again.'
export const RATE_LIMITED_MESSAGE = 'Too many publishes in a short time. Wait a moment, then try again.'
export const FORBIDDEN_MESSAGE = 'Your role cannot make this change.'
export const UNAUTHORIZED_MESSAGE = 'Your staff session has ended. Sign in again.'

/** The readable messages for a thrown value. Never empty. */
export function errorMessages(error: unknown): string[] {
  if (error instanceof ContentApiError) {
    if (error.kind === 'rateLimited') return [RATE_LIMITED_MESSAGE]
    if (error.kind === 'forbidden') return [FORBIDDEN_MESSAGE]
    if (error.kind === 'unauthorized') return [UNAUTHORIZED_MESSAGE]
    if (error.kind === 'held') {
      return error.messages.length > 0
        ? ['A publish gate held this item.', ...error.messages]
        : ['A publish gate held this item.']
    }
    return error.messages.length > 0 ? [...error.messages] : [GENERIC_ERROR]
  }
  return [GENERIC_ERROR]
}
