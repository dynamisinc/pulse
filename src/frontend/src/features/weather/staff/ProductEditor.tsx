/**
 * features/weather/staff/ProductEditor.tsx
 * ---------------------------------------------------------------------------
 * The `weather_product` kind editor (weather-source story 11, #762; WX-002, WX-010, WX-011,
 * WX-012, WX-013, WX-020; D4-009, D4-010, D4-011 #9/#10; D5 STORY-UPDATES section E). STAFF world:
 * COBRA components + FontAwesome, desktop-first, dense. It fills the F17 authoring shell's editor
 * slot (registered in `register.ts` with `ownsDeliveryOptions`), mirroring the news article
 * editor: the same props contract (`ContentKindEditorProps`), the same read-only rule (mutating
 * controls ABSENT, not disabled), the same `draftEpoch` re-initialisation, and the same flat list
 * of server validation messages at the top. It adds nothing to publishing: Publish, Schedule,
 * Revise and Retract are the shell's, and the editor only fills the draft.
 *
 * WHAT THE SHELL OWNS (not repeated): outlet, background tag, save state / autosave, version
 * conflicts (409 -> reload prompt), lifecycle buttons and dialogs, "Add to inject queue" (works
 * for this kind with no help from here, WX-012).
 *
 * FIELD -> WRITE BODY MAPPING
 *   headline                draft.headline          verbatim (trim only, never cleaned, D4-010)
 *   narrative               draft.bodyHtml          plain text (story 01 body policy)
 *   imagery                 draft.heroMediaId + draft.media[] (role hero, alt required)
 *   everything else         draft.payload           exactly story 01's staff payload keys
 *                           (productType, hazard, action, supersedesContentId, zoneSlugs,
 *                            effective / expiresScenarioTime, ibw, actions, delivery); see
 *                            `model/productModel.ts` (read / write / validate)
 * Dek, kicker, category and byline are not used by a weather product and stay as they are.
 *
 * VALIDATION. `validateProduct` applies story 01's rules on the client (and `register.ts` hands
 * the same function to the shell as `isReadyToPublish`). The server's refusals arrive as a flat
 * list with no field keys (see `kindEditors.ts`), so they are shown together at the top; the
 * client problems are shown beside their fields (after a field is left) and summarised.
 *
 * LIVE PREVIEW. A side region renders the REAL story 07 components inside the Weather Desk skin
 * (`components/preview/ProductPreview`, participant world) from the form as typed, framed by
 * `PreviewFrame` (staff). It is fed the participant-safe projection only, so a staff-only value
 * (the delivery block, content ids) cannot reach it. Alt+Shift+P shows or hides it.
 */

import { useState, type KeyboardEvent } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faEye, faEyeSlash } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { CobraTextField } from '@/theme/styledComponents'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { useContentList } from '@/features/controller/content/useContentData'
import { useLibraryAssetLookup } from '@/features/controller/media'
import type { ContentKindEditorProps } from '@/features/controller/content'
import { WEATHER_LIMITS, type WeatherProductAction, type WeatherProductType } from '@/features/weather/contract'
import { ProductPreview } from '../components/preview'
import { WEATHER_DESK_SKIN_KEY } from '../skin/weatherDeskTokens'
import { DeliveryOptions } from './deliveryOptions/DeliveryOptions'
import { FollowUpActions } from './components/FollowUpActions'
import { ProblemText, ReadinessSummary, ServerValidation } from './components/FieldProblem'
import { ImageryField } from './components/ImageryField'
import { NativeSelect } from './components/NativeSelect'
import { PreviewFrame } from './components/PreviewFrame'
import { ScenarioTimeField } from './components/ScenarioTimeField'
import { ZoneChecklist } from './components/ZonePicker'
import { alertLocked, alertSkipped, defaultPostEnabled } from './model/deliveryModel'
import { previewHero } from './model/heroMedia'
import {
  ACTION_OPTIONS,
  HAZARD_OPTIONS,
  PRODUCT_TYPE_OPTIONS,
  readProductForm,
  toProjection,
  validateProduct,
  writeProductPayload,
  type ProductForm,
} from './model/productModel'
import { humanize, zoneSlugsOf } from './model/lookups'
import { PLAIN_TEXT_HINT, cleanBlock, codePoints, measured, units } from './model/text'
import { useStaffZones } from './hooks/useStaffZones'
import { useStartingZone } from './hooks/useStartingZone'

