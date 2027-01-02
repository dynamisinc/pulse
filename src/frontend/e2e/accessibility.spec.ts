/**
 * e2e/accessibility.spec.ts
 * ---------------------------------------------------------------------------
 * The browser half of the accessibility gate (NFR-001, #680). For each key screen, on mock data:
 *
 *  - 1280x900: no serious or critical axe violation, WCAG 2.x A and AA rules, contrast included;
 *  - 320x640: the same, and no sideways scroll. 320 CSS px is what a 1280px window has at 400%
 *    zoom (WCAG 1.4.10 Reflow).
 *
 * The Vitest twin (`src/test/a11y`) runs on every PR; this runs nightly (MT-D1). Neither replaces
 * a manual test with a screen reader. Audit record: docs/compliance/ACCESSIBILITY-AUDIT.md.
 *
 * BASELINE: to accept a known issue, add it to `BASELINE` with the issue that tracks it. It is
 * empty. A stale entry fails too, so the list can only shrink.
 *
 * axe-core is injected from node_modules, so this needs no extra package.
 */
import { createRequire } from 'node:module'
import { test, expect, type Page } from '@playwright/test'
import type { AxeResults } from 'axe-core'
import { expectNoHorizontalScroll, seedChannels, signInAs, type MockRole } from './kit'
import { SOCIAL_LABEL_IN_NAME } from '../src/test/a11y/acceptedAxeFindings'

const AXE_PATH = createRequire(import.meta.url).resolve('axe-core/axe.min.js')

interface Screen {
  readonly name: string
  readonly role: MockRole
  readonly path: string
  /** Something only the loaded screen shows. */
  readonly ready: (page: Page) => Promise<void>
}

/** Waits for headings that only the LOADED screen has: loading and error states have an h1 too. */
const headings = (...names: readonly RegExp[]) => async (page: Page) => {
  for (const name of names) {
    await expect(page.getByRole('heading', { name }).first()).toBeAttached()
  }
}
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click()

/** Text each evaluator tab shows once it has drawn its content. */
const EVALUATOR_CONTENT = {
  LIVE: 'STORYLINE BOARD',
  TIMELINE: 'View in situ',
  REPLAY: 'EVALUATOR VIEW',
  METRICS: 'RESPONSE LATENCY',
} as const

