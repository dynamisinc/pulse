/**
 * features/controller/personaEdit/personaMessages.test.ts
 * Pins the mocks' refusal texts to the server's `PersonaAdminMessages`
 * (src/Pulse.WebApi/Features/Social/PersonaAdmin/PersonaProfilePatchParser.cs), byte for byte, so
 * a mock can never word a refusal differently from the real server. Change both together.
 */
import { describe, expect, it } from 'vitest'
import { PERSONA_CREATE_MESSAGES } from './personaCreateMock'
import { PERSONA_ADMIN_MESSAGES } from './personaEditMock'
import { PERSONA_LIFECYCLE_MESSAGES } from './personaLifecycleMock'
import { TEMPLATE_MESSAGES } from '@/features/personaLibrary/services/templateMock'

describe('create mock texts equal the server\'s', () => {
  it('pins every create message', () => {
    expect(PERSONA_CREATE_MESSAGES.bodyNotObject)
      .toBe('The request body must be a JSON object with displayName, handle and personaType.')
    expect(PERSONA_CREATE_MESSAGES.displayNameRequired).toBe('displayName is required.')
    expect(PERSONA_CREATE_MESSAGES.handleRequired).toBe('handle is required.')
    expect(PERSONA_CREATE_MESSAGES.handleType).toBe('handle must be a string.')
    expect(PERSONA_CREATE_MESSAGES.handleFormat).toBe(
      'handle must be 1 to 30 letters, digits or underscores (A-Z, a-z, 0-9, _), '
      + 'optionally starting with @.',
    )
    expect(PERSONA_CREATE_MESSAGES.personaTypeRequired).toBe('personaType is required.')
    expect(PERSONA_CREATE_MESSAGES.personaType).toBe(
      'personaType must be one of: agency, bad-actor, business, citizen, influencer, '
      + 'news-outlet, weather-scientific.',
    )
    expect(PERSONA_CREATE_MESSAGES.audienceBand)
      .toBe('audienceBand must be one of: nano, micro, mid, large, mega.')
    expect(PERSONA_CREATE_MESSAGES.verified).toBe('verified must be true or false.')
    expect(PERSONA_CREATE_MESSAGES.avatarNotImage)
      .toBe('avatarMediaId must name an image in this exercise, or be null to clear it.')
    expect(PERSONA_CREATE_MESSAGES.unknownField('x')).toBe(
      "Unknown field 'x'. Allowed fields: displayName, handle, personaType, audienceBand, "
      + 'verified, avatarMediaId, templateId, bio, voiceNotes, backstory.',
    )
    expect(PERSONA_CREATE_MESSAGES.handleTaken('Kestrel'))
      .toBe('@Kestrel is already used in this exercise.')
  })
})

describe('edit mock texts equal the server\'s', () => {
  it('pins the handle-related and unknown-field messages', () => {
    expect(PERSONA_ADMIN_MESSAGES.unknownField('x')).toBe(
      "Unknown field 'x'. Editable fields: displayName, bio, location, verified, "
      + 'avatarMediaId, bannerMediaId, imitatesPersonaId, handle, voiceNotes, backstory, personaType, audienceBand.',
    )
    expect(PERSONA_ADMIN_MESSAGES.handleInvalid).toBe(PERSONA_CREATE_MESSAGES.handleFormat)
    expect(PERSONA_ADMIN_MESSAGES.handleLocked)
      .toBe('This handle can no longer change: the persona has already been used.')
    expect(PERSONA_ADMIN_MESSAGES.handleTaken('A')).toBe('@A is already used in this exercise.')
    expect(PERSONA_ADMIN_MESSAGES.immutable('kind')).toBe('kind cannot be changed.')
  })
})

describe('persona templates story (#53): the contract\'s EXACT 409 texts', () => {
  it('archive refusal and library handle clash', () => {
    expect(PERSONA_LIFECYCLE_MESSAGES.participantAccount)
      .toBe('This persona is a participant\'s account and cannot be archived.')
    expect(TEMPLATE_MESSAGES.handleTaken('Kestrel'))
      .toBe('@Kestrel is already used in this organization\'s library.')
  })

  it('pins every other template / lifecycle / size text (PersonaTemplateMessages, PersonaAdminMessages)', () => {
    expect(TEMPLATE_MESSAGES.createBodyNotObject).toBe(
      'The request body must be a JSON object with displayName, handle, personaType and voiceNotes.',
    )
    expect(TEMPLATE_MESSAGES.patchBodyNotObject).toBe(PERSONA_ADMIN_MESSAGES.bodyNotObject)
    expect(TEMPLATE_MESSAGES.voiceNotesRequired)
      .toBe('voiceNotes is required and must not be blank.')
    expect(TEMPLATE_MESSAGES.unknownField('x')).toBe(
      "Unknown field 'x'. Allowed fields: displayName, handle, personaType, audienceBand, "
      + 'verified, bio, voiceNotes, backstory, avatarLibraryId, avatarOrganizationMediaId.',
    )
    expect(TEMPLATE_MESSAGES.saveNeedsVoiceNotes).toBe(
      'This persona has no voice notes yet. Add voice notes before saving it to the library.',
    )
    expect(TEMPLATE_MESSAGES.saveHandleDoesNotFit('bad handle')).toBe(
      'This persona\'s handle @bad handle doesn\'t fit the library\'s handle rule '
      + '(1 to 30 letters, digits or underscores). Create the template by hand instead.',
    )
    expect(TEMPLATE_MESSAGES.saveTypeDoesNotFit).toBe(
      'This persona\'s type can\'t be used in the library. Create the template by hand instead.',
    )
    expect(PERSONA_CREATE_MESSAGES.templateUnknown)
      .toBe('templateId must name a template in this organization\'s library, or be null.')
    expect(PERSONA_ADMIN_MESSAGES.bodyTooLarge).toBe('The request body must be at most 65536 bytes.')
  })
})