const ACTION_LABELS: Readonly<Record<WeatherProductAction, string>> = {
  new: 'New product',
  update: 'Update (replaces a product)',
  upgrade: 'Upgrade (replaces a product)',
  cancel: 'Cancel (ends a product)',
}

const FALLBACK_OUTLET = { slug: 'weather-desk', skinKey: WEATHER_DESK_SKIN_KEY, skinOverrides: null } as const

/** Under Action and "replaces" once they are fixed (weather story 04: the server refuses it). */
const SUPERSESSION_LOCKED_HINT = 'Issue a new product to change this.'

/**
 * A fixed value shown as a focusable read-only field with the hint linked as its description
 * (fresh-review L-B): unlike a disabled select it stays in the tab order, so keyboard and
 * screen-reader users reach it and hear why it cannot change. There is nothing to change it with.
 */
interface LockedValueProps {
  readonly label: string
  readonly value: string
  readonly testId: string
}

function LockedValue(props: LockedValueProps) {
  return (
    <CobraTextField
      id={`${props.testId}-locked`}
      size="small"
      fullWidth
      label={props.label}
      value={props.value}
      helperText={SUPERSESSION_LOCKED_HINT}
      slotProps={{
        inputLabel: { shrink: true },
        htmlInput: { readOnly: true, 'data-testid': props.testId },
      }}
    />
  )
}

