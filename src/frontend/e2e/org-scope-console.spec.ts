/**
 * e2e/org-scope-console.spec.ts
 * ---------------------------------------------------------------------------
 * #967 smoke: an org-scope staff session (`orgAdmin`, `scope: 'org'`, no exercise) reaches the
 * org console in a real browser, on the mock seams. The `orgAdmin` role seam
 * (`tools/guide-screenshots/serve.mjs`) mints the org-scope mock session, and the mock
 * `/exercise-context` answers 404 for it as the server does, so this runs the real
 * `ExerciseContextProvider` org path end to end.
 *
 * Before #967 every org-scope session landed on "Session unavailable".
 */
import { test, expect } from '@playwright/test'
import { signInAs } from './kit'

test.describe('org-scope staff console (#967)', () => {
  test('lands on Exercise Management with the organization badge', async ({ page }) => {
    await signInAs(page, 'orgAdmin')
    await page.goto('/')

    await expect(page).toHaveURL(/\/staff\/exercises$/)
    await expect(page.getByRole('heading', { name: /exercise management/i })).toBeVisible()
    await expect(page.getByTestId('staff-header')).toContainText('Organization')
    // No exercise at org scope: no scenario clock, no exercise state, never the closed door.
    await expect(page.getByTestId('staff-header-scenario-clock')).toHaveCount(0)
    await expect(page.getByTestId('staff-header-state-pill')).toHaveCount(0)
    await expect(page.getByText('Session unavailable')).toHaveCount(0)
  })

  test('opens People', async ({ page }) => {
    // `/org/people` has no mock seam and the e2e harness has no backend: answer it with an empty
    // directory page, the wire shape the server sends.
    await page.route('**/api/org/people**', route => route.fulfill({
      json: { items: [], page: 1, pageSize: 25, total: 0 },
    }))
    await signInAs(page, 'orgAdmin')
    await page.goto('/staff/people')

    await expect(page.getByRole('heading', { name: /people directory/i })).toBeVisible()
    await expect(page.getByTestId('org-people-empty')).toBeVisible()
    await expect(page).toHaveURL(/\/staff\/people$/)
    await expect(page.getByText('Session unavailable')).toHaveCount(0)
  })

  test('keeps exercise-scoped pages unreachable', async ({ page }) => {
    await signInAs(page, 'orgAdmin')
    await page.goto('/staff/console')

    await expect(page.getByText(/you need the controller, evaluator or planner role/i))
      .toBeVisible()
  })
})
