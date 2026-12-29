/**
 * e2e/weather-a11y.phone.spec.ts
 * ---------------------------------------------------------------------------
 * The weather pages in a real browser (weather-source story 14, #765; NFR-001, #680, COR-053):
 * the site (every alert state in the mock data), product pages of each severity and a forecast
 * page, at 320, 390 and 768 px. Per page: axe (colour contrast included) reports no serious or
 * critical violation, nothing scrolls sideways, and no wall-clock date shows. Keyboard alone
 * reaches the zone selector, every alert link and a permalink.
 *
 * Complements `accessibility.spec.ts`, which already runs axe and reflow on `/weather` at 320 px
 * (and 1280), so that one combination is not repeated here. Runs nightly, not on PRs.
 *
 * The spec sets its own widths, so it runs under ONE project (phone-390), not all three.
 * The mock has `weather` disabled: the kit's `seedChannels` turns it on.
 */
import { fileURLToPath } from 'node:url'
import { test, expect, type Locator, type Page } from '@playwright/test'
import {
  boxOf, boxesOverlap, expectNoHorizontalScroll, seedChannels, signInAs,
} from './kit'

const AXE_PATH = fileURLToPath(new URL('../node_modules/axe-core/axe.min.js', import.meta.url))

const PAGES = [
  { name: 'site', path: '/weather', ready: 'weather-alerts-panel' },
  { name: 'empty zone', path: '/weather/zones/harbor-point', ready: 'weather-alerts-panel' },
  { name: 'warning', path: '/weather/weather-desk/tornado-warning-2', ready: 'weather-product-page' },
  { name: 'watch', path: '/weather/weather-desk/flood-watch-1', ready: 'weather-product-page' },
  {
    name: 'advisory',
    path: '/weather/weather-desk/dense-fog-advisory-1',
    ready: 'weather-product-page',
  },
  {
    name: 'cancelled warning',
    path: '/weather/weather-desk/flash-flood-warning-2',
    ready: 'weather-product-page',
  },
  {
    name: 'forecast',
    path: '/weather/weather-desk/forecast-north-am',
    ready: 'weather-forecast-page',
  },
] as const

/**
 * COR-053. The kit's `expectNoWallClock` needs the year, and this skin's compact dateline has
 * none, so the browser's wall clock is pinned to a sentinel far from every fixture instead and
 * the sentinel must not show in any form. The mock scenario clock mirrors the wall clock, so it
 * is pinned too; that is what is wanted, because a mock page showing ANY "now" is a leak (the
 * fixtures' datelines are fixed instants and do not move). This holds while the e2e mock clock
 * mirrors the wall clock or is anchored; a future "wall clock plus an offset" mock clock would
 * move scenario "now" with the pin, and this check would need revisiting. The year 2461 cannot
 * be read as a 24-hour time ("2041Z" could), so product text cannot collide with it.
 */
const SENTINEL = new Date('2461-07-17T16:00:00Z') // noon in the config's America/New_York
const SENTINEL_DATE =
  /(?<![A-Za-z0-9])(jul(y|\.)?\s*17|17\s*jul(y)?|0?7\/17|07-17|2461)(?![0-9])/i

async function expectNoSentinelDate(page: Page): Promise<void> {
  const text = await page.locator('body').innerText()
  expect(text.match(SENTINEL_DATE)?.[0], 'wall-clock date visible (COR-053)').toBeUndefined()
}

interface AxeResult {
  readonly violations: ReadonlyArray<{
    readonly id: string
    readonly impact?: string | null
    readonly nodes: ReadonlyArray<{ readonly target: unknown, readonly failureSummary?: string }>
  }>
}

async function seriousViolations(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: AXE_PATH })
  return page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (node: Document) => Promise<AxeResult> } }
    const results = await axe.run(document)
    return results.violations
      .filter(v => v.impact === 'serious' || v.impact === 'critical')
      .flatMap(v => v.nodes.map(n => `${v.id} ${JSON.stringify(n.target)}: ${n.failureSummary}`))
  })
}

