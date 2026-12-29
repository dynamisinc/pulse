/**
 * features/staff/staffRouteRegistry.test.tsx
 * ---------------------------------------------------------------------------
 * The invariants the SHIPPED staff route registry must hold. These are the rules
 * a future engineer adding surface #4 will break by accident — unique paths,
 * `/staff/` prefix, no collision with the pre-auth `/staff/login` route, a
 * default surface per role, `isDefaultFor ⊆ allowedRoles` — so they are asserted
 * against the real table rather than documented and hoped for.
 *
 * `@/core/services/api` is mocked because importing the registry pulls in every
 * staff surface's module graph (services included); no network belongs in a
 * table-shape test, and a live axios sink is this repo's worker-teardown footgun.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { isValidElement } from 'react'
import {
  STAFF_ROOT_PATH,
  STAFF_SURFACE_ROLES,
  STAFF_ROUTE_GROUP_LABELS,
  STAFF_ROUTE_GROUP_ORDER,
  STAFF_LOGIN_PATH,
  resolveDefaultStaffRoute,
  staffRoutesForRole,
} from '@/features/app-shell'
import { hideChannels, resetOfferedFeatures } from '@/test/offeredFeatures'
import { STAFF_ROUTE_REGISTRY, buildStaffRouteRegistry } from './staffRouteRegistry'

vi.mock('@/core/services/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

/**
 * Entries declared only while `isChannelOffered('portal')` is true. Exact lists leave them out, so
 * switching Portal on or off (`core/config/offeredFeatures`) needs no test change. A new
 * Portal-gated entry is added here; its own suite covers it.
 */
const PORTAL_GATED_IDS: readonly string[] = ['portal-setup', 'top-stories-board']

// The tables below never depend on today's switch values (#936): Press starts hidden here, and
// its own tests offer it.
vi.mock('@/core/config/offeredFeatures', async () => {
  const stub = await import('@/test/offeredFeatures')
  // Direct messages has its own entry tests (features/controller/directMessages).
  stub.hideChannels('press', 'direct-messages')
  return stub.offeredFeaturesMock()
})

beforeEach(() => {
  resetOfferedFeatures()
  hideChannels('press', 'direct-messages')
})

describe('STAFF_ROUTE_REGISTRY — shape', () => {
  it('declares at least the three shipped staff surfaces', () => {
    expect(STAFF_ROUTE_REGISTRY.length).toBeGreaterThanOrEqual(3)
  })

  it('gives every entry a renderable element, a label and an icon', () => {
    for (const entry of STAFF_ROUTE_REGISTRY) {
      expect(isValidElement(entry.element)).toBe(true)
      expect(entry.label.length).toBeGreaterThan(0)
      // FontAwesome only (never @mui/icons-material) — an IconDefinition always
      // carries an `iconName`.
      expect(typeof entry.icon.iconName).toBe('string')
    }
  })

  it('uses unique ids and unique paths', () => {
    const ids = STAFF_ROUTE_REGISTRY.map(entry => entry.id)
    const paths = STAFF_ROUTE_REGISTRY.map(entry => entry.path)

    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(paths).size).toBe(paths.length)
  })

  it('puts every path under /staff/ and never on the pre-auth /staff/login route', () => {
    for (const entry of STAFF_ROUTE_REGISTRY) {
      expect(entry.path.startsWith(`${STAFF_ROOT_PATH}/`)).toBe(true)
      // The root router matches /staff/login first, so such an entry is dead code.
      expect(entry.path).not.toBe(STAFF_LOGIN_PATH)
    }
  })

  it('assigns every entry to a known launcher group', () => {
    for (const entry of STAFF_ROUTE_REGISTRY) {
      expect(STAFF_ROUTE_GROUP_ORDER).toContain(entry.group)
      expect(STAFF_ROUTE_GROUP_LABELS[entry.group].length).toBeGreaterThan(0)
    }
  })

  it('names only real staff roles in allowedRoles', () => {
    for (const entry of STAFF_ROUTE_REGISTRY) {
      expect(entry.allowedRoles.length).toBeGreaterThan(0)
      for (const role of entry.allowedRoles) {
        expect(STAFF_SURFACE_ROLES).toContain(role)
      }
    }
  })
})

