/**
 * features/controller/components/PersonaContextPanel.voice.test.tsx
 * ---------------------------------------------------------------------------
 * Persona templates story (#53): the PERSONA CONTEXT panel reads the persona's OWN voice notes
 * first (the staff DTO's `voiceNotes`), falls back to the seed-template lookup, and shows the
 * persona's backstory when it has one (the section is absent otherwise). Pure `resolveVoiceNotes`
 * / `resolveBackstory` are covered too.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@mui/material/styles'
import { cobraTheme } from '@/theme/cobraTheme'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { personaById, type StaffPersona } from '@/features/personas'
import { resolveBackstory, resolveVoiceNotes } from '../services/personaVoice'
import { PersonaContextPanel } from './PersonaContextPanel'

vi.mock('@/features/social/services/feedService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/social/services/feedService')>()),
  resolveFeed: vi.fn(async () => []),
}))

function seeded(): StaffPersona {
  const persona = personaById('persona-fairhavenwater')
  if (persona === undefined) throw new Error('seed missing')
  return persona
}

function renderPanel(persona: StaffPersona) {
  return render(
    <ThemeProvider theme={cobraTheme}>
      <ExerciseContextProvider>
        <PersonaContextPanel persona={persona} />
      </ExerciseContextProvider>
    </ThemeProvider>,
  )
}

describe('resolveVoiceNotes / resolveBackstory', () => {
  it('prefers the persona\'s own notes, then the template\'s, else undefined', () => {
    const base = seeded()
    expect(resolveVoiceNotes({ ...base, voiceNotes: 'Its own voice.' })).toBe('Its own voice.')
    expect(resolveVoiceNotes(base)).toContain('Measured, factual, procedural.')
    expect(resolveVoiceNotes({ ...base, voiceNotes: '   ' })).toContain('Measured, factual')
    expect(resolveVoiceNotes({ ...base, templateId: 'gone' })).toBeUndefined()
    expect(resolveVoiceNotes({ ...base, templateId: 'gone', voiceNotes: 'Own.' })).toBe('Own.')
  })

  it('reads a non-blank backstory only', () => {
    expect(resolveBackstory({ backstory: 'Born in 1970.' })).toBe('Born in 1970.')
    expect(resolveBackstory({ backstory: '  ' })).toBeUndefined()
    expect(resolveBackstory({})).toBeUndefined()
  })
})

describe('the panel', () => {
  it('shows the persona\'s OWN voice notes in preference to the template\'s', async () => {
    renderPanel({ ...seeded(), voiceNotes: 'Speaks only in haiku.' })
    expect(await screen.findByTestId('persona-context-voice-notes')).toHaveTextContent('Speaks only in haiku.')
    expect(screen.getByTestId('persona-context-voice-notes')).not.toHaveTextContent('Measured, factual')
  })

  it('falls back to the template lookup for a persona with no notes of its own', async () => {
    renderPanel(seeded())
    expect(await screen.findByTestId('persona-context-voice-notes'))
      .toHaveTextContent('Measured, factual, procedural.')
  })

  it('a staff-created persona (no template) with notes shows them; without any it says so', async () => {
    const created: StaffPersona = { ...seeded(), id: 'p-new', templateId: '' }
    const { unmount } = renderPanel({ ...created, voiceNotes: 'Dry wit.' })
    expect(await screen.findByTestId('persona-context-voice-notes')).toHaveTextContent('Dry wit.')
    unmount()
    renderPanel(created)
    expect(await screen.findByTestId('persona-context-voice-notes'))
      .toHaveTextContent('No voice notes authored')
  })

  it('shows the backstory when present, and no backstory section otherwise', async () => {
    const { unmount } = renderPanel({ ...seeded(), backstory: 'Founded after the 1952 flood.' })
    expect(await screen.findByTestId('persona-context-backstory'))
      .toHaveTextContent('Founded after the 1952 flood.')
    unmount()
    renderPanel(seeded())
    await screen.findByTestId('persona-context-voice-notes')
    expect(screen.queryByTestId('persona-context-backstory')).not.toBeInTheDocument()
  })
})
