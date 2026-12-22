/**
 * features/controller/pressSettings/PressApprovalPanel.tsx
 * ---------------------------------------------------------------------------
 * The press approval-gate settings (press-room story 14; PRS-021, D4-007 sign-off #1). STAFF
 * world (COBRA). The gate itself is participant paper; this only configures it.
 *
 *  - Off by default; nothing is sent until the controller changes something and saves.
 *  - `PUT` is a full replace with a `version`; a 409 shows a reload prompt and keeps the edits on
 *    screen until the controller reloads.
 *  - Turning the gate on mid-exercise (for the exercise or for one org) asks for confirmation.
 *  - Without `conductControl` the values are shown as text, with no controls.
 *  - Renders nothing while Press is switched out of the staff UI (`isChannelOffered`, #936).
 */

import { useState, type FormEvent, type ReactNode } from 'react'
import { Box, Checkbox, CircularProgress, FormControlLabel, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleCheck,
  faFloppyDisk,
  faRotate,
  faStamp,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { CobraPrimaryButton, CobraSecondaryButton, CobraTextField } from '@/theme/styledComponents'
import { isChannelOffered } from '@/core/config/offeredFeatures'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { useStaffPersonas } from '@/features/personas'
import { useCanControl } from '../access/useCanControl'
import { ContentDialog } from '../content/ContentDialog'
import { ApproverSelect, type PersonaOption } from './ApproverSelect'
import {
  approverLabel,
  effectiveText,
  isDirty,
  isMidExercise,
  toDraft,
  toWrite,
  turnsGateOn,
  validateDraft,
  withMode,
  type OrgDraft,
  type OrgMode,
  type PersonaName,
  type SettingsDraft,
} from './pressSettingsModel'
import type { PressApprovalSettings } from './pressSettingsTypes'
import { usePressSettings, useSavePressSettings } from './usePressSettings'

const MODE_LABELS: Readonly<Record<OrgMode, string>> = {
  inherit: 'Inherit the exercise default',
  own: 'Use its own approver',
  exempt: 'Exempt from approval',
}

const SELF_APPROVAL_HELP = 'Applies only when the author is the sole approver. On: they can sign '
  + 'off their own release, so the evaluation cannot show that a second person reviewed it.'

const NO_ORGS = 'No organizations to list yet. An organization appears here once it has a press '
  + 'newsroom (or already has an override). Until then, the exercise setting above applies to any '
  + 'organization that publishes.'

function Alert({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <Stack
      role="alert"
      data-testid={testId}
      direction="row"
      sx={{ gap: 1, alignItems: 'flex-start', color: 'notifications.errorText' }}
    >
      <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden />
      <Box>
        <Typography variant="body2" component="span" sx={{ fontWeight: 700 }}>Problem: </Typography>
        {children}
      </Box>
    </Stack>
  )
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, mt: 1 }}>
      {children}
    </Typography>
  )
}

function ReadOnlyValues({ settings, personaName }: {
  settings: PressApprovalSettings
  personaName: PersonaName
}) {
  const draft = toDraft(settings)
  return (
    <Stack sx={{ gap: 1 }} data-testid="press-approval-readonly">
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        View only. A controller changes these settings.
      </Typography>
      <Typography>
        Require approval before participant releases publish: {settings.enabled ? 'On' : 'Off'}
      </Typography>
      <Typography>
        Default approver: {draft.defaultApprover
          ? approverLabel(draft.defaultApprover, personaName)
          : 'Not set'}
      </Typography>
      <Typography>
        Allow author to approve own release: {settings.allowSelfApproval ? 'On' : 'Off'}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>{SELF_APPROVAL_HELP}</Typography>
      <Heading>Organizations</Heading>
      {draft.orgs.length === 0 ? <Typography variant="body2">{NO_ORGS}</Typography> : (
        <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
          {draft.orgs.map(org => (
            <li key={org.orgPersonaId} data-testid={`press-org-${org.orgPersonaId}`}>
              <strong>{org.name}</strong>: {MODE_LABELS[org.mode]}.{' '}
              {effectiveText(org, draft, personaName)}
            </li>
          ))}
        </Box>
      )}
    </Stack>
  )
}