describe('STAFF_ROUTE_REGISTRY — default surface per role', () => {
  it.each([...STAFF_SURFACE_ROLES])('gives %s exactly one declared default surface', role => {
    const defaults = STAFF_ROUTE_REGISTRY.filter(
      entry => entry.isDefaultFor?.includes(role) === true,
    )

    // Zero → that role fails closed to /login on every entry (the WR-003 bug
    // class). Two → the home page depends on registry order.
    expect(defaults).toHaveLength(1)
  })

  it.each([true, false])('holds for every role when useMockData=%s', useMock => {
    const registry = buildStaffRouteRegistry(useMock)
    for (const role of STAFF_SURFACE_ROLES) {
      expect(registry.filter(e => e.isDefaultFor?.includes(role) === true)).toHaveLength(1)
    }
  })

  it.each([...STAFF_SURFACE_ROLES])('resolves a default surface for %s', role => {
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, role)).toBeDefined()
  })

  it('never declares a default for a role the entry does not allow', () => {
    for (const entry of STAFF_ROUTE_REGISTRY) {
      for (const role of entry.isDefaultFor ?? []) {
        expect(entry.allowedRoles).toContain(role)
      }
    }
  })
})

describe('STAFF_ROUTE_REGISTRY — the shipped paths (stable deep links)', () => {
  it('maps the shipped surfaces to their agreed paths', () => {
    // Named literally: renaming a shipped path breaks every bookmark and every
    // link a controller has pasted into an exercise plan, so it should be a
    // deliberate edit here, not a silent side-effect.
    const byId = new Map(STAFF_ROUTE_REGISTRY.map(entry => [entry.id, entry.path]))

    expect(byId.get('controller-console')).toBe('/staff/console')
    expect(byId.get('evaluator-dashboard')).toBe('/staff/evaluate')
    expect(byId.get('planner-workspace')).toBe('/staff/plan')
    expect(byId.get('exercise-management')).toBe('/staff/exercises')
    expect(byId.get('participant-admin')).toBe('/staff/participant-admin')
  })
})

describe('STAFF_ROUTE_REGISTRY — the participant-admin entry (easy-login, Gate-2 W-3)', () => {
  const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'participant-admin')

  it('exists, so the roster / day-word / cards stack is reachable at all', () => {
    // The regression this pins: stories 10-12 shipped a full surface that no URL led to.
    expect(entry).toBeDefined()
    expect(entry?.path).toBe('/staff/participant-admin')
  })

  it('mirrors the server gate exactly: controller and planner, nobody else', () => {
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'planner'])
  })

  it('is nobody\'s home page, so it moves no shipped role\'s default', () => {
    expect(entry?.isDefaultFor).toBeUndefined()
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'planner')?.id).toBe('planner-workspace')
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'controller')?.id)
      .toBe('controller-console')
  })

  it('files itself under Administer, beside exercise-management, for the launcher', () => {
    expect(entry?.group).toBe('administer')
    const administer = staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'planner')
      .filter(candidate => candidate.group === 'administer')
      .map(candidate => candidate.id)
    expect(administer).toEqual(['exercise-management', 'participant-admin', 'persona-library'])
  })

  it('is invisible to the evaluator and the org admin', () => {
    for (const role of ['evaluator', 'orgAdmin'] as const) {
      expect(staffRoutesForRole(STAFF_ROUTE_REGISTRY, role).map(e => e.id))
        .not.toContain('participant-admin')
    }
  })

  it('gives the controller more than one surface, so the launcher shows', () => {
    // DF-20 (seam S-4) adds exercise-management; 'exercise-report' (demo-feedback 29) is the
    // printable report; 'channel-content' (channels-foundation 17) is content authoring;
    // 'weather-zones' (weather 13) is the weather zone admin; 'evaluator-dashboard'
    // (evaluation-timeline 06) is the read-only timeline;
    // 'weather-timeline' (weather 12) is the weather timeline.
    const ids = staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'controller').map(e => e.id)
    expect(ids.filter(id => !PORTAL_GATED_IDS.includes(id))).toEqual([
      'controller-console',
      'evaluator-dashboard',
      'exercise-management',
      'participant-admin',
      'exercise-report',
      'channel-content',
      'weather-zones',
      'weather-timeline',
      'persona-library',
    ])
  })
})

