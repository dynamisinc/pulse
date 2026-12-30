/**
 * features/weather/staff/ForecastEditor.tsx
 * ---------------------------------------------------------------------------
 * The `forecast` kind editor (weather-source story 11, #762; WX-001, WX-003, WX-012, WX-013).
 * STAFF world: COBRA + FontAwesome. Registered with the F17 shell in `register.ts`; same contract,
 * read-only rule, `draftEpoch` handling and validation display as `ProductEditor` (read that
 * header; this one only notes the differences).
 *
 *  - ZONE: one zone per forecast (from `useStaffZones`, "add a zone first" when none).
 *  - CURRENT CONDITIONS and 1..14 PERIODS: numbers are held as text while typing; a period is a
 *    single temperature or a high / low pair; the condition code is picked with icon + text
 *    (`ConditionPicker`). Observed time is scenario time with the scenario / wall pair.
 *  - DISCUSSION and an optional UNCERTAINTY NOTE (WX-003), plain text. Nothing ties this issuance
 *    to the zone's earlier one: a later forecast may say something different, and that is allowed.
 *  - CLONE. "Start from the current forecast" reads the zone's published forecast (the site read,
 *    story 03) and copies its conditions, periods, discussion and note into the form as the
 *    starting point of the next issuance (observed time is set to scenario now). It asks before
 *    replacing anything already typed.
 *  - IMAGERY (WX-013): one radar / cone / snowfall image or video, alt text required.
 *  - A side LIVE PREVIEW renders the site's own `CurrentConditions` + `ForecastPeriods` in the
 *    Weather Desk skin (participant world) inside the staff `PreviewFrame`.
 * Field mapping: headline -> draft.headline (verbatim); imagery -> draft.heroMediaId + media[];
 * everything else -> draft.payload (story 01's `forecast` keys). Narrative `bodyHtml` is unused.
 */

import { useState, type KeyboardEvent } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faCircleExclamation,
  faClone,
  faEye,
  faEyeSlash,
  faPlus,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { CobraTextField } from '@/theme/styledComponents'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { instantToZonedLocal } from '@/features/controller/content/zonedTime'
import type { ContentKindEditorProps } from '@/features/controller/content'
import { WEATHER_LIMITS } from '@/features/weather/contract'
import { ForecastPreview } from '../components/preview'
import { WEATHER_DESK_SKIN_KEY } from '../skin/weatherDeskTokens'
import { fetchWeatherSite } from '../services/weatherSiteService'
import { useStaffZones } from './hooks/useStaffZones'
import { useStartingZone } from './hooks/useStartingZone'
import { ConditionPicker } from './components/ConditionPicker'
import { ProblemText, ReadinessSummary, ServerValidation } from './components/FieldProblem'
import { ImageryField } from './components/ImageryField'
import { NativeSelect } from './components/NativeSelect'
import { PreviewFrame } from './components/PreviewFrame'
import { ScenarioTimeField } from './components/ScenarioTimeField'
import { CHANNEL_OFF_HINT, ZoneSelect } from './components/ZonePicker'
import {
  BLANK_PERIOD,
  formFromSite,
  readForecastForm,
  validateForecast,
  writeForecastPayload,
  type CurrentForm,
  type ForecastForm,
  type PeriodForm,
} from './model/forecastModel'
import { zoneSlugsOf } from './model/lookups'
import { PLAIN_TEXT_HINT, cleanBlock, cleanLine, codePoints, measured, units } from './model/text'

const FALLBACK_OUTLET = { slug: 'weather-desk', skinKey: WEATHER_DESK_SKIN_KEY, skinOverrides: null } as const

type CloneState = 'idle' | 'confirm' | 'loading' | 'empty' | 'unreachable' | 'failed'

interface TextExtra {
  readonly numeric?: boolean
  readonly helper?: string
  readonly testId: string
  readonly multiline?: boolean
}

function isBlankForm(form: ForecastForm): boolean {
  const current = Object.entries(form.current).some(([key, value]) => key !== 'observedLocal' && value !== '')
  const blank = JSON.stringify(BLANK_PERIOD)
  const periods = form.periods.some(period => JSON.stringify(period) !== blank)
  return !(current || periods || form.discussion !== '' || form.uncertaintyNote !== '')
}

