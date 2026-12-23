/**
 * features/controller/portalSetup/ResourceEditor.tsx
 * ---------------------------------------------------------------------------
 * The add / edit form for one resource (exercise-portal story 16). Server validation is shown on
 * the field it names and in one announced summary. A stale save (409) keeps everything typed and
 * offers "Reload and reapply"; if the resource was deleted meanwhile, the text can be kept as a
 * new resource. STAFF world. Resources are out-of-fiction text: nothing here renders them as HTML.
 */

import { Suspense, lazy, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Box, FormControlLabel, Switch } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleExclamation,
  faFloppyDisk,
  faRotateRight,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton, CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
import { ContentButton } from '../content/ContentButton'
import { COARSE_TARGET_SX } from '../consoleTouch'
import { ImageField } from './ImageField'
import { createResource, updateResource } from './portalSetupService'
import {
  EMPTY_DRAFT,
  draftOf,
  fieldErrors,
  reapplyResource,
  toWrite,
  type ResourceDraft,
  type ResourceFieldErrors,
} from './resourceModel'
import { PortalSetupError, messageOf, type StaffResource } from './types'

const ResourceBodyEditor = lazy(() => import('./ResourceBodyEditor'))

export interface ResourceEditorProps {
  /** The resource being edited, or `null` to add one. */
  readonly resource: StaffResource | null
  /** A fresh read of the shelf (reload-and-reapply). */
  readonly reload: () => Promise<readonly StaffResource[]>
  readonly onSaved: (saved: StaffResource, created: boolean) => void
  readonly onCancel: () => void
}

type Problem = {
  readonly kind: 'error' | 'conflict' | 'gone'
  readonly message: string
} | null