describe('STAFF_ROUTE_REGISTRY — the exercise-management entry (COR-074/075/076)', () => {
  const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'exercise-management')

  it('mirrors the SERVER gate exactly: planner, orgAdmin and controller, nobody else', () => {
    // The server's `ExerciseAdminRoles.ExerciseAdministrators` admits planner, orgAdmin
    // and (DF-20, demo-feedback story 15) controller to both `/api/org/exercises`
    // routes. Listing a role here the API 403s would show that role a surface that
    // cannot load; omitting one would hide a surface its holder is entitled to.
    // Asserted as an exact set.
    expect(entry).toBeDefined()
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'orgAdmin', 'planner'])
  })

  it('is the org-admin family home page, and does NOT displace the planner’s', () => {
    expect(entry?.isDefaultFor).toEqual(['orgAdmin'])
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'orgAdmin')?.id)
      .toBe('exercise-management')
    // The regression this pins: making the new surface the planner's default too
    // would silently move a shipped role's home page.
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'planner')?.id)
      .toBe('planner-workspace')
  })

  it('gives the planner a SECOND surface, which is what un-degrades the launcher', () => {
    // `SurfaceLauncher` degrades to the static lockup at `entries.length <= 1`.
    // Every role mapped to exactly one entry before this, so the launcher had
    // never rendered in production. The behavioural proof is in
    // `exerciseManagementLauncher.test.tsx`; this is the registry precondition.
    expect(staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'planner').length).toBeGreaterThanOrEqual(2)
  })

  it('files itself under Administer, is offered to the controller, and is invisible to the evaluator', () => {
    expect(entry?.group).toBe('administer')
    expect(staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'controller').map(e => e.id))
      .toContain('exercise-management')
    expect(staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'evaluator').map(e => e.id))
      .not.toContain('exercise-management')
    // The controller's home page does not move.
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'controller')?.id)
      .toBe('controller-console')
  })
})

describe('STAFF_ROUTE_REGISTRY — the controller-console entry (demo-feedback seam S-3, DF-14)', () => {
  const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'controller-console')

  it('admits the evaluator read-only and the planner (story 17), but stays the controller’s home page only', () => {
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'evaluator', 'planner'])
    expect(entry?.isDefaultFor).toEqual(['controller', 'evaluator'])
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'evaluator')?.id)
      .toBe('controller-console')
  })

  it.each([true, false])('lands the evaluator on the console when useMockData=%s', useMock => {
    const registry = buildStaffRouteRegistry(useMock)
    expect(resolveDefaultStaffRoute(registry, 'evaluator')?.path).toBe('/staff/console')
    expect(resolveDefaultStaffRoute(registry, 'controller')?.path).toBe('/staff/console')
    expect(resolveDefaultStaffRoute(registry, 'planner')?.path).toBe('/staff/plan')
    expect(resolveDefaultStaffRoute(registry, 'orgAdmin')?.path).toBe('/staff/exercises')
  })

  it('offers the evaluator dashboard in every build, to evaluators and controllers only', () => {
    const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'evaluator-dashboard')
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'evaluator'])
    expect(entry?.isDefaultFor).toBeUndefined()
    for (const useMock of [true, false]) {
      const registry = buildStaffRouteRegistry(useMock)
      for (const role of ['controller', 'evaluator'] as const) {
        expect(staffRoutesForRole(registry, role).map(e => e.id)).toContain('evaluator-dashboard')
      }
      for (const role of ['planner', 'orgAdmin'] as const) {
        expect(staffRoutesForRole(registry, role).map(e => e.id))
          .not.toContain('evaluator-dashboard')
      }
    }
    const allowed = (entry?.allowedRoles ?? []) as readonly string[]
    for (const role of ['participant', 'pio', 'readonly']) expect(allowed).not.toContain(role)
  })

  it('lists the same evaluator surfaces in both builds', () => {
    const ids = (useMock: boolean) =>
      staffRoutesForRole(buildStaffRouteRegistry(useMock), 'evaluator').map(e => e.id)
    expect(ids(true)).toEqual([
      'controller-console',
      'evaluator-dashboard',
      'exercise-report',
      'channel-content',
      'weather-zones',
      'weather-timeline',
      'persona-library',
    ])
    expect(ids(false)).toEqual(ids(true))
  })
})