async function open(page: Page, path: string, ready: string): Promise<void> {
  await signInAs(page, 'participant')
  await seedChannels(page)
  await page.clock.setFixedTime(SENTINEL)
  await page.goto(path)
  await expect(page.getByTestId(ready)).toBeVisible()
}

/** Presses Tab until `target` has focus. No pointer is ever used. */
async function tabTo(page: Page, target: Locator, what: string): Promise<void> {
  for (let presses = 0; presses < 80; presses += 1) {
    await page.keyboard.press('Tab')
    if (await target.evaluate(el => el === document.activeElement)) return
  }
  throw new Error(`keyboard never reached ${what}`)
}

// Playwright requires the fixtures argument to be a destructuring pattern, even when unused.
// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'phone-390', 'sets its own widths')
})

for (const width of [320, 390, 768]) {
  test.describe(`weather at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } })

    for (const { name, path, ready } of PAGES) {
      test(`${name}: axe, no sideways scroll, scenario time only`, async ({ page }) => {
        await open(page, path, ready)
        await expectNoSentinelDate(page)
        // accessibility.spec.ts owns axe and reflow for `/weather` at 320 px.
        if (path === '/weather' && width === 320) return
        await expectNoHorizontalScroll(page)
        expect(await seriousViolations(page)).toEqual([])
      })
    }

    test('the pinned wall clock is in force and its dateline forms are caught', async ({ page }) => {
      await open(page, '/weather', 'weather-alerts-panel')
      const forms = await page.evaluate(() => {
        const now = new Date()
        const short = { month: 'short', day: 'numeric' } as const
        return [
          now.toLocaleDateString('en-US', short).toUpperCase(),
          now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }),
          now.toLocaleDateString('en-GB', short),
          now.toLocaleDateString('en-US'),
          `${now.toLocaleDateString('en-US', short)} \u00b7 12:00 PM`,
        ]
      })
      for (const form of forms) expect(form).toMatch(SENTINEL_DATE)
    })

    test('text-only warning: the EXERCISE chip is clear of the headline and times', async ({ page }) => {
      await open(page, '/weather/weather-desk/tornado-warning-2', 'weather-product-page')
      const chip = await boxOf(page.getByTestId('watermark-slot').locator('span'))
      const headline = await boxOf(page.getByRole('heading', { level: 1 }))
      const mark = await boxOf(page.getByTestId('weather-product-mark'))
      expect(boxesOverlap(chip, headline)).toBe(false)
      expect(chip.y).toBeGreaterThanOrEqual(mark.y)
      expect(chip.y + chip.height).toBeLessThanOrEqual(mark.y + mark.height)
    })

    test('keyboard alone: zone selector, alerts and permalinks', async ({ page }) => {
      await open(page, '/weather', 'weather-alerts-panel')
      const links = page.getByTestId('weather-alert-link')
      const count = await links.count()
      // The severity matrix: warning, watch, advisory, pending and the ended rows.
      expect(count).toBeGreaterThanOrEqual(8)
      for (let index = 0; index < count; index += 1) {
        await tabTo(page, links.nth(index), `alert link ${index}`)
      }

      const select = page.getByTestId('weather-zone-selector').locator('select')
      await tabTo(page, select, 'the zone selector')
      await page.keyboard.type('Harbor')
      await expect(select).toHaveValue('harbor-point')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/\/weather\/zones\/harbor-point$/)
      await expect(page.getByTestId('weather-no-alerts')).toBeVisible()

      await open(page, '/weather', 'weather-alerts-panel')
      await tabTo(page, links.first(), 'the warning permalink')
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/\/weather\/weather-desk\/tornado-warning-2$/)
      await expect(page.getByTestId('weather-product-page')).toBeVisible()
    })

    test('keyboard alone: the forecast permalink leads back to the current forecast', async ({ page }) => {
      await open(page, '/weather/weather-desk/forecast-north-am', 'weather-forecast-page')
      await tabTo(page, page.getByTestId('weather-current-forecast-link'), 'Current forecast')
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/\/weather\/zones\/kestrel-county-north$/)
    })
  })
}