function OrgRow({ org, draft, personas, personaName, disabled, onChange }: {
  org: OrgDraft
  draft: SettingsDraft
  personas: readonly PersonaOption[]
  personaName: PersonaName
  disabled: boolean
  onChange: (next: OrgDraft) => void
}) {
  const id = `press-org-${org.orgPersonaId}`
  return (
    <Box
      component="li"
      data-testid={id}
      sx={{ borderTop: '1px solid', borderColor: 'divider', py: 1.5 }}
    >
      <Typography sx={{ fontWeight: 700, mb: 1 }}>{org.name}</Typography>
      <Stack direction={{ xs: 'column', md: 'row' }} sx={{ gap: 1.5 }}>
        <CobraTextField
          id={`${id}-mode`}
          label={`Routing for ${org.name}`}
          select
          size="small"
          fullWidth
          disabled={disabled}
          value={org.mode}
          onChange={event => onChange(withMode(org, event.target.value as OrgMode))}
          slotProps={{ select: { native: true } }}
        >
          {(Object.keys(MODE_LABELS) as OrgMode[]).map(mode => (
            <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>
          ))}
        </CobraTextField>
        {org.mode === 'own' ? (
          <ApproverSelect
            id={`${id}-approver`}
            label={`Approver for ${org.name}`}
            value={org.approver}
            personas={personas}
            disabled={disabled}
            onChange={approver => onChange({ ...org, approver })}
          />
        ) : null}
      </Stack>
      <Typography variant="body2" data-testid={`${id}-effective`} sx={{ mt: 1 }}>
        Effective: {effectiveText(org, draft, personaName)}
      </Typography>
    </Box>
  )
}

