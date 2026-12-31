import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STAFF_ROUTE_REGISTRY } from '@/features/staff/staffRouteRegistry'
import { CONTROL_HELP, HELP_GLOSSARY, PAGE_HELP, type HelpText } from './helpContent'

const GUIDE = join(process.cwd(), '../../docs/guide')
const read = (file: string) => readFileSync(join(GUIDE, file), 'utf8')

/** GitHub's own anchor for a heading: lower case, punctuation out, spaces to hyphens. */
const anchorOf = (heading: string) =>
  heading.replace(/^#+\s+/, '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

describe('staff page help', () => {
  it('has help for every staff page, and for nothing else', () => {
    const ids = STAFF_ROUTE_REGISTRY.map(entry => entry.id)
    expect(ids.filter(id => !(id in PAGE_HELP))).toEqual([])
    // These two are listed only where the feature is offered.
    const optional = ['direct-messages', 'press-approval']
    expect(Object.keys(PAGE_HELP).filter(id => !ids.includes(id) && !optional.includes(id))).toEqual([])
  })

  it('says what each role can do on the pages not every role can change', () => {
    const missing = ['channel-content', 'weather-zones', 'weather-timeline', 'press-approval'].flatMap(id =>
      (['planner', 'evaluator'] as const).filter(role => !PAGE_HELP[id]?.roleTips?.[role]).map(role => `${id}: ${role}`))
    expect(missing).toEqual([])
  })

  it('explains only terms the guide\'s glossary has', () => {
    const glossary = read('glossary.md')
    expect(Object.keys(HELP_GLOSSARY).filter(term => !glossary.includes(`\n**${term}.**`))).toEqual([])
  })

  it('links only to headings the guide has', () => {
    const broken = [...Object.values(PAGE_HELP), ...Object.values<HelpText>(CONTROL_HELP)]
      .flatMap(help => help.guide ?? [])
      .filter(reference => {
        const [file = '', anchor = ''] = reference.split('#')
        return !read(file).split('\n').filter(line => /^#+\s/.test(line)).map(anchorOf).includes(anchor)
      })
    expect(broken).toEqual([])
  })

  it('stays out of the participant world', () => {
    const importers = ['social', 'news', 'press', 'weather', 'portal', 'participant-shell', 'channels'].flatMap(
      folder => readdirSync(join(process.cwd(), 'src/features', folder), { recursive: true, encoding: 'utf8' })
        .filter(file => /\.tsx?$/.test(file))
        .map(file => join(process.cwd(), 'src/features', folder, file)),
    ).filter(file => /features\/help/.test(readFileSync(file, 'utf8')))
    expect(importers).toEqual([])
  })
})
