/** The PUT body never drops or rewrites what this form does not edit (story 16). */
import { describe, expect, it } from 'vitest'
import type { PortalConfigStaffDto, PortalLayoutKey } from '@/features/portal/contract'
import { draftFrom, toRequest } from './settingsModel'

describe('toRequest', () => {
  it('echoes layoutKey and skinOverrides from the version it is based on', () => {
    // A layout this client does not know yet (only `anchor` passes the wire guard today).
    const base: PortalConfigStaffDto = {
      portalName: null,
      cityName: null,
      tagline: null,
      logo: null,
      layoutKey: 'band' as PortalLayoutKey,
      modules: [],
      skinOverrides: { color: { accent: '#123456' } },
      resolvedName: 'Local Today',
      version: 4,
    }
    const body = toRequest(draftFrom(base), base)
    expect(body.layoutKey).toBe('band')
    expect(body.skinOverrides).toBe(base.skinOverrides)
    expect(body.version).toBe(4)
  })
})
