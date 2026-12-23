/**
 * features/controller/pressSettings/PressApprovalPanel.tsx
 * ---------------------------------------------------------------------------
 * The press approval-gate settings (press-room story 14; PRS-021, D4-007 sign-off #1). STAFF
 * world (COBRA). The gate itself is participant paper; this only configures it.
 *
 *  - Off by default; nothing is sent until the controller changes something and saves.
 *  - `PUT` is a full replace with a `version`; a 409 shows a reload prompt and keeps the edits on
 *    screen until the controller reloads.
 *  - Starting OR stopping to require approval mid-exercise (for the exercise or one org) asks for
 *    confirmation and says which releases in flight are affected.
 *  - Without `conductControl` the values are shown as text, with no controls.
 *  - Renders nothing while Press is switched out of the staff UI (`isChannelOffered`, #936).
 */

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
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
import { useStaffPersonas } from '@/features/personas'
import { useCanControl } from '../access/useCanControl'
import { ContentDialog } from '../content/ContentDialog'
import { ApproverSelect, type PersonaOption } from './ApproverSelect'
import {
  DEFAULT_APPROVER_FIELD,
  approverLabel,
  effectiveText,
  gateChange,
  orgApproverField,
  releases,
  isDirty,
  isMidExercise,
  mergeOrgs,
  toDraft,
  toWrite,
  validateDraft,
  withMode,
  type DraftProblem,
  type GateChange,
  type OrgDraft,
  type OrgImpact,
  type OrgMode,
  type PersonaName,
  type SettingsDraft,
} from './pressSettingsModel'
import type { PressApprovalSettings } from './pressSettingsTypes'
import { useFreshExerciseState } from './useFreshExerciseState'
import { usePressSettings, useSavePressSettings } from './usePressSettings'

type PersonaState = 'loading' | 'failed' | 'ready'

const PERSONA_PENDING = { loading: '(name loading)', failed: '(name unavailable)' } as const

/** How long the confirm waits for fresh counts before opening with the ones already held. */
const COUNTS_WAIT_MS = 8_000

const MODE_LABELS: Readonly<Record<OrgMode, string>> = {
  inherit: 'Inherit the exercise default',
  own: 'Use its own approver',
  exempt: 'Exempt from approval',
  always: 'Always requires approval (set through the API)',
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

const NEEDS_DEFAULT = 'Turning approval on needs a default approver, so every release that waits '
  + 'has someone who can approve it.'

/** What is in flight for one org, or null when nothing is. */
function countsText(settings: PressApprovalSettings, orgPersonaId: string): string | null {
  const org = settings.orgs.find(entry => entry.orgPersonaId === orgPersonaId)
  const parts: string[] = []
  if (org?.pendingCount) parts.push(releases(org.pendingCount, 'waiting'))
  if (org?.scheduledCount) parts.push(`${releases(org.scheduledCount, 'scheduled')}, not approved`)
  return parts.length > 0 ? `Now: ${parts.join('; ')}.` : null
}

/** Why the persona choices are missing, when they are. */
function PersonaNotice({ state }: { state: PersonaState }) {
  return (
    <Typography
      variant="body2"
      role="status"
      data-testid="press-approval-persona-notice"
      sx={{ color: state === 'failed' ? 'notifications.errorText' : 'text.secondary' }}
    >
      {state === 'loading' ? 'Loading personas. Only roles are listed until they arrive.' : null}
      {state === 'failed' ? (
        <>
          <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden /> Problem: the persona list
          could not be loaded, so only roles can be chosen. Reload the page to choose a persona.
        </>
      ) : null}
    </Typography>
  )
}

function ImpactList({ items, kind }: {
  items: readonly OrgImpact[]
  kind: 'waiting' | 'scheduled'
}) {
  return (
    <Box component="ul" sx={{ m: 0, pl: 2.5, fontSize: 14 }}>
      {items.map(item => (
        <li key={item.name}>{item.name}: {releases(item.count, kind)}</li>
      ))}
    </Box>
  )
}

function ConfirmDialog({ change, busy, onConfirm, onCancel }: {
  change: GateChange
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const { tightens, loosens, held, closed, freed } = change
  const title = tightens && loosens
    ? 'Change approval during the exercise?'
    : tightens
      ? 'Turn on approval during the exercise?'
      : 'Stop requiring approval during the exercise?'
  const label = tightens && loosens
    ? 'Save changes'
    : tightens ? 'Turn on approval' : 'Stop requiring approval'
  return (
    <ContentDialog
      testId="press-approval-confirm"
      title={title}
      icon={faStamp}
      confirmLabel={label}
      busy={busy}
      errors={[]}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {tightens ? (
        <>
          <Typography variant="body2">
            New participant releases from organizations that require approval will be held until
            approved.
          </Typography>
          <Typography variant="body2">
            This also applies to releases participants have already scheduled (embargoed). One
            that is not approved will not publish at its embargo time: it goes back to the author
            as a draft, to submit for approval.
          </Typography>
          {held.length > 0 ? <ImpactList items={held} kind="scheduled" /> : null}
          <Typography variant="body2">
            Releases already published, and releases staff schedule or publish, are not held.
          </Typography>
        </>
      ) : null}
      {loosens ? (
        <>
          <Typography variant="body2">
            Open approval requests from organizations that no longer require approval will be
            closed. Those releases become drafts their authors can publish without approval.
          </Typography>
          {closed.length > 0 ? <ImpactList items={closed} kind="waiting" /> : (
            <Typography variant="body2">None were waiting when this page last checked.</Typography>
          )}
          {freed.length > 0 ? (
            <>
              <Typography variant="body2">
                These scheduled releases will now publish at their time without approval.
              </Typography>
              <ImpactList items={freed} kind="scheduled" />
            </>
          ) : null}
        </>
      ) : null}
    </ContentDialog>
  )
}

function ReadOnlyValues({ settings, personaName, personaState }: {
  settings: PressApprovalSettings
  personaName: PersonaName
  personaState: PersonaState
}) {
  const draft = toDraft(settings)
  return (
    <Stack sx={{ gap: 1 }} data-testid="press-approval-readonly">
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        View only. A controller changes these settings.
      </Typography>
      {personaState === 'ready' ? null : <PersonaNotice state={personaState} />}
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
              {effectiveText(org, draft, personaName)}{' '}
              {countsText(settings, org.orgPersonaId)}
            </li>
          ))}
        </Box>
      )}
    </Stack>
  )
}

