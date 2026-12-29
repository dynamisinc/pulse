/**
 * features/controller/portalSetup/PortalSettingsForm.tsx
 * ---------------------------------------------------------------------------
 * The masthead and the modules, saved as ONE `PUT /api/portal/config` carrying the `version` the
 * draft is based on (exercise-portal story 16). STAFF world.
 *
 * The draft is pinned to the version it started from: a background re-read never moves it under a
 * user who has typed. A stale save (409) keeps everything typed and offers "Reload and reapply",
 * which lays the user's own changes over the latest version; they then press Save again.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faCircleExclamation,
  faFloppyDisk,
  faPen,
  faRotateRight,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import type { PortalConfigStaffDto } from '@/features/portal/contract'
import { useReportUnsavedInput } from '@/features/staffShell/previewUnsaved'
import { ContentButton } from '../content/ContentButton'
import { COARSE_TARGET_SX } from '../consoleTouch'
import { ImageField } from './ImageField'
import { ModuleRows } from './ModuleRows'
import { putPortalConfig } from './portalSetupService'
import {
  checkDraft,
  draftFrom,
  isDirty,
  reapply,
  resolvedName,
  toRequest,
  type SettingsDraft,
} from './settingsModel'
import { isConflict, messageOf } from './types'
import { useEnabledChannelIds, usePortalConfig } from './usePortalSetup'

interface Editing {
  readonly base: PortalConfigStaffDto
  readonly draft: SettingsDraft
  /** After reload-and-reapply: the fields someone else had also changed. */
  readonly reapplied?: readonly string[]
}

type Problem = { readonly kind: 'error' | 'conflict'; readonly message: string } | null

/** The server's whole refusal of a logo it can no longer resolve. */
const LOGO_REFUSAL = 'logoMediaId does not name an image in this exercise.'

const LOGO_UNUSABLE = 'This logo image can no longer be used. Remove or replace it, then save.'

function reappliedMessage(overlapping: readonly string[]): string {
  const also = overlapping.length === 0
    ? ''
    : ` Also changed by someone else, showing yours: ${overlapping.join(', ')}.`
  return `Loaded the latest settings and reapplied your changes.${also} Review, then save.`
}

const SECTION_HEADING = { m: 0, fontSize: 16, fontWeight: 800 } as const
const SECTION = { display: 'flex', flexDirection: 'column', gap: 1.5 } as const

