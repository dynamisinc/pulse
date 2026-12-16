/**
 * features/weather/staff/components/FieldProblem.tsx
 * ---------------------------------------------------------------------------
 * The inline problem line and the top-of-form summaries shared by both weather editors
 * (weather-source story 11). STAFF world. A problem is ALWAYS icon + text (never colour alone,
 * NFR-001).
 *
 *  - `ProblemText`: one field's message with the warning icon, for a `helperText`.
 *  - `ServerValidation`: the server's refusal of the last save as a flat list (the staff API has
 *    no field keys, so the messages cannot be attached to inputs; they are shown together at the
 *    top, `role="alert"`).
 *  - `ReadinessSummary`: what still stops Publish, from the client validators (the SAME rules the
 *    server applies), as a polite status so typing is never interrupted.
 */

import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleCheck, faCircleExclamation, faListCheck } from '@fortawesome/free-solid-svg-icons'
import type { Problem } from '../model/productModel'

export function ProblemText({ message }: { readonly message: string }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
      <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
      {message}
    </Box>
  )
}

export interface ServerValidationProps {
  readonly messages: readonly string[]
  readonly subject: string
  readonly testId: string
}

export function ServerValidation({ messages, subject, testId }: ServerValidationProps) {
  if (messages.length === 0) return null
  return (
    <Box
      role="alert"
      data-testid={testId}
      sx={{ border: '1px solid', borderColor: 'error.main', borderRadius: '4px', p: 1, fontSize: 13 }}
    >
      <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontWeight: 700 }}>
        <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
        {`The server did not accept this ${subject}`}
      </Box>
      <Box component="ul" sx={{ m: 0, pl: 3 }}>
        {messages.map(message => <li key={message}>{message}</li>)}
      </Box>
    </Box>
  )
}

export interface ReadinessSummaryProps {
  readonly problems: readonly Problem[]
  readonly testId: string
}

export function ReadinessSummary({ problems, testId }: ReadinessSummaryProps) {
  const ready = problems.length === 0
  const count = problems.length === 1
    ? '1 thing to fix before publishing'
    : `${problems.length} things to fix before publishing`
  return (
    <Box
      component="section"
      aria-label="Readiness to publish"
      data-testid={testId}
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1, fontSize: 13 }}
    >
      {/* Only the COUNT is live: a screen reader hears "3 things to fix", not the list. */}
      <Box
        role="status"
        data-testid={`${testId}-count`}
        sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontWeight: 700 }}
      >
        <FontAwesomeIcon icon={ready ? faCircleCheck : faListCheck} aria-hidden="true" />
        {ready ? 'Ready to publish' : count}
      </Box>
      {ready ? null : (
        <Box component="ul" data-testid={`${testId}-list`} sx={{ m: 0, pl: 3 }}>
          {problems.map(problem => <li key={`${problem.field}:${problem.message}`}>{problem.message}</li>)}
        </Box>
      )}
    </Box>
  )
}