function OrgRow({
  org, draft, personas, personaName, missingLabel, offerAlways, counts, errorId, disabled, onChange,
}: {
  org: OrgDraft
  draft: SettingsDraft
  personas: readonly PersonaOption[]
  personaName: PersonaName
  missingLabel: string | undefined
  offerAlways: boolean
  counts: string | null
  errorId: string | undefined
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
          {(Object.keys(MODE_LABELS) as OrgMode[])
            .filter(mode => mode !== 'always' || offerAlways)
            .map(mode => (
              <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>
            ))}
        </CobraTextField>
        {org.mode === 'own' ? (
          <ApproverSelect
            id={orgApproverField(org.orgPersonaId)}
            errorId={errorId}
            missingLabel={missingLabel}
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
      {counts ? (
        <Typography variant="body2" data-testid={`${id}-counts`} sx={{ color: 'text.secondary' }}>
          {counts}
        </Typography>
      ) : null}
    </Box>
  )
}

/** Orgs with a stored "always requires approval", which only the API can create. */
const alwaysIds = (settings: PressApprovalSettings) =>
  settings.orgs.filter(org => org.required === true).map(org => org.orgPersonaId)

function SettingsForm({ settings, personas, personaName, personaState }: {
  settings: PressApprovalSettings
  personas: readonly PersonaOption[]
  personaName: PersonaName
  personaState: PersonaState
}) {
  const save = useSavePressSettings()
  const freshState = useFreshExerciseState()
  const [base, setBase] = useState(settings)
  /** The server answer the form last took in (`base` may also hold retained orgs). */
  const [synced, setSynced] = useState(settings)
  const [draft, setDraft] = useState(() => toDraft(settings))
  const [problems, setProblems] = useState<readonly DraftProblem[]>([])
  const [confirming, setConfirming] = useState(false)
  const [reloadError, setReloadError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  // Remembered for the life of the form, so the choice can be restored after changing it.
  const [hadAlways, setHadAlways] = useState<readonly string[]>(() => alwaysIds(settings))
  const dirty = isDirty(draft, base)
  const busy = save.isPending || checking
  const statusRef = useRef<HTMLDivElement>(null)
  const gateRef = useRef<HTMLInputElement>(null)
  /** Where focus goes once the control that had it is disabled or gone. */
  const focusNext = useRef<'status' | 'gate' | null>(null)
  const missingLabel = personaState === 'ready'
    ? undefined
    : `Saved persona ${PERSONA_PENDING[personaState]}`

  const rebase = (next: PressApprovalSettings) => {
    setSynced(next)
    setBase(next)
    setDraft(toDraft(next))
    setProblems([])
    setReloadError(null)
  }
  const newAlways = alwaysIds(settings).filter(id => !hadAlways.includes(id))
  if (newAlways.length > 0) setHadAlways([...hadAlways, ...newAlways])
  // Newer server settings are adopted only while nothing is unsaved. At the SAME version the
  // stored choices cannot differ, but the org list and counts can: take them, keeping edits.
  if (settings !== synced && settings.version > base.version && !dirty) {
    rebase(settings)
  } else if (settings !== synced && settings.version === base.version) {
    const merged = mergeOrgs(draft, base, settings)
    setSynced(settings)
    setBase(merged.base)
    setDraft(merged.draft)
  }

  const change = (next: Partial<SettingsDraft>) => {
    setDraft(current => ({ ...current, ...next }))
    setProblems([])
    if (save.error?.kind !== 'conflict') save.reset()
  }

  // One PUT at a time. A ref, because `isPending` reaches the render a tick late, so a second
  // click would get through `busy`. The confirm stays open until the save settles.
  const sending = useRef(false)
  const send = (latest?: PressApprovalSettings) => {
    if (sending.current) return
    sending.current = true
    // A read that has not reached a render yet still counts.
    const toSend = latest && latest.version === base.version
      ? mergeOrgs(draft, base, latest).draft
      : draft
    save.mutate(toWrite(toSend, base.version), {
      onSuccess: next => {
        rebase(next)
        focusNext.current = 'status'
      },
      onSettled: () => {
        sending.current = false
        setConfirming(false)
      },
    })
  }

  const conflict = save.error?.kind === 'conflict' ? save.error : null

  const pending = gateChange(draft, base, settings)
  const errorIdFor = (field: string) =>
    problems.some(problem => problem.field === field) ? `${field}-error` : undefined

  const saved = save.isSuccess && !dirty
  useEffect(() => {
    if (confirming) return
    if (focusNext.current === 'status' && saved) statusRef.current?.focus()
    else if (focusNext.current === 'gate' && !conflict) gateRef.current?.focus()
    else return
    focusNext.current = null
  })

  // `send` as of the latest render, for the call made after an await.
  const sendRef = useRef(send)
  useLayoutEffect(() => {
    sendRef.current = send
  })

  // The status and the counts are read NOW: both can have changed since the page loaded.
  const checkingRef = useRef(false)
  const confirmIfMidExercise = async () => {
    if (checkingRef.current) return
    checkingRef.current = true
    setChecking(true)
    let timer: number | undefined
    // If the counts cannot be re-read in time, the last read's counts stand.
    const counts = Promise.race([
      save.reloadFromServer().catch(() => undefined),
      new Promise<undefined>(resolve => {
        timer = window.setTimeout(() => resolve(undefined), COUNTS_WAIT_MS)
      }),
    ])
    const [state, latest] = await Promise.all([freshState(), counts])
    window.clearTimeout(timer)
    checkingRef.current = false
    setChecking(false)
    if (isMidExercise(state)) setConfirming(true)
    else sendRef.current(latest)
  }

  const submit = (event: FormEvent) => {
    // React bubbles the confirm dialog's submit up through its portal: only this form's counts.
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    if (!dirty || conflict || busy) return
    const found = validateDraft(draft)
    setProblems(found)
    if (found.length > 0) return
    if (pending.tightens || pending.loosens) void confirmIfMidExercise()
    else send()
  }

  const reload = async () => {
    if (conflict?.current) {
      save.adopt(conflict.current)
      rebase(conflict.current)
      save.reset()
      focusNext.current = 'gate'
      return
    }
    setReloadError(null)
    try {
      rebase(await save.reloadFromServer())
      save.reset()
      focusNext.current = 'gate'
    } catch (error) {
      setReloadError(error instanceof Error ? error.message : 'The settings could not be read.')
    }
  }

  return (
    <Stack
      component="form"
      noValidate
      onSubmit={submit}
      sx={{ gap: 1.5 }}
      aria-busy={checking}
      data-testid="press-approval-form"
    >
      <FormControlLabel
        label="Require approval before participant releases publish"
        control={
          <Checkbox
            slotProps={{ input: { ref: gateRef } }}
            checked={draft.enabled}
            disabled={busy}
            onChange={event => change({ enabled: event.target.checked })}
          />
        }
      />
      <Typography variant="body2" data-testid="press-approval-state">
        Require approval before participant releases publish: {draft.enabled ? 'On' : 'Off'}
        {dirty ? ' (not saved yet)' : ''}
      </Typography>

      <ApproverSelect
        id={DEFAULT_APPROVER_FIELD}
        label="Default approver"
        errorId={errorIdFor(DEFAULT_APPROVER_FIELD)}
        value={draft.defaultApprover}
        personas={personas}
        missingLabel={missingLabel}
        disabled={busy}
        onChange={defaultApprover => change({ defaultApprover })}
      />
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {NEEDS_DEFAULT} Choosing a persona means whoever plays it approves. A release already
        waiting stays with the approver it was sent to.
      </Typography>
      {personaState === 'ready' ? null : <PersonaNotice state={personaState} />}

      <Box>
        <FormControlLabel
          label="Allow author to approve own release"
          control={
            <Checkbox
              checked={draft.allowSelfApproval}
              disabled={busy}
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
              missingLabel={missingLabel}
              offerAlways={hadAlways.includes(org.orgPersonaId)}
              counts={countsText(settings, org.orgPersonaId)}
              errorId={errorIdFor(orgApproverField(org.orgPersonaId))}
              disabled={busy}
              onChange={next => change({
                orgs: draft.orgs.map(o => (o.orgPersonaId === next.orgPersonaId ? next : o)),
              })}
            />
          ))}
        </Box>
      )}

      {problems.length > 0 ? (
        <Alert testId="press-approval-invalid">
          {problems.map(problem => (
            <Typography
              key={problem.field}
              id={`${problem.field}-error`}
              variant="body2"
              component="span"
              sx={{ display: 'block' }}
            >
              {problem.message}
            </Typography>
          ))}
        </Alert>
      ) : null}
      {conflict ? (
        <Box>
          <Alert testId="press-approval-conflict">
            {conflict.message} Reloading replaces your unsaved changes with the saved settings.
          </Alert>
          {reloadError ? (
            <Alert testId="press-approval-reload-error">
              The settings could not be reloaded. {reloadError}
            </Alert>
          ) : null}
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
      {/* Always mounted, so a screen reader hears the text arrive. */}
      <Box role="status" tabIndex={-1} ref={statusRef} data-testid="press-approval-status">
        {saved ? (
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
            <FontAwesomeIcon icon={faCircleCheck} aria-hidden />
            <Typography variant="body2">Approval settings saved.</Typography>
          </Stack>
        ) : null}
      </Box>

      <Box>
        <CobraPrimaryButton
          type="submit"
          disabled={!dirty || busy || conflict !== null}
          startIcon={<FontAwesomeIcon icon={faFloppyDisk} />}
        >
          {checking ? 'Checking…' : save.isPending ? 'Saving…' : 'Save approval settings'}
        </CobraPrimaryButton>
      </Box>

      {confirming ? (
        <ConfirmDialog
          change={pending}
          busy={save.isPending}
          onConfirm={() => send()}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </Stack>
  )
}

function PanelBody() {
  const query = usePressSettings()
  const canControl = useCanControl()
  const { personas, loading, error } = useStaffPersonas()
  const personaState: PersonaState = loading ? 'loading' : error ? 'failed' : 'ready'
  const personaName: PersonaName = id => personas.find(p => p.id === id)?.displayName
    ?? (personaState === 'ready' ? undefined : PERSONA_PENDING[personaState])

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
    ? (
      <SettingsForm
        settings={query.data}
        personas={personas}
        personaName={personaName}
        personaState={personaState}
      />
    )
    : (
      <ReadOnlyValues
        settings={query.data}
        personaName={personaName}
        personaState={personaState}
      />
    )
}

export function PressApprovalPanel() {
  // The panel is embeddable (exported by the feature), so it applies the switch itself as well as
  // the route registry leaving its page out.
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