describe('STAFF_ROUTE_REGISTRY — a planner may enter /staff/console (story 17, Tom-approved)', () => {
  const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'controller-console')

  it('lists the console in the planner’s launcher, but the planner’s home stays the settings page', () => {
    expect(staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'planner').map(e => e.id))
      .toContain('controller-console')
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'planner')?.id).toBe('planner-workspace')
  })

  it('never admits a participant-world role (participant, pio, readonly)', () => {
    const allowed = (entry?.allowedRoles ?? []) as readonly string[]
    for (const role of ['participant', 'pio', 'readonly']) expect(allowed).not.toContain(role)
  })
})

describe('STAFF_ROUTE_REGISTRY — the channel-content entry (channels-foundation 17)', () => {
  const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'channel-content')

  it('exists at /staff/content under Conduct, in both builds', () => {
    expect(entry?.path).toBe('/staff/content')
    expect(entry?.label).toBe('Channel content')
    expect(entry?.group).toBe('conduct')
    for (const useMock of [true, false]) {
      expect(buildStaffRouteRegistry(useMock).some(e => e.id === 'channel-content')).toBe(true)
    }
  })

  it('mirrors the server READ gate: controller, evaluator and planner, nobody else', () => {
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'evaluator', 'planner'])
  })

  it('is invisible to the org admin, who is not assigned to an exercise', () => {
    expect(staffRoutesForRole(STAFF_ROUTE_REGISTRY, 'orgAdmin').map(e => e.id))
      .not.toContain('channel-content')
  })

  it('is nobody\'s home page, so it moves no role\'s default', () => {
    expect(entry?.isDefaultFor).toBeUndefined()
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'controller')?.id).toBe('controller-console')
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'evaluator')?.id).toBe('controller-console')
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'planner')?.id).toBe('planner-workspace')
    expect(resolveDefaultStaffRoute(STAFF_ROUTE_REGISTRY, 'orgAdmin')?.id).toBe('exercise-management')
  })
})

describe('STAFF_ROUTE_REGISTRY — the press-approval entry (press-room 14)', () => {
  const find = () => buildStaffRouteRegistry(false).find(entry => entry.id === 'press-approval')

  it('is left out while Press is switched out of the staff UI', () => {
    expect(find()).toBeUndefined()
  })

  it('is listed while Press is offered, under Conduct, and is nobody\'s home page', () => {
    resetOfferedFeatures()
    const entry = find()
    expect(entry?.path).toBe('/staff/press-approval')
    expect(entry?.group).toBe('conduct')
    expect(entry?.isDefaultFor).toBeUndefined()
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'evaluator', 'planner'])
  })
})

describe('STAFF_ROUTE_REGISTRY: the weather surfaces (weather 12 and 13)', () => {
  const ids = () => buildStaffRouteRegistry(false).map(entry => entry.id)

  it('declares the timeline under Conduct for any assigned staff role, nobody\'s home page', () => {
    const entry = STAFF_ROUTE_REGISTRY.find(candidate => candidate.id === 'weather-timeline')
    expect(entry?.path).toBe('/staff/weather-timeline')
    expect(entry?.label).toBe('Weather timeline')
    expect(entry?.group).toBe('conduct')
    expect(entry?.isDefaultFor).toBeUndefined()
    expect([...(entry?.allowedRoles ?? [])].sort()).toEqual(['controller', 'evaluator', 'planner'])
  })

  it('leaves both weather pages out while the weather channel is not offered', () => {
    expect(ids()).toEqual(expect.arrayContaining(['weather-zones', 'weather-timeline']))
    hideChannels('weather')
    expect(ids()).not.toContain('weather-zones')
    expect(ids()).not.toContain('weather-timeline')
  })
})