const SCREENS: readonly Screen[] = [
  { name: 'sign in', role: 'participant', path: '/login', ready: headings(/^sign in to/i) },
  { name: 'device check', role: 'participant', path: '/check', ready: headings(/check this device/i) },
  { name: 'join', role: 'participant', path: '/join', ready: headings(/coastal surge/i) },
  {
    name: 'feed',
    role: 'participant',
    path: '/home',
    ready: page => expect(page.getByTestId('post-card').first()).toBeVisible(),
  },
  { name: 'explore', role: 'participant', path: '/explore', ready: headings(/^explore$/i, /what.s happening/i) },
  {
    name: 'notifications',
    role: 'participant',
    path: '/notifications',
    ready: async page => {
      await headings(/^notifications$/i)(page)
      await expect(page.getByRole('main').getByText(/@dreyes_fh/).first()).toBeVisible()
    },
  },
  { name: 'portal', role: 'participant', path: '/portal', ready: headings(/top stories/i, /emergency call wait times/i) },
  { name: 'news', role: 'participant', path: '/news', ready: headings(/newsline 7/i, /emergency call wait times/i) },
  { name: 'weather', role: 'participant', path: '/weather', ready: headings(/active alerts/i, /tornado warning/i) },
  { name: 'staff sign in', role: 'participant', path: '/staff/login', ready: headings(/^staff sign-in$/i) },
  { name: 'back from a work account', role: 'participant', path: '/staff/sso', ready: headings(/^pulse could not sign you in$/i) },
  {
    name: 'controller console',
    role: 'controller',
    path: '/staff/console',
    ready: page => expect(page.getByTestId('live-world-row').first()).toBeVisible(),
  },
  {
    name: 'persona picker',
    role: 'controller',
    path: '/staff/console',
    ready: async page => {
      await expect(page.getByTestId('live-world-row').first()).toBeVisible()
      await page.keyboard.press('Control+k')
      await expect(page.getByRole('row').first()).toBeVisible()
    },
  },
  {
    name: 'run sheet editor',
    role: 'controller',
    path: '/staff/console',
    ready: async page => {
      await expect(page.getByTestId('live-world-row').first()).toBeVisible()
      // Below the desktop width the run sheet is a tab.
      const tab = page.getByRole('tab', { name: /run sheet/i })
      if (await tab.count() > 0) await tab.click()
      await button(page, 'Add item')
      await expect(page.getByRole('heading', { name: /new scripted item/i })).toBeVisible()
    },
  },
  {
    name: 'exercise report',
    role: 'controller',
    path: '/staff/console/report',
    ready: page => expect(page.getByRole('heading', { name: /at a glance/i })).toBeVisible(),
  },
  {
    name: 'exercise management',
    role: 'controller',
    path: '/staff/exercises',
    ready: page => expect(page.getByRole('table').getByRole('row').nth(1)).toBeVisible(),
  },
  {
    name: 'restoring an archived exercise',
    role: 'orgAdmin',
    path: '/staff/exercises',
    ready: async page => {
      await page.getByRole('button', { name: /^Archive /, disabled: false }).first().click()
      await page.getByTestId('archive-exercise-confirm').click()
      await button(page, /^Restore /)
      await expect(page.getByTestId('restore-exercise-dialog')).toBeVisible()
      // Contrast is measured on the finished dialog, not half way through its fade.
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => null))))
    },
  },
  {
    name: 'participants',
    role: 'controller',
    path: '/staff/participant-admin',
    ready: page => expect(page.getByRole('table').getByRole('row').nth(1)).toBeVisible(),
  },
  { name: 'exercise settings', role: 'planner', path: '/staff/plan', ready: headings(/^identity$/i, /^time and schedule$/i) },
  ...(['LIVE', 'TIMELINE', 'REPLAY', 'METRICS'] as const).map((tab): Screen => ({
    name: `evaluator ${tab.toLowerCase()}`,
    role: 'evaluator',
    path: '/staff/evaluate',
    ready: async page => {
      await button(page, tab)
      await expect(page.getByRole('button', { name: tab, exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText(EVALUATOR_CONTENT[tab]).first()).toBeVisible()
    },
  })),
]

/** Accepted violations: `"<screen name>: <axe rule id>"` to the issue that tracks it. */
const BASELINE: Readonly<Record<string, string>> = {}

/**
 * Elements a person reviewed and accepted for one rule (audit section 4). Narrower than BASELINE:
 * the rule still runs on the rest of the screen. The per-PR gate uses the same list.
 */
const ACCEPTED_ELEMENTS = SOCIAL_LABEL_IN_NAME.map(({ rule, selector }) => ({ rule, selector }))

async function seriousViolations(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: AXE_PATH })
  const violations = await page.evaluate(async accepted => {
    const results = await (window as unknown as {
      axe: { run: (o: object) => Promise<AxeResults> }
    }).axe.run({
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      elementRef: true,
      // WCAG 2.5.3 Label in Name. On (it is in wcag21a); it was turned off here, which let a
      // toolbar button showing "H4" be named "Minor heading" (F5).
      rules: { 'label-content-name-mismatch': { enabled: true } },
    })
    return results.violations
      .filter(v => v.impact === 'serious' || v.impact === 'critical')
      .map(v => ({
        id: v.id,
        targets: v.nodes
          .filter(n => !accepted.some(a =>
            a.rule === v.id && (n.element as Element | undefined)?.matches(a.selector)))
          .map(n => n.target.join(' ')),
      }))
      .filter(v => v.targets.length > 0)
  }, ACCEPTED_ELEMENTS)
  return violations.map(v => `${v.id}: ${v.targets.slice(0, 3).join(' | ')}`)
}

for (const [label, viewport] of [
  ['1280x900', { width: 1280, height: 900 }],
  ['320x640', { width: 320, height: 640 }],
] as const) {
  test.describe(label, () => {
    test.use({ viewport })

    for (const screen of SCREENS) {
      test(`${screen.name}: axe${label.startsWith('320') ? ' and reflow' : ''}`, async ({ page }) => {
        await signInAs(page, screen.role)
        await seedChannels(page)
        await page.goto(screen.path)
        await screen.ready(page)

        const found = await seriousViolations(page)
        const accepted = Object.keys(BASELINE)
          .filter(key => key.startsWith(`${screen.name}: `))
          .map(key => key.slice(screen.name.length + 2))
        expect(found.filter(v => !accepted.some(rule => v.startsWith(`${rule}:`)))).toEqual([])
        for (const rule of accepted) {
          expect(found.some(v => v.startsWith(`${rule}:`)), `stale baseline entry: ${rule}`).toBe(true)
        }

        if (viewport.width === 320) {
          await expectNoHorizontalScroll(page)
          // The staff frame scrolls inside itself, header included, so check every scroller.
          const wide = await page.evaluate(() => [...document.querySelectorAll('body *')]
            .filter(el => el.scrollWidth > el.clientWidth + 2
              && /auto|scroll/.test(getComputedStyle(el).overflowX)
              // Only a table's own wrapper may scroll (1.4.10), not a page that has a table in it.
              && el.querySelector(':scope > table') === null && el.getAttribute('role') !== 'tablist')
            .map(el => `${el.tagName} ${el.className.toString().slice(0, 60)} ${el.scrollWidth}/${el.clientWidth}`))
          expect(wide).toEqual([])
        }
      })
    }
  })
}