function SettingsForm({ settings, personas, personaName }: {
  settings: PressApprovalSettings
  personas: readonly PersonaOption[]
  personaName: PersonaName
}) {
  const save = useSavePressSettings()
  const status = useOptionalExerciseContext()?.status
  const [base, setBase] = useState(settings)
  const [draft, setDraft] = useState(() => toDraft(settings))
  const [problems, setProblems] = useState<readonly string[]>([])
  const [confirming, setConfirming] = useState(false)
  const dirty = isDirty(draft, base)

  const rebase = (next: PressApprovalSettings) => {
    setBase(next)
    setDraft(toDraft(next))
    setProblems([])
  }
  // Newer server settings are adopted only while nothing is unsaved.
  if (settings !== base && settings.version > base.version && !dirty) rebase(settings)

  const change = (next: Partial<SettingsDraft>) => {
    setDraft(current => ({ ...current, ...next }))
    setProblems([])
    if (save.error?.kind !== 'conflict') save.reset()
  }

  const send = () => {
    setConfirming(false)
    save.mutate(toWrite(draft, base.version), { onSuccess: rebase })
  }

  const conflict = save.error?.kind === 'conflict' ? save.error : null

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!dirty || conflict) return
    const found = validateDraft(draft)
    setProblems(found)
    if (found.length > 0) return
    if (isMidExercise(status) && turnsGateOn(draft, base)) setConfirming(true)
    else send()
  }

  const reload = async () => {
    if (conflict?.current) {
      save.adopt(conflict.current)
      rebase(conflict.current)
      save.reset()
      return
    }
    const next = await save.reloadFromServer()
    if (next) {
      rebase(next)
      save.reset()
    }
  }

  return (
    <Stack
      component="form"
      noValidate
      onSubmit={submit}
      sx={{ gap: 1.5 }}
      data-testid="press-approval-form"
    >
      <FormControlLabel
        label="Require approval before participant releases publish"
        control={
          <Checkbox
            checked={draft.enabled}
            disabled={save.isPending}
            onChange={event => change({ enabled: event.target.checked })}
          />
        }
      />
      <Typography variant="body2" data-testid="press-approval-state">
        Require approval before participant releases publish: {draft.enabled ? 'On' : 'Off'}
        {dirty ? ' (not saved yet)' : ''}
      </Typography>

      <ApproverSelect
        id="press-default-approver"
        label="Default approver"
        value={draft.defaultApprover}
        personas={personas}
        disabled={save.isPending}
        onChange={defaultApprover => change({ defaultApprover })}
      />
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Choosing a persona means whoever plays it approves. A release already waiting stays with
        the approver it was sent to.
      </Typography>

      <Box>
        <FormControlLabel
          label="Allow author to approve own release"
          control={
            <Checkbox
              checked={draft.allowSelfApproval}
              disabled={save.isPending}
              onChange={event => change({ allowSelfApproval: event.target.checked })}
              slotProps={{ input: { 'aria-describedby': 'press-self-approval-help' } }}
            />
          }
        />
        <Typography
          id="press-self-approval-help"
          variant="body2"
          sx={{ color: 'text.secondary' }}
        >
          {SELF_APPROVAL_HELP}
        </Typography>
      </Box>

      <Heading>Organizations</Heading>
      {draft.orgs.length === 0 ? (
        <Typography variant="body2" data-testid="press-approval-no-orgs">{NO_ORGS}</Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {draft.orgs.map(org => (
            <OrgRow
              key={org.orgPersonaId}
              org={org}
              draft={draft}
              personas={personas}
              personaName={personaName}
              disabled={save.isPending}
              onChange={next => change({
                orgs: draft.orgs.map(o => (o.orgPersonaId === next.orgPersonaId ? next : o)),
              })}
            />
          ))}
        </Box>
      )}

      {problems.length > 0 ? (
        <Alert testId="press-approval-invalid">{problems.join(' ')}</Alert>
      ) : null}
      {conflict ? (
        <Box>
          <Alert testId="press-approval-conflict">
            {conflict.message} Reloading replaces your unsaved changes with the saved settings.
          </Alert>
          <CobraSecondaryButton
            type="button"
            onClick={() => void reload()}
            startIcon={<FontAwesomeIcon icon={faRotate} />}
            sx={{ mt: 1 }}
          >
            Reload settings
          </CobraSecondaryButton>
        </Box>
      ) : null}
      {save.error && !conflict ? (
        <Alert testId="press-approval-save-error">{save.error.message}</Alert>
      ) : null}
      {save.isSuccess && !dirty ? (
        <Stack role="status" direction="row" sx={{ gap: 1, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
          <Typography variant="body2">Approval settings saved.</Typography>
        </Stack>
      ) : null}

      <Box>
        <CobraPrimaryButton
          type="submit"
          disabled={!dirty || save.isPending || conflict !== null}
          startIcon={<FontAwesomeIcon icon={faFloppyDisk} />}
        >
          {save.isPending ? 'Saving…' : 'Save approval settings'}
        </CobraPrimaryButton>
      </Box>

      {confirming ? (
        <ContentDialog
          testId="press-approval-confirm"
          title="Turn on approval during the exercise?"
          icon={faStamp}
          confirmLabel="Turn on approval"
          busy={false}
          errors={[]}
          onConfirm={send}
          onCancel={() => setConfirming(false)}
        >
          <Typography variant="body2">
            New participant releases from organizations that require approval will be held until
            approved.
          </Typography>
          <Typography variant="body2">
            This also applies to releases participants have already scheduled (embargoed). One
            that is not approved will not publish at its embargo time: it goes back to the author
            as a draft, to submit for approval.
          </Typography>
          <Typography variant="body2">
            Releases already published, and releases staff schedule or publish, are not held.
          </Typography>
        </ContentDialog>
      ) : null}
    </Stack>
  )
}

function PanelBody() {
  const query = usePressSettings()
  const canControl = useCanControl()
  const { personas } = useStaffPersonas()
  const personaName: PersonaName = id => personas.find(p => p.id === id)?.displayName

  if (query.isPending) {
    return (
      <Stack role="status" direction="row" sx={{ gap: 1, alignItems: 'center' }}>
        <CircularProgress size={18} aria-hidden />
        <Typography variant="body2">Loading approval settings…</Typography>
      </Stack>
    )
  }
  if (!query.data) {
    return (
      <Box>
        <Alert testId="press-approval-load-error">{query.error?.message}</Alert>
        {query.error?.kind === 'failed' ? (
          <CobraSecondaryButton onClick={() => void query.refetch()} sx={{ mt: 1 }}>
            Try again
          </CobraSecondaryButton>
        ) : null}
      </Box>
    )
  }
  return canControl
    ? <SettingsForm settings={query.data} personas={personas} personaName={personaName} />
    : <ReadOnlyValues settings={query.data} personaName={personaName} />
}

export function PressApprovalPanel() {
  if (!isChannelOffered('press')) return null
  return (
    <Box component="section" aria-labelledby="press-approval-title">
      <Typography
        id="press-approval-title"
        variant="h6"
        component="h2"
        sx={{ fontWeight: 700, mb: 1 }}
      >
        Press release approval
      </Typography>
      <PanelBody />
    </Box>
  )
}