export function PortalSettingsForm() {
  const { query, setConfig, reload } = usePortalConfig()
  const channels = useEnabledChannelIds()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [problem, setProblem] = useState<Problem>(null)
  const [announce, setAnnounce] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [logoError, setLogoError] = useState(false)
  const logoErrorId = useId()
  const form = useRef<HTMLFormElement>(null)
  const busy = useRef(false)
  // The version a save is based on. Set as soon as a save answers, so a press that lands before
  // the next render cannot send the old one.
  const baseRef = useRef<PortalConfigStaffDto | null>(null)
  useLayoutEffect(() => {
    baseRef.current = editing?.base ?? null
  }, [editing?.base])

  // Adopt the first read, and a newer version only while nothing has been changed.
  const data = query.data
  if (data && (editing === null
    || (data.version > editing.base.version && !isDirty(editing.draft, editing.base)))) {
    setEditing({ base: data, draft: draftFrom(data) })
  }

  // A conflict moves focus to the way out of it.
  useEffect(() => {
    if (problem?.kind === 'conflict') {
      form.current?.querySelector<HTMLElement>('[data-testid="settings-reapply"]')?.focus()
    }
  }, [problem])

  // "Preview as participant" shows saved settings; it says so while this form holds changes.
  useReportUnsavedInput(editing !== null && isDirty(editing.draft, editing.base))

  if (editing === null) {
    return query.isError ? (
      <Box role="alert" sx={{ fontSize: 14, fontWeight: 700 }}>
        The portal settings could not be loaded. {messageOf(query.error)}
        <Box sx={{ mt: 1 }}>
          <ContentButton label="Try again" icon={faRotateRight} onClick={() => void query.refetch()} />
        </Box>
      </Box>
    ) : (
      <Box sx={{ fontSize: 14 }}>Loading portal settings…</Box>
    )
  }

  const { base, draft } = editing
  const errors = checkDraft(draft)
  const dirty = isDirty(draft, base)
  const cityBlank = draft.cityName.trim() === ''
  const change = (part: Partial<SettingsDraft>): void => {
    setAnnounce('')
    setEditing(current => current
      && { base: current.base, draft: { ...current.draft, ...part } })
  }

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setEditing(current => current && { base: current.base, draft: current.draft })
    if (busy.current) {
      setAnnounce('Still saving…')
      return
    }
    if (uploading) {
      setAnnounce('Wait for the upload to finish, then save.')
      return
    }
    const firstInvalid = Object.keys(errors)[0]
    if (firstInvalid !== undefined) {
      form.current?.querySelector<HTMLInputElement>(`[name="${firstInvalid}"]`)?.focus()
      setProblem({ kind: 'error', message: 'Fix the marked fields, then save.' })
      return
    }
    if (!dirty) {
      setAnnounce('There are no changes to save.')
      return
    }
    busy.current = true
    setSaving(true)
    setProblem(null)
    setLogoError(false)
    setAnnounce('')
    const sent = draft
    const from = baseRef.current ?? base
    try {
      const saved = await putPortalConfig(toRequest(sent, from))
      baseRef.current = saved
      await setConfig(saved)
      // Anything typed while the save ran stays, laid over the saved version.
      setEditing(current => current && {
        base: saved,
        draft: reapply(current.draft, { ...from, ...asConfig(sent) }, saved).draft,
      })
      setAnnounce('Portal settings saved.')
    } catch (error) {
      const message = messageOf(error)
      if (message.includes('logoMediaId')) {
        // The stored asset no longer resolves: say so at the logo, where it can be fixed.
        setLogoError(true)
        form.current?.querySelector<HTMLElement>('[data-testid="logo-field-choose"]')?.focus()
        // Anything said besides that is still shown as a save failure.
        if (message === LOGO_REFUSAL) return
      }
      setProblem(isConflict(error)
        ? { kind: 'conflict', message: 'These settings were changed by someone else. Your edits are still here.' }
        : { kind: 'error', message })
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const reloadAndReapply = async (): Promise<void> => {
    if (busy.current) return
    busy.current = true
    try {
      const latest = await reload()
      // Over the draft as it is NOW: whatever was typed while the read ran is kept.
      setEditing(current => {
        if (!current) return current
        const next = reapply(current.draft, current.base, latest)
        return { base: latest, draft: next.draft, reapplied: next.overlapping }
      })
      setProblem(null)
      setAnnounce('')
      const active = document.activeElement
      if (active === document.body
        || active === form.current?.querySelector('[data-testid="settings-reapply"]')) {
        form.current?.querySelector<HTMLElement>('[data-testid="settings-save"]')?.focus()
      }
    } catch (error) {
      setProblem({ kind: 'conflict', message: `The latest settings could not be loaded. ${messageOf(error)}` })
    } finally {
      busy.current = false
    }
  }

  return (
    <Box
      component="form"
      ref={form}
      noValidate
      aria-label="Portal settings"
      onSubmit={(event: FormEvent) => void save(event)}
      sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}
    >
      <Box component="section" aria-labelledby="portal-masthead-heading" sx={SECTION}>
        <Box component="h2" id="portal-masthead-heading" sx={SECTION_HEADING}>Masthead</Box>
        <CobraTextField
          name="cityName"
          label="City"
          value={draft.cityName}
          onChange={event => change({ cityName: event.target.value })}
          error={errors.cityName !== undefined}
          helperText={errors.cityName
            ?? (cityBlank ? undefined : `Default name from the city: "${draft.cityName.trim()} Today"`)}
          fullWidth
        />
        {cityBlank ? (
          <Box
            data-testid="city-not-set"
            sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13, fontWeight: 700 }}
          >
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
            {`City not set: participants will see '${resolvedName(draft)}'`}
          </Box>
        ) : null}
        <CobraTextField
          name="portalName"
          label="Portal name (optional)"
          value={draft.portalName}
          onChange={event => change({ portalName: event.target.value })}
          error={errors.portalName !== undefined}
          helperText={errors.portalName ?? 'Leave blank to use the default name.'}
          fullWidth
        />
        <CobraTextField
          name="tagline"
          label="Tagline (optional)"
          value={draft.tagline}
          onChange={event => change({ tagline: event.target.value })}
          error={errors.tagline !== undefined}
          helperText={errors.tagline}
          fullWidth
        />
        <Box data-testid="masthead-preview" sx={{ fontSize: 14 }}>
          Participants will see: <strong>{resolvedName(draft)}</strong>
        </Box>
        <ImageField
          label="Logo"
          testId="logo-field"
          mediaId={draft.logoMediaId}
          url={draft.logoUrl}
          alt="Current portal logo"
          {...(logoError ? { describedBy: logoErrorId } : {})}
          onChange={(logoMediaId, logoUrl) => {
            setLogoError(false)
            change({ logoMediaId, logoUrl })
          }}
          onBusyChange={setUploading}
        />
        {logoError ? (
          <Box
            id={logoErrorId}
            role="alert"
            data-testid="logo-error"
            sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13, fontWeight: 700 }}
          >
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            {LOGO_UNUSABLE}
          </Box>
        ) : null}
      </Box>

      <Box component="section" aria-labelledby="portal-modules-heading" sx={SECTION}>
        <Box component="h2" id="portal-modules-heading" sx={SECTION_HEADING}>Modules</Box>
        <ModuleRows
          modules={draft.modules}
          channels={channels.data
            ? { state: 'ready', enabled: channels.data }
            : { state: channels.isError ? 'error' : 'pending' }}
          onChange={modules => change({ modules })}
        />
      </Box>

      {problem !== null ? (
        <Box
          role="alert"
          data-testid="settings-problem"
          sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, fontSize: 14, fontWeight: 700 }}
        >
          <FontAwesomeIcon
            icon={problem.kind === 'conflict' ? faTriangleExclamation : faCircleExclamation}
            aria-hidden="true"
          />
          {problem.message}
          {problem.kind === 'conflict' ? (
            <ContentButton
              kind="primary"
              label="Reload and reapply"
              icon={faRotateRight}
              testId="settings-reapply"
              onClick={() => void reloadAndReapply()}
            />
          ) : null}
        </Box>
      ) : null}

      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}>
        <CobraPrimaryButton
          type="submit"
          data-testid="settings-save"
          startIcon={<FontAwesomeIcon icon={faFloppyDisk} aria-hidden="true" />}
          sx={COARSE_TARGET_SX}
        >
          {saving ? 'Saving…' : 'Save portal settings'}
        </CobraPrimaryButton>
        <Box
          component="span"
          data-testid="settings-state"
          sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 12, fontWeight: 700 }}
        >
          <FontAwesomeIcon icon={dirty ? faPen : faCircleCheck} aria-hidden="true" />
          {dirty ? 'Unsaved changes' : 'No unsaved changes'}
        </Box>
        <Box role="status" data-testid="settings-announce" sx={{ fontSize: 13 }}>
          {editing.reapplied ? reappliedMessage(editing.reapplied) : announce}
        </Box>
      </Box>
    </Box>
  )
}

/** A sent draft in config shape, so typing done during a save can be told from what was sent. */
function asConfig(sent: SettingsDraft): Partial<PortalConfigStaffDto> {
  return {
    portalName: sent.portalName,
    cityName: sent.cityName,
    tagline: sent.tagline,
    logoMediaId: sent.logoMediaId,
    logo: null,
    modules: sent.modules,
  }
}