function ForecastEditorForm(props: ContentKindEditorProps) {
  const { draft, item, outlet, onChange, readOnly, validation } = props
  const { timeZone } = useExerciseContext()
  const zones = useStaffZones({ freshOnMount: props.newDraftStart !== undefined })
  const [form, setForm] = useState<ForecastForm>(() => readForecastForm(draft.payload, timeZone))
  const [storedZones] = useState<readonly string[]>(() => (form.zoneSlug === '' ? [] : [form.zoneSlug]))
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const [previewOn, setPreviewOn] = useState(true)
  const [clone, setClone] = useState<CloneState>('idle')

  const listedSlugs = zoneSlugsOf(zones)
  const problems = validateForecast(draft, {
    knownZoneSlugs: listedSlugs === undefined ? undefined : [...listedSlugs, ...storedZones],
  })
  const touch = (field: string) => () => setTouched(previous => (
    previous.has(field) ? previous : new Set(previous).add(field)
  ))
  const error = (field: string): string | null =>
    touched.has(field) ? problems.find(problem => problem.field === field)?.message ?? null : null

  const commit = (next: ForecastForm, extra: Parameters<typeof onChange>[0] = {}) => {
    if (readOnly) return
    setForm(next)
    onChange({ ...extra, payload: writeForecastPayload(next, timeZone) })
  }
  const setCurrent = (patch: Partial<CurrentForm>) => {
    commit({ ...form, current: { ...form.current, ...patch } })
  }
  const setPeriod = (index: number, patch: Partial<PeriodForm>) => {
    const periods = form.periods.map((period, at) => (
      at === index ? { ...period, ...patch } : period
    ))
    commit({ ...form, periods })
  }

  const zoneName = zones.zones?.find(zone => zone.slug === form.zoneSlug)?.name ?? form.zoneSlug

  const nameOf = (slug: string) => zones.zones?.find(zone => zone.slug === slug)?.name
  const generatedHeadline = (name: string) => `Forecast for ${name}`
  // Link drafts only: the exact line generated with the link's zone, while it still follows the
  // zone. `null` everywhere else, and for good once the controller has edited the headline.
  const [followedLine, setFollowedLine] = useState<string | null>(null)
  /** A blank headline gets a plain starting line; any other headline is left alone. */
  const headlineFor = (name: string | undefined) => (
    draft.headline.trim() === '' && name !== undefined ? { headline: generatedHeadline(name) } : {}
  )
  const setZone = (slug: string) => {
    if (readOnly) return
    // The controller's own choice ends the link's request.
    props.newDraftStart?.settle()
    const name = nameOf(slug)
    let extra = headlineFor(name)
    // Clearing the zone (no name) keeps both the headline and the followed line.
    if (name !== undefined && draft.headline === followedLine) {
      extra = { headline: generatedHeadline(name) }
      setFollowedLine(extra.headline)
    }
    commit({ ...form, zoneSlug: slug }, extra)
  }
  useStartingZone(props.newDraftStart, zones, readOnly, zone => {
    if (form.zoneSlug !== '') return undefined
    const next: ForecastForm = { ...form, zoneSlug: zone.slug }
    setForm(next)
    const extra = headlineFor(zone.name)
    setFollowedLine(extra.headline ?? null)
    return { ...extra, payload: writeForecastPayload(next, timeZone) }
  })

  const doClone = async () => {
    setClone('loading')
    try {
      const result = await fetchWeatherSite(form.zoneSlug)
      if (result.status !== 'found') {
        setClone('unreachable')
        return
      }
      if (result.data.forecast === null) {
        setClone('empty')
        return
      }
      const { conditions, forecast } = result.data
      commit(formFromSite(
        form.zoneSlug,
        conditions,
        forecast.periods,
        forecast.discussion,
        forecast.uncertaintyNote,
        instantToZonedLocal(scenarioNow(), timeZone),
      ))
      setClone('idle')
    } catch {
      setClone('failed')
    }
  }

  const startClone = () => {
    if (isBlankForm(form)) void doClone()
    else setClone('confirm')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey && event.shiftKey && event.code === 'KeyP') {
      event.preventDefault()
      setPreviewOn(on => !on)
    }
  }

  const textField = (
    label: string,
    field: string,
    value: string,
    set: (value: string) => void,
    extra: TextExtra = { testId: field },
  ) => {
    const message = error(field)
    return (
      <CobraTextField
        size="small"
        fullWidth
        required
        multiline={extra.multiline}
        minRows={extra.multiline ? 2 : undefined}
        label={label}
        value={value}
        error={message !== null}
        helperText={message ? <ProblemText message={message} /> : extra.helper}
        onChange={event => set(extra.numeric ? event.target.value.replace(/[^\d.-]/g, '') : extra.multiline ? cleanBlock(event.target.value) : cleanLine(event.target.value))}
        onBlur={touch(field)}
        slotProps={{ htmlInput: { readOnly, inputMode: extra.numeric ? 'numeric' : undefined, 'data-testid': extra.testId } }}
      />
    )
  }

  const current = form.current
  const preview = (
    <ForecastPreview
      outlet={outlet ?? FALLBACK_OUTLET}
      zoneName={zoneName === '' ? 'this zone' : zoneName}
      payload={draft.payload}
      issuedScenarioTime={scenarioNow().toISOString()}
    />
  )

  return (
    <Box data-testid="forecast-editor" onKeyDown={onKeyDown} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <ServerValidation messages={validation.messages} subject="forecast" testId="forecast-validation" />
      <ReadinessSummary problems={problems} testId="forecast-readiness" />

      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: 'text.secondary' }}>
        <ContentButton
          label={previewOn ? 'Hide preview' : 'Show preview'}
          icon={previewOn ? faEyeSlash : faEye}
          pressed={previewOn}
          testId="forecast-preview-toggle"
          onClick={() => setPreviewOn(on => !on)}
        />
        <span data-testid="forecast-shortcut-hints">
          <Box component="kbd" sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 }}>Alt+Shift+P</Box>
          {' '}preview, <Box component="kbd" sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', px: 0.75 }}>Tab</Box>
          {' '}next field
        </span>
      </Box>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: previewOn ? 'minmax(0, 1.1fr) minmax(300px, 1fr)' : '1fr' }, gap: 2, alignItems: 'start' }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
          <ZoneSelect zones={zones} value={form.zoneSlug} readOnly={readOnly} error={error('zone')} onChange={setZone} onBlur={touch('zone')} />

          <CobraTextField
            size="small"
            fullWidth
            required
            label="Headline"
            value={draft.headline}
            error={error('headline') !== null}
            helperText={error('headline')
              ? <ProblemText message={error('headline') ?? ''} />
              : `${codePoints(draft.headline.trim())} of ${WEATHER_LIMITS.headlineMaxLength}. Stored and shown exactly as typed.`}
            onChange={event => {
              if (event.target.value !== followedLine) setFollowedLine(null)
              commit(form, { headline: event.target.value })
            }}
            onBlur={touch('headline')}
            slotProps={{ htmlInput: { readOnly, 'data-testid': 'forecast-headline' } }}
          />

          {!readOnly ? (
            <Box data-testid="forecast-clone" sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
              <ContentButton
                label="Start from the current forecast"
                icon={faClone}
                testId="forecast-clone-button"
                disabled={form.zoneSlug === '' || clone === 'loading'}
                title={form.zoneSlug === '' ? 'Choose a zone first.' : undefined}
                onClick={startClone}
              />
              {clone === 'confirm' ? (
                <Box role="alert" data-testid="forecast-clone-confirm" sx={{ display: 'inline-flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
                  Replace what you have typed with the zone&apos;s current forecast?
                  <ContentButton label="Replace" kind="primary" testId="forecast-clone-replace" onClick={() => void doClone()} />
                  <ContentButton label="Keep mine" testId="forecast-clone-keep" onClick={() => setClone('idle')} />
                </Box>
              ) : null}
              <Box role="status" aria-live="polite" data-testid="forecast-clone-status" sx={{ fontSize: 13 }}>
                {clone === 'loading' ? 'Reading the current forecast' : ''}
                {clone === 'empty' ? 'This zone has no published forecast to start from.' : ''}
                {clone === 'unreachable' ? CHANNEL_OFF_HINT : ''}
                {clone === 'failed' ? (
                  <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                    <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                    The current forecast could not be read. Try again.
                  </Box>
                ) : ''}
              </Box>
            </Box>
          ) : null}

          <Box
            component="fieldset"
            data-testid="forecast-current"
            sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.5, m: 0, display: 'flex', flexDirection: 'column', gap: 1.25, minWidth: 0 }}
          >
            <Box component="legend" sx={{ fontSize: 14, fontWeight: 700, px: 0.5 }}>Current conditions</Box>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 1.25 }}>
              {textField('Temperature (F)', 'current.tempF', current.tempF, value => setCurrent({ tempF: value }), { numeric: true, testId: 'current-temp' })}
              {textField('Wind speed (mph)', 'current.windMph', current.windMph, value => setCurrent({ windMph: value }), { numeric: true, testId: 'current-wind-mph' })}
              {textField('Wind direction', 'current.windDir', current.windDir, value => setCurrent({ windDir: value }), { testId: 'current-wind-dir' })}
              {textField('Humidity (%)', 'current.humidityPct', current.humidityPct, value => setCurrent({ humidityPct: value }), { numeric: true, testId: 'current-humidity' })}
            </Box>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 1.25 }}>
              {textField('Conditions in words', 'current.condition', current.condition, value => setCurrent({ condition: value }), { testId: 'current-condition' })}
              <ConditionPicker
                label="Condition icon"
                value={current.conditionCode}
                readOnly={readOnly}
                error={error('current.conditionCode')}
                testId="current-condition-code"
                onChange={code => setCurrent({ conditionCode: code })}
                onBlur={touch('current.conditionCode')}
              />
            </Box>
            <ScenarioTimeField
              label="Observed"
              value={current.observedLocal}
              timeZone={timeZone}
              readOnly={readOnly}
              error={error('current.observed')}
              testId="current-observed"
              onChange={local => setCurrent({ observedLocal: local })}
              onBlur={touch('current.observed')}
            />
          </Box>

          <Box component="section" aria-label="Forecast periods" data-testid="forecast-periods" sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
            <Box sx={{ fontSize: 14, fontWeight: 700 }}>
              Periods ({form.periods.length} of up to {WEATHER_LIMITS.maxPeriods})
            </Box>
            {error('periods') ? <Box role="alert" sx={{ fontSize: 12 }}><ProblemText message={error('periods') ?? ''} /></Box> : null}
            {form.periods.map((period, index) => {
              const n = index + 1
              const at = (key: string) => `periods.${index}.${key}`
              return (
                <Box
                  key={index}
                  component="fieldset"
                  data-testid="forecast-period"
                  sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.5, m: 0, display: 'flex', flexDirection: 'column', gap: 1.25, minWidth: 0 }}
                >
                  <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, px: 0.5 }}>Period {n}</Box>
                  <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 1.25 }}>
                    {textField(`Period ${n} label`, at('label'), period.label, value => setPeriod(index, { label: value }), { testId: `period-${n}-label`, helper: 'e.g. Tonight' })}
                    <NativeSelect
                      label={`Period ${n} temperature`}
                      value={period.mode}
                      options={[{ value: 'single', label: 'Single temperature' }, { value: 'range', label: 'High and low' }]}
                      disabled={readOnly}
                      onChange={value => setPeriod(index, { mode: value === 'range' ? 'range' : 'single' })}
                      testId={`period-${n}-mode`}
                    />
                    {period.mode === 'single'
                      ? textField(`Period ${n} temperature (F)`, at('temp'), period.temp, value => setPeriod(index, { temp: value }), { numeric: true, testId: `period-${n}-temp` })
                      : (
                        <>
                          {textField(`Period ${n} high (F)`, at('temp'), period.hi, value => setPeriod(index, { hi: value }), { numeric: true, testId: `period-${n}-hi` })}
                          {textField(`Period ${n} low (F)`, at('temp'), period.lo, value => setPeriod(index, { lo: value }), { numeric: true, testId: `period-${n}-lo` })}
                        </>
                      )}
                    {textField(`Period ${n} precipitation (%)`, at('precipPct'), period.precipPct, value => setPeriod(index, { precipPct: value }), { numeric: true, testId: `period-${n}-precip` })}
                  </Box>
                  <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 1.25 }}>
                    {textField(`Period ${n} conditions in words`, at('condition'), period.condition, value => setPeriod(index, { condition: value }), { testId: `period-${n}-condition` })}
                    <ConditionPicker
                      label={`Period ${n} condition icon`}
                      value={period.conditionCode}
                      readOnly={readOnly}
                      error={error(at('conditionCode'))}
                      testId={`period-${n}-code`}
                      onChange={code => setPeriod(index, { conditionCode: code })}
                      onBlur={touch(at('conditionCode'))}
                    />
                    {textField(`Period ${n} wind`, at('windText'), period.windText, value => setPeriod(index, { windText: value }), { testId: `period-${n}-wind`, helper: 'e.g. SW 10 to 15 mph' })}
                  </Box>
                  {textField(`Period ${n} detail`, at('detail'), period.detail, value => setPeriod(index, { detail: value }), { multiline: true, testId: `period-${n}-detail`, helper: `${PLAIN_TEXT_HINT}` })}
                  {!readOnly && form.periods.length > 1 ? (
                    <Box>
                      <ContentButton
                        label="Remove period"
                        ariaLabel={`Remove period ${n}`}
                        icon={faTrash}
                        testId={`period-${n}-remove`}
                        onClick={() => commit({
                          ...form,
                          periods: form.periods.filter((_, other) => other !== index),
                        })}
                      />
                    </Box>
                  ) : null}
                </Box>
              )
            })}
            {!readOnly ? (
              <Box>
                <ContentButton
                  label="Add period"
                  icon={faPlus}
                  testId="forecast-add-period"
                  disabled={form.periods.length >= WEATHER_LIMITS.maxPeriods}
                  title={form.periods.length >= WEATHER_LIMITS.maxPeriods ? `A forecast has at most ${WEATHER_LIMITS.maxPeriods} periods.` : undefined}
                  onClick={() => commit({ ...form, periods: [...form.periods, BLANK_PERIOD] })}
                />
              </Box>
            ) : null}
          </Box>

          <CobraTextField
            size="small"
            fullWidth
            multiline
            minRows={3}
            label="Discussion"
            value={form.discussion}
            error={error('discussion') !== null}
            helperText={error('discussion')
              ? <ProblemText message={error('discussion') ?? ''} />
              : `${units(measured(form.discussion))} of ${WEATHER_LIMITS.discussionMaxLength}. ${PLAIN_TEXT_HINT}`}
            onChange={event => commit({ ...form, discussion: cleanBlock(event.target.value) })}
            onBlur={touch('discussion')}
            slotProps={{ htmlInput: { readOnly, 'data-testid': 'forecast-discussion' } }}
          />
          <CobraTextField
            size="small"
            fullWidth
            multiline
            minRows={2}
            label="Uncertainty note (optional)"
            value={form.uncertaintyNote}
            error={error('uncertaintyNote') !== null}
            helperText={error('uncertaintyNote')
              ? <ProblemText message={error('uncertaintyNote') ?? ''} />
              : `${units(measured(form.uncertaintyNote))} of ${WEATHER_LIMITS.uncertaintyNoteMaxLength}. Say what could change this outlook. ${PLAIN_TEXT_HINT}`}
            onChange={event => commit({ ...form, uncertaintyNote: cleanBlock(event.target.value) })}
            onBlur={touch('uncertaintyNote')}
            slotProps={{ htmlInput: { readOnly, 'data-testid': 'forecast-uncertainty' } }}
          />

          <ImageryField
            draft={draft}
            item={item}
            readOnly={readOnly}
            legend="Imagery (radar, cone or snowfall graphic)"
            testId="forecast-imagery"
            onChange={patch => onChange(patch)}
          />
        </Box>

        {previewOn ? (
          <Box sx={{ position: { lg: 'sticky' }, top: 8, minWidth: 0 }}>
            <PreviewFrame testId="forecast-preview">{preview}</PreviewFrame>
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}

/** The registered component: the form, mounted per `draftEpoch`. */
export function ForecastEditor(props: ContentKindEditorProps) {
  return <ForecastEditorForm key={props.draftEpoch} {...props} />
}
