/** `?focus=` lands on the field a link points at, even when it loads later (#1121). */
import { useEffect, useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFocusParam } from './useFocusParam'

function Page({ ready }: { ready: Promise<void> }) {
  useFocusParam()
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    void ready.then(() => setLoaded(true))
  }, [ready])
  return (
    <>
      <output>{useLocation().search}</output>
      <div hidden><input id="hidden-field" /></div>
      <section id="region" aria-label="Region" />
      {loaded ? <input id="field" aria-label="Field" /> : null}
    </>
  )
}

function open(search: string, ready = Promise.resolve()) {
  return render(
    <MemoryRouter initialEntries={[`/staff/plan${search}`]}><Page ready={ready} /></MemoryRouter>,
  )
}

afterEach(() => vi.useRealTimers())

describe('useFocusParam', () => {
  it('focuses a field that appears later, then drops only its own parameter', async () => {
    let load = () => {}
    open('?section=identity&focus=field', new Promise<void>(resolve => { load = resolve }))
    expect(screen.getByRole('status')).toHaveTextContent('focus=field')

    act(() => load())

    await waitFor(() => expect(screen.getByLabelText('Field')).toHaveFocus())
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^\?section=identity$/))
  })

  it('can focus a region, which is not focusable on its own', async () => {
    open('?focus=region')
    await waitFor(() => expect(screen.getByRole('region')).toHaveFocus())
  })

  it('gives up quietly on a target that is hidden or missing', () => {
    vi.useFakeTimers()
    open('?focus=hidden-field')
    expect(document.body).toHaveFocus()

    act(() => { vi.advanceTimersByTime(10_000) })

    expect(document.body).toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent('')
  })
})
