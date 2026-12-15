/**
 * Weather story 06: the frame's pieces. AC "Fictional identity" (logo / wordmark fallback),
 * and "Layout is mobile-first" (one column, two at 900 px, 44 px targets, reduced motion).
 * jsdom does no layout, so the CSS rules are pinned from the stylesheet text.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { SkinScope, NEUTRAL_SKIN_TOKENS, type ContentMediaDto } from '@/features/channels'
import { readSrcFile } from '@/test/readSource'
import { weatherDeskTokens } from '../skin'
import { WeatherMasthead } from './WeatherMasthead'
import { WeatherSiteLayout } from './WeatherSiteLayout'

const css = readSrcFile('features/weather/layout/layout.module.css').replace(/\/\*[\s\S]*?\*\//g, '')

const LOGO: ContentMediaDto = {
  id: 'm1', kind: 'image', role: 'hero', url: '/media/logo.png', posterUrl: null,
  contentType: 'image/png', width: 120, height: 40, durationSec: null, alt: 'logo', caption: null,
}

function renderMasthead(logo: ContentMediaDto | null, tagline: string | null = 'Forecasts and alerts.') {
  return render(
    <MemoryRouter>
      <SkinScope scopeId="t" tokens={weatherDeskTokens} skinKey="weather-desk">
        <WeatherMasthead outlet={{ name: 'The Weather Desk', tagline, logo }} />
      </SkinScope>
    </MemoryRouter>,
  )
}

describe('AC Fictional identity: masthead', () => {
  it('shows name and tagline; no logo falls back to a text wordmark', () => {
    renderMasthead(null)
    expect(screen.getByTestId('weather-wordmark')).toHaveTextContent('The Weather Desk')
    expect(screen.getByText('Forecasts and alerts.')).toBeInTheDocument()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('draws the outlet logo (alt = the name) when it has one', () => {
    renderMasthead(LOGO)
    const img = screen.getByRole('img', { name: 'The Weather Desk' })
    expect(img).toHaveAttribute('src', '/media/logo.png')
    expect(screen.queryByTestId('weather-wordmark')).toBeNull()
  })

  it('falls back to the wordmark when the logo fails to load', () => {
    renderMasthead(LOGO)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByTestId('weather-wordmark')).toHaveTextContent('The Weather Desk')
  })

  it('retries a logo whose URL was refreshed after a load failure', () => {
    const view = renderMasthead(LOGO)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    view.unmount()
    // Same component instance, new signed URL: rerender in place.
    const tree = (logo: ContentMediaDto) => (
      <MemoryRouter>
        <SkinScope scopeId="t" tokens={weatherDeskTokens} skinKey="weather-desk">
          <WeatherMasthead outlet={{ name: 'The Weather Desk', tagline: null, logo }} />
        </SkinScope>
      </MemoryRouter>
    )
    const second = render(tree(LOGO))
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    second.rerender(tree({ ...LOGO, url: '/media/logo.png?sig=2' }))
    expect(screen.getByRole('img')).toHaveAttribute('src', '/media/logo.png?sig=2')
  })

  it('omits an empty tagline and is not a heading (each page owns the h1)', () => {
    renderMasthead(null, '  ')
    expect(screen.queryByRole('heading')).toBeNull()
    expect(document.querySelector('p + p')).toBeNull()
  })

  it('takes the band from ext.weather.mastheadFill, else the accent; text on it is derived', () => {
    const { unmount } = renderMasthead(null)
    const band = screen.getByTestId('weather-masthead')
    expect(band.style.getPropertyValue('--wx-band')).toBe('#112e51')
    expect(band.style.getPropertyValue('--wx-on-band')).toBe('#ffffff')
    unmount()
    render(
      <MemoryRouter>
        <SkinScope scopeId="n" tokens={NEUTRAL_SKIN_TOKENS} skinKey="neutral">
          <WeatherMasthead outlet={{ name: 'X', tagline: null, logo: null }} />
        </SkinScope>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('weather-masthead').style.getPropertyValue('--wx-band'))
      .toBe(NEUTRAL_SKIN_TOKENS.palette.accent)
  })
})

describe('AC Layout is mobile-first', () => {
  it('renders the alerts rail first, then main, in the DOM (alerts lead at every width)', () => {
    render(<WeatherSiteLayout main={<p>main</p>} rail={<p>rail</p>} />)
    const layout = screen.getByTestId('weather-site-layout')
    expect(layout.children[0]).toHaveTextContent('rail')
    expect(layout.children[1]).toHaveTextContent('main')
  })

  it('base grid is a single shrinkable column; two columns only from 900 px', () => {
    expect(css).toMatch(/\.siteGrid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    const media = /@media\s*\(min-width:\s*900px\)\s*\{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? ''
    expect(media).toMatch(
      /\.siteGrid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*minmax\(0,\s*2fr\)/,
    )
    // DOM order == visual order: no explicit column / row placement that would reorder.
    expect(css).not.toMatch(/grid-column:|grid-row:|\border:\s*-?\d/)
  })

  it('wraps long product text instead of scrolling sideways', () => {
    expect(css).toMatch(/\.channel\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(css).toMatch(/\.railColumn,\s*\.mainColumn\s*\{[^}]*min-width:\s*0/)
  })

  it('has 44 px touch targets on coarse pointers', () => {
    const coarse = /@media\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? ''
    expect(coarse).toMatch(/min-height:\s*44px/)
    expect(coarse).toMatch(/min-width:\s*44px/)
  })

  it('respects reduced motion', () => {
    const reduced = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? ''
    expect(reduced).toMatch(/animation:\s*none/)
    expect(reduced).toMatch(/transition:\s*none/)
    expect(reduced).toMatch(/scroll-behavior:\s*auto/)
  })
})