export function ResourceEditor({ resource, reload, onSaved, onCancel }: ResourceEditorProps) {
  const [base, setBase] = useState(resource)
  const [draft, setDraft] = useState<ResourceDraft>(resource ? draftOf(resource) : EMPTY_DRAFT)
  const [errors, setErrors] = useState<ResourceFieldErrors>({})
  const [problem, setProblem] = useState<Problem>(null)
  const [announce, setAnnounce] = useState('')
  const [epoch, setEpoch] = useState(0)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const busy = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const bodyErrorId = useId()
  const mediaErrorId = useId()

  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>('[name="title"]')?.focus()
  }, [])

  useEffect(() => {
    if (problem?.kind === 'conflict' || problem?.kind === 'gone') {
      form.current?.querySelector<HTMLElement>('[data-testid="resource-recover"]')?.focus()
    }
  }, [problem])

  const change = (part: Partial<ResourceDraft>): void => {
    setAnnounce('')
    setDraft(current => ({ ...current, ...part }))
  }

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy.current) return
    if (uploading) {
      setAnnounce('Wait for the upload to finish, then save.')
      return
    }
    busy.current = true
    setSaving(true)
    setErrors({})
    setProblem(null)
    setAnnounce('')
    try {
      const saved = base === null
        ? await createResource(toWrite(draft, 0))
        : await updateResource(base.id, toWrite(draft, base.version))
      onSaved(saved, base === null)
      return
    } catch (error) {
      const kind = error instanceof PortalSetupError ? error.kind : 'failed'
      if (kind === 'conflict' && base === null) {
        // Nothing to reload for a new resource: the shelf was busy, so Save again.
        setProblem({
          kind: 'error',
          message: 'The shelf is being changed by someone else. Your text is still here; '
            + 'try again in a moment.',
        })
      } else if (kind === 'conflict') {
        setProblem({ kind: 'conflict', message: `${messageOf(error)} Your text is still here.` })
      } else if (kind === 'notFound') {
        setProblem({ kind: 'gone', message: 'This resource was deleted by someone else. Your text is still here.' })
      } else {
        const found = fieldErrors(messageOf(error))
        setErrors(found)
        setProblem({ kind: 'error', message: messageOf(error) })
        const first = found.title ? 'title' : found.summary ? 'summary' : null
        if (first) form.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus()
      }
    }
    busy.current = false
    setSaving(false)
  }

  const recover = async (): Promise<void> => {
    if (busy.current || base === null) return
    if (problem?.kind === 'gone') {
      setBase(null)
      setProblem(null)
      setAnnounce('Saving now adds this as a new resource.')
      return
    }
    busy.current = true
    try {
      const latest = (await reload()).find(row => row.id === base.id)
      if (!latest) {
        setProblem({ kind: 'gone', message: 'This resource was deleted by someone else. Your text is still here.' })
      } else {
        const next = reapplyResource(draft, base, latest)
        setBase(latest)
        setDraft(next.draft)
        setEpoch(value => value + 1)
        setProblem(null)
        setAnnounce(next.overlapping.length === 0
          ? 'Loaded the latest version and reapplied your changes. Review, then save.'
          : 'Loaded the latest version and reapplied your changes. Also changed by someone else, '
            + `showing yours: ${next.overlapping.join(', ')}. Review, then save.`)
        form.current?.querySelector<HTMLElement>('[data-testid="resource-save"]')?.focus()
      }
    } catch (error) {
      setProblem({ kind: 'conflict', message: `The latest version could not be loaded. ${messageOf(error)}` })
    } finally {
      busy.current = false
    }
  }

  const heading = base === null ? 'Add resource' : 'Edit resource'
  const isDocument = draft.mediaKind === 'document'

  return (
    <Box
      component="form"
      ref={form}
      noValidate
      aria-label={heading}
      data-testid="resource-editor"
      onSubmit={(event: FormEvent) => void save(event)}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}
    >
      <Box component="h3" sx={{ m: 0, fontSize: 14, fontWeight: 800 }}>{heading}</Box>
      <CobraTextField
        name="title"
        label="Title"
        required
        value={draft.title}
        onChange={event => change({ title: event.target.value })}
        error={errors.title !== undefined}
        helperText={errors.title ?? 'Up to 120 characters.'}
        fullWidth
      />
      <CobraTextField
        name="summary"
        label="Summary (optional)"
        value={draft.summary}
        onChange={event => change({ summary: event.target.value })}
        error={errors.summary !== undefined}
        helperText={errors.summary ?? 'Up to 300 characters.'}
        multiline
        minRows={2}
        fullWidth
      />
      <Suspense fallback={<Box sx={{ fontSize: 13 }}>Loading the text editor…</Box>}>
        <ResourceBodyEditor
          key={epoch}
          html={draft.bodyHtml}
          onHtmlChange={bodyHtml => change({ bodyHtml })}
          {...(errors.body ? { errorId: bodyErrorId } : {})}
        />
      </Suspense>
      {errors.body ? <Box id={bodyErrorId} sx={{ fontSize: 13 }}>{errors.body}</Box> : null}
      <ImageField
        label="Image (optional)"
        testId="resource-image"
        mediaId={draft.mediaAssetId}
        url={draft.mediaUrl}
        alt={draft.title}
        {...(isDocument ? { fileNote: 'A PDF is attached.' } : {})}
        {...(errors.media ? { describedBy: mediaErrorId } : {})}
        onChange={(mediaAssetId, mediaUrl) => change({ mediaAssetId, mediaUrl, mediaKind: null })}
        onBusyChange={setUploading}
      />
      {errors.media ? <Box id={mediaErrorId} sx={{ fontSize: 13 }}>{errors.media}</Box> : null}
      <FormControlLabel
        label="Visible to participants"
        control={(
          <Switch
            checked={draft.visible}
            onChange={(_, visible) => change({ visible })}
            slotProps={{ input: { role: 'switch' } }}
          />
        )}
      />
      {problem !== null ? (
        <Box
          role="alert"
          data-testid="resource-problem"
          sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, fontSize: 14, fontWeight: 700 }}
        >
          <FontAwesomeIcon
            icon={problem.kind === 'error' ? faCircleExclamation : faTriangleExclamation}
            aria-hidden="true"
          />
          {problem.message}
          {problem.kind !== 'error' ? (
            <ContentButton
              kind="primary"
              label={problem.kind === 'gone' ? 'Keep as a new resource' : 'Reload and reapply'}
              icon={faRotateRight}
              testId="resource-recover"
              onClick={() => void recover()}
            />
          ) : null}
        </Box>
      ) : null}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <CobraPrimaryButton
          type="submit"
          data-testid="resource-save"
          startIcon={<FontAwesomeIcon icon={faFloppyDisk} aria-hidden="true" />}
          sx={COARSE_TARGET_SX}
        >
          {saving ? 'Saving…' : 'Save resource'}
        </CobraPrimaryButton>
        <CobraLinkButton type="button" onClick={onCancel} data-testid="resource-cancel" sx={COARSE_TARGET_SX}>
          Cancel
        </CobraLinkButton>
        <Box role="status" sx={{ fontSize: 13 }}>{announce}</Box>
      </Box>
    </Box>
  )
}
