/**
 * features/controller/content/editors/release/ReleaseForm.tsx
 * ---------------------------------------------------------------------------
 * The RELEASE kind editor's FORM (press-room story 13, #749; PRS-020, PRS-002). `ReleaseEditor.tsx`
 * (the registered component) loads THIS file lazily so Tiptap stays out of the main bundle, as the
 * article editor does. STAFF world: COBRA components + FontAwesome only. It never imports the
 * participant composer (`features/press/composer/**`) or a participant skin, and it is not the
 * approval surface (C-1): controllers approve through the participant view.
 *
 * WHAT THE SHELL STILL OWNS: save state and autosave, version conflicts, the lifecycle buttons,
 * Publish / Schedule / Revise / Retract, "Add to inject queue", the generic Preview pane, and the
 * server's validation messages are SHOWN here (flat list, at the top). The OUTLET is the exception:
 * the release registers `ownsOutlet`, because its outlet is a consequence of the org chosen below.
 *
 * FIELD -> WRITE BODY MAPPING (PC-1; see `releaseModel.ts`)
 *   organization    draft.payload.orgPersonaId; and `onOutletChange(<that org's newsroom>)`
 *   headline        draft.headline
 *   dateline        draft.payload.dateline          (null when empty)
 *   contact block   draft.payload.contact           (written once it has a name)
 *   body            draft.bodyHtml                  (BodyEditor; server sanitizes)
 *   PDF             draft.payload.document          (upload `POST /api/media/documents`)
 *
 * ORG PICKER. Lists EVERY org persona in the exercise (`kind === 'org'`, archived ones excluded
 * unless already chosen), not only personas some human was granted (PRS-020: staff release as any
 * org).
 *
 * PDF. Download only: the file name, its size and a download link; never an inline preview (Q-03).
 *
 * `draftEpoch`: the form mounts with `key={draftEpoch}`, so a wholesale draft replacement
 * re-initialises the Tiptap document and the contact boxes; an ordinary edit never does.
 *
 * READ-ONLY: text inputs are read-only, the select is disabled, and the toolbar, attach and remove
 * controls are ABSENT.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Box } from '@mui/material'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleExclamation,
  faCircleInfo,
  faDownload,
  faFilePdf,
  faPaperclip,
  faPlus,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import { useExerciseContext } from '@/core/exerciseContext'
import { useStaffPersonas } from '@/features/personas'
import type { ContentKindEditorProps } from '../../kindEditors'
import { ContentButton } from '../../ContentButton'
import { contentKeys, useContentOutlets } from '../../useContentData'
import { BodyEditor } from '../../article/BodyEditor'
import { PLAIN_TEXT_HINT } from '../../article/articleModel'
import {
  CONTACT_LIMITS,
  DATELINE_MAX,
  deriveInputPath,
  formatBytes,
  plainText,
  readPayload,
  writePayload,
  type ReleaseContactParts,
  type ReleasePayloadParts,
} from './releaseModel'
import { newsroomFit, newsroomFor, setKnownOutlets } from './releaseOutlets'
import { createNewsroom } from './releaseNewsroom'
import { DocumentUploadError, fetchReleaseDocument, uploadReleaseDocument } from './releaseDocument'

const ORG_NOTE_ID = 'release-org-note'

function ReleaseForm(props: ContentKindEditorProps) {
  const { draft, mode, item, onChange, onPayloadChange, onOutletChange } = props
  const { readOnly, validation } = props
  const parts = readPayload(draft.payload)
  const { exerciseId } = useExerciseContext()
  const { data: outletData } = useContentOutlets()
  const outlets = useMemo(() => outletData ?? [], [outletData])
  const outletsLoaded = outletData !== undefined
  const queryClient = useQueryClient()
  // Archived too: a chosen org that was archived later must still resolve and show.
  const { personas } = useStaffPersonas(true)
  const orgs = personas
    .filter(persona => persona.kind === 'org' && (persona.archived !== true || persona.id === parts.orgPersonaId))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))

  // The contact boxes are local: a phone typed before the name must not be lost, although the
  // payload only carries a contact once it has a name.
  const [contact, setContact] = useState<ReleaseContactParts>(parts.contact)
  // The latest contact, for callbacks that outlive a render (an upload, a newsroom create): an
  // edit made while they run must not be overwritten by the value they closed over.
  const contactRef = useRef(contact)
  const [initialBody] = useState(draft.bodyHtml)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)

  // The latest draft, for callbacks that must not close over a stale one (the body editor's).
  const latest = useRef(draft)
  useEffect(() => { latest.current = draft }, [draft])

  // Always built from the LATEST draft and contact (refs), never a render's closure: it is also
  // called after awaits (upload, newsroom create), when the closure would be stale.
  const commit = (change: Partial<ReleasePayloadParts>) => {
    const base = latest.current
    const next = writePayload(
      base.payload,
      { ...readPayload(base.payload), contact: contactRef.current, ...change },
      base.bodyHtml,
    )
    latest.current = { ...base, payload: next }
    onPayloadChange(next)
  }

  const onBodyChange = useCallback((html: string) => {
    const current = latest.current
    const read = readPayload(current.payload)
    // The input path follows body + PDF; only a release with a PDF can change it.
    if (read.document !== null
      && current.payload.inputPath !== deriveInputPath(true, html)) {
      onChange({ bodyHtml: html, payload: writePayload(current.payload, read, html) })
    } else {
      onChange({ bodyHtml: html })
    }
  }, [onChange])

  const chooseOrg = (orgPersonaId: string, outletId?: string) => {
    // Filed under the org's newsroom, never The Wire Room (descriptor R-P1 handoff). Never set
    // to '' on a saved item: the server would keep the OLD outlet under the NEW org (CR-001).
    const room = outletId ?? newsroomFor(outlets, orgPersonaId)?.id
    if (room === undefined) return
    commit({ orgPersonaId })
    onOutletChange?.(room)
  }

  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [orgToCreate, setOrgToCreate] = useState('')
  const createFor = async () => {
    const org = orgs.find(candidate => candidate.id === orgToCreate)
    if (org === undefined) return
    setCreateError(null)
    setCreating(true)
    try {
      const room = await createNewsroom(org, outlets)
      await queryClient.invalidateQueries({ queryKey: contentKeys.outlets(exerciseId) })
      setOrgToCreate('')
      chooseOrg(org.id, room.id)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'The newsroom could not be created.')
    } finally {
      setCreating(false)
    }
  }

  const editContact = (change: Partial<ReleaseContactParts>) => {
    const next = { ...contactRef.current, ...change }
    contactRef.current = next
    setContact(next)
    commit({ contact: next })
  }

  const attach = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file === undefined) return
    setUploadError(null)
    setUploading(true)
    try {
      const asset = await uploadReleaseDocument(file)
      commit({
        document: { mediaId: asset.mediaId, fileName: asset.fileName, sizeBytes: asset.sizeBytes },
      })
    } catch (error) {
      setUploadError(error instanceof DocumentUploadError ? error.message : 'The PDF could not be uploaded. Try again.')
    } finally {
      setUploading(false)
    }
  }

  const documentQuery = useQuery({
    queryKey: ['release-document', exerciseId, parts.document?.mediaId ?? ''],
    queryFn: () => fetchReleaseDocument(parts.document?.mediaId ?? ''),
    enabled: parts.document !== null,
    staleTime: 60_000,
  })

  const newsroom = parts.orgPersonaId === '' ? undefined : newsroomFor(outlets, parts.orgPersonaId)
  const filedUnder = outlets.find(outlet => outlet.id === draft.outletId)
  const fit = parts.orgPersonaId === '' || !outletsLoaded
    ? 'ok'
    : newsroomFit(outlets, parts.orgPersonaId, draft.outletId)
  const editable = !readOnly && mode !== 'revise'
    && (item === null || item.status === 'draft' || item.status === 'scheduled')

  // Readiness (`isReadyToPublish`) only gets the draft, so it reads the outlets from here.
  useEffect(() => {
    setKnownOutlets(outletsLoaded ? outlets : null)
    return () => setKnownOutlets(null)
  }, [outlets, outletsLoaded])

  // A reopened item whose outlet is not its org's newsroom is re-filed once outlets load.
  const refile = newsroomFor(outlets, parts.orgPersonaId)?.id
  useEffect(() => {
    if (fit === 'wrong-outlet' && editable && refile !== undefined) onOutletChange?.(refile)
  }, [fit, editable, refile, onOutletChange])

  const noNewsroom = orgs.filter(org => org.id !== parts.orgPersonaId
    && newsroomFor(outlets, org.id) === undefined)
  const published = mode === 'revise' || item?.status === 'published'
  const readOnlyInput = { readOnly }
  const contactWithoutName = contact.name.trim() === ''
    && (contact.title.trim() !== '' || contact.phone.trim() !== '' || contact.email.trim() !== '')

  return (
    <Box data-testid="release-editor" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {validation.messages.length > 0 ? (
        <Box
          role="alert"
          data-testid="release-validation"
          sx={{ border: '1px solid', borderColor: 'error.main', borderRadius: '4px', p: 1, fontSize: 13 }}
        >
          <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontWeight: 700 }}>
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            The server did not accept this release
          </Box>
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {validation.messages.map(message => <li key={message}>{message}</li>)}
          </Box>
        </Box>
      ) : null}

      {published ? (
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', fontSize: 13, color: 'text.secondary' }}>
          <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" style={{ marginTop: 3 }} />
          <Box>
            <strong>Revising a published release.</strong> Your changes reach participants only
            through
            the Revise dialog, where you choose how they are shown.
          </Box>
        </Box>
      ) : null}

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <CobraTextField
          select
          size="small"
          required
          label="Issued as (organization)"
          value={parts.orgPersonaId}
          disabled={readOnly || mode === 'revise' || !outletsLoaded}
          onChange={event => chooseOrg(event.target.value)}
          slotProps={{
            select: { native: true },
            htmlInput: { 'data-testid': 'release-org', 'aria-describedby': ORG_NOTE_ID },
            inputLabel: { shrink: true },
          }}
        >
          <option value="">Choose an organization</option>
          {orgs.map(org => {
            const hasRoom = !outletsLoaded || org.id === parts.orgPersonaId
              || newsroomFor(outlets, org.id) !== undefined
            return (
              <option key={org.id} value={org.id} disabled={!hasRoom}>
                {`${org.displayName} (@${org.handle})${hasRoom ? '' : ' (no newsroom)'}`}
              </option>
            )
          })}
        </CobraTextField>
        <Box id={ORG_NOTE_ID} data-testid="release-org-note" sx={{ fontSize: 13, color: 'text.secondary' }}>
          {!outletsLoaded ? (
            'Loading organizations…'
          ) : parts.orgPersonaId === '' ? (
            'Every organization in this exercise is listed. The release is filed under its newsroom.'
          ) : fit === 'no-newsroom' ? (
            <Box
              component="span"
              role="alert"
              data-testid="release-org-problem"
              sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', color: 'error.main' }}
            >
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
              This organization has no newsroom outlet, so a release cannot be filed for it. Create
              one below, or ask an administrator to give it one.
            </Box>
          ) : fit === 'wrong-outlet' ? (
            <Box
              component="span"
              role="alert"
              data-testid="release-org-problem"
              sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', color: 'error.main' }}
            >
              <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
              This release is filed under {filedUnder?.name ?? 'another outlet'}, not this
              organization&apos;s newsroom.{editable ? ' Re-filing it.' : ' It cannot be published as it is.'}
            </Box>
          ) : (
            <>Filed under <strong>{filedUnder?.name ?? newsroom?.name}</strong>.</>
          )}
          {mode === 'revise' ? (
            <Box data-testid="release-org-locked">
              The issuing organization is fixed with the release&apos;s permalink and cannot be
              changed
              in a revision.
            </Box>
          ) : null}
        </Box>
        {editable && noNewsroom.length > 0 ? (
          <Box
            data-testid="release-newsroom-create"
            sx={{ display: 'flex', gap: 1, alignItems: 'flex-end', flexWrap: 'wrap', mt: 0.5 }}
          >
            <CobraTextField
              select
              size="small"
              label="Organization without a newsroom"
              value={orgToCreate}
              onChange={event => setOrgToCreate(event.target.value)}
              slotProps={{
                select: { native: true },
                htmlInput: { 'data-testid': 'release-newsroom-org' },
                inputLabel: { shrink: true },
              }}
            >
              <option value="">Choose an organization</option>
              {noNewsroom.map(org => (
                <option key={org.id} value={org.id}>{`${org.displayName} (@${org.handle})`}</option>
              ))}
            </CobraTextField>
            <ContentButton
              label={`Create a newsroom${orgToCreate === ''
                ? ''
                : ` for ${orgs.find(org => org.id === orgToCreate)?.displayName ?? ''}`}`}
              icon={faPlus}
              testId="release-newsroom-button"
              disabled={creating || orgToCreate === ''}
              onClick={() => void createFor()}
            />
            {createError !== null ? (
              <Box
                role="alert"
                data-testid="release-newsroom-error"
                sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 13, color: 'error.main' }}
              >
                <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                {createError}
              </Box>
            ) : null}
          </Box>
        ) : null}
      </Box>

      <CobraTextField
        size="small"
        fullWidth
        required
        label="Headline"
        value={draft.headline}
        onChange={event => onChange({ headline: event.target.value })}
        slotProps={{ htmlInput: readOnlyInput }}
      />

      <CobraTextField
        size="small"
        fullWidth
        label="Dateline"
        value={parts.dateline}
        onChange={event => commit({ dateline: plainText(event.target.value, DATELINE_MAX) })}
        helperText={`${PLAIN_TEXT_HINT} For example: FAIRHAVEN COUNTY, Ga. —`}
        slotProps={{ htmlInput: { ...readOnlyInput, maxLength: DATELINE_MAX } }}
      />

      <Box
        component="fieldset"
        sx={{
          border: 0, p: 0, m: 0, minWidth: 0,
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 1.5,
        }}
      >
        <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, mb: 0.5, p: 0 }}>
          Press contact (optional)
        </Box>
        {([
          ['name', 'Contact name'],
          ['title', 'Contact title'],
          ['phone', 'Contact phone'],
          ['email', 'Contact email'],
        ] as const).map(([key, label]) => (
          <CobraTextField
            key={key}
            size="small"
            label={label}
            value={contact[key]}
            onChange={event => editContact({
              [key]: plainText(event.target.value, CONTACT_LIMITS[key]),
            })}
            error={key === 'name' && contactWithoutName}
            helperText={key === 'name' && contactWithoutName ? (
              <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                Add a name, or clear the other contact boxes: a contact is not saved without one.
              </Box>
            ) : undefined}
            slotProps={{ htmlInput: { ...readOnlyInput, maxLength: CONTACT_LIMITS[key] } }}
          />
        ))}
      </Box>

      <BodyEditor
        html={initialBody}
        readOnly={readOnly}
        onHtmlChange={onBodyChange}
      />

      <Box
        component="section"
        aria-labelledby="release-pdf-heading"
        data-testid="release-pdf"
        sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}
      >
        <Box component="h3" id="release-pdf-heading" sx={{ m: 0, fontSize: 13, fontWeight: 700 }}>
          PDF attachment (download only)
        </Box>
        {parts.document !== null ? (
          <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
            <FontAwesomeIcon icon={faFilePdf} aria-hidden="true" />
            <span data-testid="release-pdf-name">{parts.document.fileName || 'Attached PDF'}</span>
            <span data-testid="release-pdf-size">{formatBytes(parts.document.sizeBytes)}</span>
            {documentQuery.data?.url ? (
              <Box
                component="a"
                href={documentQuery.data.url}
                download
                data-testid="release-pdf-download"
                sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', color: 'primary.main', fontWeight: 600 }}
              >
                <FontAwesomeIcon icon={faDownload} aria-hidden="true" />
                Download PDF
              </Box>
            ) : null}
            {!readOnly ? (
              <ContentButton
                label="Remove PDF"
                icon={faTrash}
                testId="release-pdf-remove"
                onClick={() => commit({ document: null })}
              />
            ) : null}
          </Box>
        ) : (
          <Box sx={{ fontSize: 13, color: 'text.secondary' }}>No PDF attached.</Box>
        )}
        {!readOnly ? (
          <Box>
            <input
              ref={fileInput}
              type="file"
              accept="application/pdf,.pdf"
              hidden
              data-testid="release-pdf-input"
              aria-label="Choose a PDF file"
              tabIndex={-1}
              onChange={event => void attach(event)}
            />
            <ContentButton
              label={parts.document !== null ? 'Replace PDF' : 'Attach PDF'}
              icon={faPaperclip}
              testId="release-pdf-attach"
              disabled={uploading}
              onClick={() => fileInput.current?.click()}
            />
          </Box>
        ) : null}
        <Box role="status" data-testid="release-pdf-status" sx={{ fontSize: 13 }}>
          {uploading ? 'Uploading the PDF…' : ''}
        </Box>
        {uploadError !== null ? (
          <Box
            role="alert"
            data-testid="release-pdf-error"
            sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontSize: 13, color: 'error.main' }}
          >
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            {uploadError}
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}

/** The lazy chunk's entry: the form, mounted per `draftEpoch`. */
export default function ReleaseFormRoot(props: ContentKindEditorProps) {
  return <ReleaseForm key={props.draftEpoch} {...props} />
}
