/**
 * test/a11y/acceptedAxeFindings.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY. The axe findings a person reviewed and accepted, element by element. Shared by the
 * per-PR gate (`participantScreens.a11y.test.tsx`, through `test/axe.ts`) and the nightly browser
 * run (`e2e/accessibility.spec.ts`), so the two can never drift apart.
 *
 * No imports, on purpose: both the app and the e2e tsconfig compile this file.
 * Record: docs/compliance/ACCESSIBILITY-AUDIT.md section 4.
 */

/**
 * A finding a person reviewed and accepted. Name the rule, the elements, and where the review is
 * written down. It covers only the elements the selector matches; the rule still runs on the rest.
 */
export interface AcceptedAxeFinding {
  readonly rule: string
  readonly selector: string
  readonly reviewed: string
}

/** The post actions that show a compact count (PostActions.tsx): `data-action` and name verb. */
const COUNTED_ACTIONS = [['reply', 'Reply'], ['repost', 'Repost'], ['like', 'Like']] as const
const MAGNITUDES = ['thousand', 'million'] as const

/**
 * Label in Name (WCAG 2.5.3) on the social screens. The name holds the visible word and says the
 * count the way a screen reader should.
 */
export const SOCIAL_LABEL_IN_NAME: readonly AcceptedAxeFinding[] = [
  {
    // Shows "1.4K"; named "Like, 1.4 thousand (1,450)". Only the compact counts, 1,000 and up.
    rule: 'label-content-name-mismatch',
    selector: COUNTED_ACTIONS
      .flatMap(([action, verb]) => MAGNITUDES.map(magnitude =>
        `button[data-action="${action}"][aria-label^="${verb}, "][aria-label*=" ${magnitude} ("]`))
      .join(', '),
    reviewed: 'audit section 4: the Like, Reply and Repost counts',
  },
  {
    // Shows the badge "2" before "Notifications"; named "Notifications, 2 unread". Messages too.
    rule: 'label-content-name-mismatch',
    selector: [
      'a[href="/notifications"][aria-label^="Notifications, "][aria-label$=" unread"]',
      'a[href="/messages"][aria-label^="Messages, "][aria-label$=" unread"]',
    ].join(', '),
    reviewed: 'audit section 4: the Notifications and Messages unread badges',
  },
]
