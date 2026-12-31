/**
 * The welcome card of each staff role (#964): what the role does in Pulse, and where to go next.
 * STAFF world only.
 */

import type { StaffSurfaceRole } from '@/features/app-shell'

export interface WelcomeContent {
  headline: string
  /** About two lines: what this role does in Pulse. */
  description: string
  /** Staff route ids, in the order to try them. Ones the role cannot open now are left out. */
  shortcuts: readonly string[]
}

export const WELCOME: Readonly<Record<StaffSurfaceRole, WelcomeContent>> = {
  orgAdmin: {
    headline: 'Welcome. You look after your organization’s exercises.',
    description:
      'Create an exercise here, then invite the people who will plan and run it. To work inside an exercise, you ' +
      'need a role on it.',
    shortcuts: ['org-people-directory', 'persona-library'],
  },
  planner: {
    headline: 'Welcome. You prepare the exercise.',
    description:
      'Set it up here, add the players, and write the run sheet. Readiness shows what is still missing before you ' +
      'can let players in.',
    shortcuts: ['participant-admin', 'controller-console', 'persona-library'],
  },
  controller: {
    headline: 'Welcome. You run the exercise.',
    description:
      'Before it starts, check the run sheet and find the personas you will post as. Once it is live, you fire each ' +
      'inject when the time is right. Anything you post is real: players see it.',
    shortcuts: ['participant-admin', 'channel-content'],
  },
  evaluator: {
    headline: 'Welcome. You watch how the exercise goes.',
    description:
      'The timeline shows everything as it happens. Add a note to anything you want to remember: only evaluators ' +
      'see notes. You cannot change the exercise by mistake.',
    shortcuts: ['controller-console', 'exercise-report'],
  },
}
