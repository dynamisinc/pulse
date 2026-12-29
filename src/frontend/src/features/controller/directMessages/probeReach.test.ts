/**
 * The registry is in the entry chunk participants download: what it reaches in this feature must
 * stay the probe, never the DM service, the mock (statically) or the page.
 */
import { describe, expect, it } from 'vitest'
import { readSrcFile } from '@/test/readSource'

const FEATURE = 'features/controller/directMessages'

describe('the launcher probe', () => {
  it('statically reaches only the hooks, the keys and the probe request', () => {
    const seen = new Set<string>()
    const walk = (name: string) => {
      if (seen.has(name)) return
      seen.add(name)
      const file = name === 'StaffDmListingProbe' ? `${name}.tsx` : `${name}.ts`
      const imports = readSrcFile(`${FEATURE}/${file}`)
        .matchAll(/^(?:import|export)\s+(?!type\b)[^']*?from '\.\/(\w+)'/gm)
      for (const match of imports) walk(match[1] as string)
    }
    walk('StaffDmListingProbe')

    expect([...seen].sort()).toEqual(
      [
        'StaffDmListingProbe', 'dmStaffKeys', 'dmStaffProbe', 'useLatchedError',
        'useStaffDmAvailability',
      ])
  })
})