function ProductEditorForm(props: ContentKindEditorProps) {
  const { draft, item, outlet, mode, onChange, readOnly, validation } = props
  const { timeZone } = useExerciseContext()
  const zones = useStaffZones({ freshOnMount: props.newDraftStart !== undefined })
  const lookup = useLibraryAssetLookup()
  const published = useContentList({ channel: 'weather', outletId: '', status: 'published', kind: 'weather_product' })
  const [form, setForm] = useState<ProductForm>(() => readProductForm(draft.payload, timeZone))
  // Zones already stored when the draft loaded: the server accepts them even if a zone was deleted
  // since (XC-010), so they are never reported as unknown; they show a neutral note instead.
  const [storedZones] = useState<readonly string[]>(() => form.zoneSlugs)
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const [previewOn, setPreviewOn] = useState(true)
  const isPublished = mode === 'revise' || item?.status === 'published'
  // Weather story 04: once a product has been published (retracted included), its action and the
  // product it replaces are fixed; the server refuses a change ("issue a new product"). Drafts and
  // scheduled items (never published) stay editable.
  const supersessionLocked = isPublished
    || item?.status === 'retracted'
    || (item !== null && item.publishedScenarioTime !== null)

  const listedSlugs = zoneSlugsOf(zones)
  const problems = validateProduct(draft, {
    knownZoneSlugs: listedSlugs === undefined ? undefined : [...listedSlugs, ...storedZones],
  })
  const touch = (field: string) => () => setTouched(previous => (
    previous.has(field) ? previous : new Set(previous).add(field)
  ))
  const error = (field: string): string | null =>
    touched.has(field) ? problems.find(problem => problem.field === field)?.message ?? null : null

  /** Applies a change to the form and writes the whole payload (plus any top-level fields). */
  const commit = (patch: Partial<ProductForm>, extra: Parameters<typeof onChange>[0] = {}) => {
    if (readOnly) return
    const next: ProductForm = { ...form, ...patch }
    setForm(next)
    onChange({ ...extra, payload: writeProductPayload(next, timeZone) })
  }

  useStartingZone(props.newDraftStart, zones, readOnly, zone => {
    if (form.zoneSlugs.length > 0) return undefined
    const next: ProductForm = { ...form, zoneSlugs: [zone.slug] }
    setForm(next)
    return { payload: writeProductPayload(next, timeZone) }
  })

  const setType = (value: string) => {
    const productType = (PRODUCT_TYPE_OPTIONS as readonly string[]).includes(value) ? value as WeatherProductType : ''
    // The post's default follows the type until the controller has chosen otherwise (Q2).
    const followsDefault = form.postEnabled === defaultPostEnabled(form.productType)
    commit({
      productType,
      postEnabled: followsDefault ? defaultPostEnabled(productType) : form.postEnabled,
      raiseAlert: alertLocked(productType, form.action) ? true : form.raiseAlert,
    })
  }

  const setAction = (value: string) => {
    if (supersessionLocked) return
    const action = (ACTION_OPTIONS as readonly string[]).includes(value) ? value as WeatherProductAction : 'new'
    commit({
      action,
      raiseAlert: alertSkipped(action) ? false : alertSkipped(form.action) ? true : form.raiseAlert,
    })
  }

  const readOnlyInput = { readOnly }
  const projection = toProjection(form, timeZone)
  const hero = previewHero(draft, item, lookup)
  const superseded = (published.data ?? []).filter(entry => entry.id !== item?.id)
  const supersedeOptions = superseded.map(entry => ({
    value: entry.id,
    label: `${entry.headline} (${typeof entry.payload.productType === 'string' ? entry.payload.productType : 'product'})`,
  }))
  if (form.supersedesContentId !== '' && !supersedeOptions.some(option => option.value === form.supersedesContentId)) {
    supersedeOptions.push({ value: form.supersedesContentId, label: `Product ${form.supersedesContentId}` })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey && event.shiftKey && event.code === 'KeyP') {
      event.preventDefault()
      setPreviewOn(on => !on)
    }
  }

  const narrativeLength = codePoints(measured(draft.bodyHtml))
  const headlineLength = codePoints(draft.headline.trim())

  return (
    <Box data-testid="product-editor" onKeyDown={onKeyDown} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <ServerValidation messages={validation.messages} subject="product" testId="product-validation" />

      {isPublished ? (
        <Box data-testid="product-revision-help" sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', fontSize: 13, color: 'text.secondary' }}>
          <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" style={{ marginTop: 3 }} />
          <Box>
            <strong>This product is published.</strong> Changes you make here are sent only when you
            choose how in the Revise dialog. To replace or end it with a new issuance, use the
            follow-up actions below: they never change what participants already read.
          </Box>
        </Box>
      ) : null}

      {item !== null && item.status === 'published' ? <FollowUpActions item={item} readOnly={readOnly} /> : null}

      <ReadinessSummary problems={problems} testId="product-readiness" />

      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: 'text.secondary' }}>
        <ContentButton
          label={previewOn ? 'Hide preview' : 'Show preview'}
          icon={previewOn ? faEyeSlash : faEye}
          pressed={previewOn}
          testId="product-preview-toggle"
          onClick={() => setPreviewOn(on => !on)}
        />
        <span data-testid="product-shortcut-hints">
          <Box component="kbd" sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 }}>Alt+Shift+P</Box>
          {' '}preview, <Box component="kbd" sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 }}>Tab</Box>
          {' '}next field
        </span>
      </Box>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: previewOn ? 'minmax(0, 1.1fr) minmax(300px, 1fr)' : '1fr' }, gap: 2, alignItems: 'start' }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 1.5 }}>
            <NativeSelect
              label="Product type"
              required
              value={form.productType}
              placeholder="Choose a type"
              options={PRODUCT_TYPE_OPTIONS.map(value => ({ value, label: humanize(value) }))}
              disabled={readOnly}
              error={error('productType') !== null}
              helperText={error('productType') ? <ProblemText message={error('productType') ?? ''} /> : undefined}
              onChange={setType}
              onBlur={touch('productType')}
              testId="product-type"
            />
            <NativeSelect
              label="Hazard"
              required
              value={form.hazard}
              placeholder="Choose a hazard"
              options={HAZARD_OPTIONS.map(value => ({ value, label: humanize(value) }))}
              disabled={readOnly}
              error={error('hazard') !== null}
              helperText={error('hazard') ? <ProblemText message={error('hazard') ?? ''} /> : undefined}
              onChange={value => commit({ hazard: (HAZARD_OPTIONS as readonly string[]).includes(value) ? value as ProductForm['hazard'] : '' })}
              onBlur={touch('hazard')}
              testId="product-hazard"
            />
            {supersessionLocked ? (
              <LockedValue label="Action" value={ACTION_LABELS[form.action]} testId="product-action" />
            ) : (
              <NativeSelect
                label="Action"
                value={form.action}
                options={ACTION_OPTIONS.map(value => ({ value, label: ACTION_LABELS[value] }))}
                disabled={readOnly}
                onChange={setAction}
                testId="product-action"
              />
            )}
          </Box>

          {form.action !== 'new' && supersessionLocked ? (
            <LockedValue
              label={`Product this ${form.action} replaces`}
              value={supersedeOptions.find(option => option.value === form.supersedesContentId)?.label ?? ''}
              testId="product-supersedes"
            />
          ) : null}
          {form.action !== 'new' && !supersessionLocked ? (
            <NativeSelect
              label={`Product this ${form.action} replaces`}
              required
              value={form.supersedesContentId}
              placeholder="Choose a published product"
              options={supersedeOptions}
              disabled={readOnly}
              error={error('supersedes') !== null}
              helperText={error('supersedes')
                ? <ProblemText message={error('supersedes') ?? ''} />
                : 'Only a published weather product can be replaced.'}
              onChange={value => commit({ supersedesContentId: value })}
              onBlur={touch('supersedes')}
              testId="product-supersedes"
            />
          ) : null}

          <CobraTextField
            size="small"
            fullWidth
            required
            label="Headline"
            value={draft.headline}
            error={error('headline') !== null}
            helperText={error('headline')
              ? <ProblemText message={error('headline') ?? ''} />
              : `${headlineLength} of ${WEATHER_LIMITS.headlineMaxLength}. Stored and shown exactly as typed, on the alert, the post, the widget and the page.`}
            onChange={event => commit({}, { headline: event.target.value })}
            onBlur={touch('headline')}
            slotProps={{ htmlInput: { ...readOnlyInput, 'data-testid': 'product-headline' } }}
          />
          <Box data-testid="product-headline-verbatim" sx={{ fontSize: 12, color: 'text.secondary' }}>
            As participants read it:{' '}
            <Box component="span" sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'text.primary' }}>
              {draft.headline.trim() === '' ? '(empty)' : draft.headline.trim()}
            </Box>
          </Box>

          <ZoneChecklist
            zones={zones}
            selected={form.zoneSlugs}
            readOnly={readOnly}
            error={error('zones')}
            onChange={slugs => {
              props.newDraftStart?.settle()
              touch('zones')()
              commit({ zoneSlugs: slugs })
            }}
            onBlur={touch('zones')}
          />

          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 1.5 }}>
            <ScenarioTimeField
              label="Effective"
              value={form.effectiveLocal}
              timeZone={timeZone}
              readOnly={readOnly}
              error={error('effective')}
              testId="product-effective"
              onChange={local => commit({ effectiveLocal: local })}
              onBlur={touch('effective')}
            />
            <ScenarioTimeField
              label="Expires"
              value={form.expiresLocal}
              timeZone={timeZone}
              readOnly={readOnly}
              error={error('expires')}
              testId="product-expires"
              onChange={local => commit({ expiresLocal: local })}
              onBlur={touch('expires')}
            />
          </Box>

          <Box
            component="fieldset"
            data-testid="product-ibw"
            sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.5, m: 0, display: 'flex', flexDirection: 'column', gap: 1.25, minWidth: 0 }}
          >
            <Box component="legend" sx={{ fontSize: 14, fontWeight: 700, px: 0.5 }}>
              {form.productType === 'warning'
                ? 'Impact-based warning (required for a warning)'
                : 'Impact-based warning (optional: fill all four or none)'}
            </Box>
            {(['what', 'where', 'when', 'impacts'] as const).map(key => {
              const label = key.charAt(0).toUpperCase() + key.slice(1)
              const message = error(`ibw.${key}`)
              return (
                <CobraTextField
                  key={key}
                  size="small"
                  fullWidth
                  multiline
                  minRows={2}
                  required={form.productType === 'warning'}
                  label={label}
                  value={form.ibw[key]}
                  error={message !== null}
                  helperText={message
                    ? <ProblemText message={message} />
                    : `${units(measured(form.ibw[key]))} of ${WEATHER_LIMITS.ibwFieldMaxLength}. ${PLAIN_TEXT_HINT}`}
                  onChange={event => {
                    commit({ ibw: { ...form.ibw, [key]: cleanBlock(event.target.value) } })
                  }}
                  onBlur={touch(`ibw.${key}`)}
                  slotProps={{ htmlInput: { ...readOnlyInput, 'data-testid': `product-ibw-${key}` } }}
                />
              )
            })}
          </Box>

          <CobraTextField
            size="small"
            fullWidth
            multiline
            minRows={3}
            label="Preparedness actions"
            value={form.actionsText}
            error={error('actions') !== null}
            helperText={error('actions')
              ? <ProblemText message={error('actions') ?? ''} />
              : `One action per line, up to ${WEATHER_LIMITS.maxActions}, each up to ${WEATHER_LIMITS.actionMaxLength} characters. ${PLAIN_TEXT_HINT}`}
            onChange={event => commit({ actionsText: cleanBlock(event.target.value) })}
            onBlur={touch('actions')}
            slotProps={{ htmlInput: { ...readOnlyInput, 'data-testid': 'product-actions' } }}
          />

          <CobraTextField
            size="small"
            fullWidth
            multiline
            minRows={4}
            label="Narrative"
            value={draft.bodyHtml}
            error={error('narrative') !== null}
            helperText={error('narrative')
              ? <ProblemText message={error('narrative') ?? ''} />
              : `${narrativeLength} of ${WEATHER_LIMITS.narrativeMaxLength}. ${PLAIN_TEXT_HINT}`}
            onChange={event => commit({}, { bodyHtml: cleanBlock(event.target.value) })}
            onBlur={touch('narrative')}
            slotProps={{ htmlInput: { ...readOnlyInput, 'data-testid': 'product-narrative' } }}
          />

          <ImageryField
            draft={draft}
            item={item}
            readOnly={readOnly}
            legend="Imagery (radar, cone or snowfall graphic)"
            testId="product-imagery"
            onChange={patch => onChange(patch)}
          />

          <DeliveryOptions
            productType={form.productType}
            action={form.action}
            headline={draft.headline}
            raiseAlert={form.raiseAlert}
            postEnabled={form.postEnabled}
            postText={form.postText}
            permalink={item?.permalink ?? null}
            readOnly={readOnly}
            postError={problems.find(problem => problem.field === 'delivery.post')?.message ?? null}
            onChange={patch => commit(patch)}
          />
        </Box>

        {previewOn ? (
          <Box sx={{ position: { lg: 'sticky' }, top: 8, minWidth: 0 }}>
            <PreviewFrame testId="product-preview">
              <ProductPreview
                outlet={outlet ?? FALLBACK_OUTLET}
                headline={draft.headline}
                narrative={draft.bodyHtml}
                projection={projection}
                hero={hero}
              />
            </PreviewFrame>
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}

/** The registered component: the form, mounted per `draftEpoch` (a replaced draft re-reads). */
export function ProductEditor(props: ContentKindEditorProps) {
  return <ProductEditorForm key={props.draftEpoch} {...props} />
}
