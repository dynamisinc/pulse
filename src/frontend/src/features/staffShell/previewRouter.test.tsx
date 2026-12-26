/**
 * features/staffShell/previewRouter.test.tsx
 * ---------------------------------------------------------------------------
 * The exercise-portal story 24 routing spike, kept as the pin on the React
 * Router internals `previewRouter.tsx` uses: the preview router is mounted
 * under a REAL `createBrowserRouter` (as in `App.tsx`), and plain `Link`,
 * `useNavigate`, `useLocation`, `useParams`, nested `Routes` and plain anchors
 * work inside it while `window.location` and history never move.
 */
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  createBrowserRouter,
  Link,
  Route,
  RouterProvider,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreviewRouter } from './previewRouter'

const refused = vi.fn()

function Item() {
  const { id } = useParams()
  const navigate = useNavigate()
  return (
    <>
      <p>item {id}</p>
      <button type="button" onClick={() => { void navigate(-1) }}>back</button>
    </>
  )
}

function Home() {
  const navigate = useNavigate()
  return (
    <>
      <p>home</p>
      <Link to="/portal/item/7">link</Link>
      <Link to="/news/a">news link</Link>
      <a href="/portal/item/9">plain anchor</a>
      <a href="https://example.com/x">off site</a>
      <a href="/portal/item/3" onClick={event => event.stopPropagation()}>stopper</a>
      <button type="button" onClick={() => { void navigate('/staff/console') }}>navigate out</button>
    </>
  )
}

function Channel() {
  const { pathname } = useLocation()
  return (
    <>
      <output>{pathname}</output>
      <Routes>
        <Route path="/portal" element={<Home />} />
        <Route path="/portal/item/:id" element={<Item />} />
      </Routes>
    </>
  )
}

function mount() {
  window.history.replaceState(null, '', '/staff/portal-setup')
  const router = createBrowserRouter([
    {
      path: '/staff/*',
      element: (
        <PreviewRouter
          initialPath="/portal"
          accepts={path => path.startsWith('/portal')}
          onRefused={refused}
        >
          <Channel />
        </PreviewRouter>
      ),
    },
  ])
  return { router, ...render(<RouterProvider router={router} />) }
}

let push: ReturnType<typeof vi.spyOn>
let replace: ReturnType<typeof vi.spyOn>
let open: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  refused.mockClear()
})
afterEach(() => vi.restoreAllMocks())

/** Mounts, then watches history: nothing after mount may write to it. */
function mountAndWatch() {
  const view = mount()
  push = vi.spyOn(window.history, 'pushState')
  replace = vi.spyOn(window.history, 'replaceState')
  open = vi.spyOn(window, 'open')
  return view
}

function expectStaffPageUnmoved() {
  expect(window.location.pathname).toBe('/staff/portal-setup')
  expect(push).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
}

describe('PreviewRouter under createBrowserRouter', () => {
  it('runs Link, useParams and useNavigate in memory', async () => {
    const user = userEvent.setup()
    const { router } = mountAndWatch()
    await user.click(screen.getByText('link'))
    expect(screen.getByText('item 7')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('/portal/item/7')
    await user.click(screen.getByText('back'))
    expect(screen.getByText('home')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/staff/portal-setup')
    expectStaffPageUnmoved()
  })

  it('opens a plain anchor in memory, by click and by Enter', async () => {
    const user = userEvent.setup()
    mountAndWatch()
    screen.getByText('plain anchor').focus()
    await user.keyboard('{Enter}')
    expect(screen.getByText('item 9')).toBeInTheDocument()
    expectStaffPageUnmoved()
  })

  it.each([
    ['ctrl', { ctrlKey: true }],
    ['meta', { metaKey: true }],
    ['shift', { shiftKey: true }],
  ])('stops the browser default of a %s-click on a Link, a plain anchor and a stopper', (_, keys) => {
    for (const name of ['link', 'plain anchor', 'stopper']) {
      const view = mountAndWatch()
      // `fireEvent` returns false when the default was prevented (no new tab).
      expect(fireEvent.click(screen.getByText(name), keys)).toBe(false)
      expectStaffPageUnmoved()
      view.unmount()
      view.router.dispose()
      vi.restoreAllMocks()
    }
  })

  it('stops a middle click', () => {
    mountAndWatch()
    const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    expect(fireEvent(screen.getByText('link'), middle)).toBe(false)
    expectStaffPageUnmoved()
  })

  it('refuses other paths from a Link, navigate() and an off-site anchor', async () => {
    const user = userEvent.setup()
    mountAndWatch()
    await user.click(screen.getByText('news link'))
    expect(refused).toHaveBeenLastCalledWith('/news/a')
    await user.click(screen.getByText('navigate out'))
    expect(refused).toHaveBeenLastCalledWith('/staff/console')
    expect(fireEvent.click(screen.getByText('off site'))).toBe(false)
    expect(refused).toHaveBeenLastCalledWith(null)
    expect(screen.getByText('home')).toBeInTheDocument()
    expectStaffPageUnmoved()
  })
})
