/**
 * features/weather/staff/zones/ZoneAdminPanel.tsx
 * ---------------------------------------------------------------------------
 * THE WEATHER ZONE ADMIN (weather-source story 13, WX-004). STAFF world: COBRA controls
 * (`ContentButton`, `CobraTextField`), FontAwesome icons, MUI 9 `sx`-only. Mounted by
 * `WeatherZoneAdminRoute` (registry entry `weather-zones`, `/staff/weather-zones`) and, inside the
 * controller console, by `ZoneAdminDialog` (opened from the editors' "add a zone first" prompt).
 *
 * What it does: lists the exercise's zones in display order (name, slug, kind, default marker as
 * icon AND text), and for a CONTROLLER adds, edits, reorders (Move up / Move down buttons, never
 * drag), makes a zone the default and deletes. A read-only role sees the list only (the controls
 * are absent, not disabled; the server is the authority, this mirrors it).
 *
 * Feedback: every outcome is spoken (polite `role="status"` for success, `role="alert"` for a
 * problem). A stale-version 409 says someone else changed the zone and offers "Reload zones".
 * Delete is one explicit confirmation (`ZoneDeleteDialog`) that refuses while a product is in
 * force in the zone. Nothing here sends an exercise id; writes invalidate the weather read root
 * so the editors' picker updates.
 *
 * KEYBOARD FOCUS. A button is never disabled just because a save is running (that would drop focus
 * to the page): the handlers ignore a press while busy instead. Only the first row's "Move up" and
 * the last row's "Move down" are disabled, and a move sends focus to the same zone's button, or
 * the opposite direction when the zone is now at an end. After a delete, focus goes to the next
 * row's Edit button (the previous row's if it was last), or to the heading when none is left.
 * The first refetch after an action consumes the target (even when the list came back identical),
 * so it can never fire on a later one.
 */

import { useEffect, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowDown,
  faArrowUp,
  faCircleExclamation,
  faMapLocationDot,
  faPenToSquare,
  faPlus,
  faRotateRight,
  faStar,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import {
  CHANNEL_CONTENT_WRITERS,
  useCanWriteChannelContent,
} from '@/features/controller/access/useCanControl'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { ZoneDeleteDialog } from './ZoneDeleteDialog'
import { ZoneFormDialog } from './ZoneFormDialog'
import { ZoneAdminError } from './zoneAdminService'
import { useZoneAdmin, useZoneAdminList } from './useZoneAdmin'
import { ZONE_KIND_LABELS, moved, type WeatherZoneStaff } from './zoneAdminTypes'

export const ZONE_ADMIN_EMPTY =
  'There are no weather zones yet. Weather products and forecasts need at least one zone, '
  + 'so add one before you author weather.'

const REORDER_PARTIAL =
  ' Some zones may have moved: the order can show by name until your next move.'

type Dialog =
  | { kind: 'form'; zone: WeatherZoneStaff | null }
  | { kind: 'delete'; zone: WeatherZoneStaff }
  | null

/** Where focus goes once the list has re-rendered: a zone's button, or the heading. */
type FocusTarget = { slug: string; action: 'up' | 'down' | 'edit' } | { heading: true }

export function ZoneAdminPanel() {
  const canMutate = useCanWriteChannelContent()
  const list = useZoneAdminList()
  const admin = useZoneAdmin()
  const root = useRef<HTMLElement | null>(null)
  const focusAfter = useRef<FocusTarget | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [announce, setAnnounce] = useState('')
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null)
  const [deleteErrors, setDeleteErrors] = useState<readonly string[]>([])
  const [deleting, setDeleting] = useState(false)

  const zones = list.data?.zones ?? []

  // Move focus after the new list (and any closing dialog) has rendered. `dataUpdatedAt` and
  // `errorUpdatedAt` are dependencies so a refetch that returns an IDENTICAL list (same data
  // reference) still runs this
  // and consumes the armed target: it can never stay armed for a later, unrelated refetch.
  useEffect(() => {
    const target = focusAfter.current
    // A failed refetch leaves no new list to focus into: drop the target so it cannot fire later.
    if (target && list.isError) {
      focusAfter.current = null
      return
    }
    if (!target || dialog !== null || !root.current) return
    focusAfter.current = null
    if ('heading' in target) {
      root.current.querySelector<HTMLElement>('h1')?.focus()
      return
    }
    const find = (action: string) =>
      root.current?.querySelector<HTMLButtonElement>(`[data-testid="zone-${action}-${target.slug}"]`)
    const wanted = find(target.action)
    const opposite = target.action === 'up' ? find('down') : target.action === 'down' ? find('up') : null
    const button = wanted && !wanted.disabled ? wanted : opposite && !opposite.disabled ? opposite : find('edit')
    button?.focus()
  }, [list.data, list.dataUpdatedAt, list.errorUpdatedAt, list.isError, dialog])

  const fail = (error: unknown, suffix = ''): void => {
    const failure = error instanceof ZoneAdminError ? error : null
    setAnnounce('')
    setProblem({
      message: (failure?.message ?? 'The change could not be saved. Try again.') + suffix,
      conflict: failure?.kind === 'conflict' || failure?.kind === 'not-found',
    })
  }

  const act = async (work: () => Promise<void>, done: string, suffix = ''): Promise<void> => {
    if (admin.busy) return
    setProblem(null)
    try {
      await work()
      setAnnounce(done)
    } catch (error) {
      focusAfter.current = null
      fail(error, suffix)
    }
  }

  const move = (index: number, delta: -1 | 1): void => {
    const zone = zones[index]
    if (!zone || admin.busy) return
    const next = moved(zones, index, delta)
    const position = next.indexOf(zone) + 1
    focusAfter.current = { slug: zone.slug, action: delta === -1 ? 'up' : 'down' }
    void act(
      () => admin.reorder(next),
      `Moved ${zone.name} to position ${position} of ${zones.length}.`,
      REORDER_PARTIAL,
    )
  }

  const confirmDelete = async (zone: WeatherZoneStaff): Promise<void> => {
    if (admin.busy) return
    const index = zones.findIndex(entry => entry.id === zone.id)
    const neighbour = zones[index + 1] ?? zones[index - 1]
    setDeleting(true)
    setDeleteErrors([])
    try {
      await admin.remove(zone)
      focusAfter.current = neighbour ? { slug: neighbour.slug, action: 'edit' } : { heading: true }
      setDialog(null)
      setProblem(null)
      setAnnounce(`Deleted ${zone.name}.`)
    } catch (error) {
      const failure = error instanceof ZoneAdminError ? error : null
      // Stale version or already gone: the list is out of date, so reload. Anything else (the
      // server's "products are in force" refusal) stays in the dialog, with its own words.
      if (failure?.kind === 'conflict' || failure?.kind === 'not-found') {
        setDialog(null)
        fail(error)
      } else {
        setDeleteErrors([failure?.message ?? 'The zone could not be deleted.'])
      }
    } finally {
      setDeleting(false)
    }
  }

  const rowGap = { display: 'flex', gap: 0.75, flexWrap: 'wrap' } as const

  return (
    <Box
      component="section"
      ref={root}
      aria-label="Weather zones"
      data-testid="zone-admin"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, fontSize: 14 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Box component="h1" tabIndex={-1} sx={{ m: 0, fontSize: 16, fontWeight: 700, flex: 1 }}>
          Weather zones
        </Box>
        {canMutate ? (
          <ContentButton
            label="Add zone"
            icon={faPlus}
            kind="primary"
            testId="zone-add"
            onClick={() => setDialog({ kind: 'form', zone: null })}
          />
        ) : null}
      </Box>
      {!canMutate ? (
        <Box data-testid="zone-admin-readonly" sx={{ fontSize: 13, color: 'text.secondary' }}>
          {`View only. ${CHANNEL_CONTENT_WRITERS}`}
        </Box>
      ) : null}

      <Box role="status" aria-live="polite" data-testid="zone-admin-status" sx={{ fontSize: 13 }}>
        {announce}
      </Box>
      {problem ? (
        <Box
          role="alert"
          data-testid="zone-admin-problem"
          sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}
        >
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          <span>Problem: {problem.message}</span>
          {problem.conflict ? (
            <ContentButton
              label="Reload zones"
              icon={faRotateRight}
              testId="zone-reload"
              onClick={() => {
                setProblem(null)
                void list.refetch()
              }}
            />
          ) : null}
        </Box>
      ) : null}

      {list.isPending ? <Box role="status">Loading zones</Box> : null}
      {list.isError ? (
        <Box role="alert" sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          The zones could not be loaded.
          <ContentButton label="Retry" icon={faRotateRight} onClick={() => void list.refetch()} />
        </Box>
      ) : null}

      {list.data && zones.length === 0 ? (
        <Box data-testid="zone-admin-empty" sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faMapLocationDot} aria-hidden="true" />
          {ZONE_ADMIN_EMPTY}
        </Box>
      ) : null}

      {zones.length > 0 ? (
        <Box
          component="ol"
          aria-label="Zones in display order"
          sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}
        >
          {zones.map((zone, index) => (
            <Box
              component="li"
              key={zone.id}
              data-testid={`zone-row-${zone.slug}`}
              sx={{
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: '4px',
                p: 1.25,
                display: 'flex',
                gap: 1.5,
                alignItems: 'center',
                flexWrap: 'wrap',
              }}
            >
              <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>{zone.name}</strong>
                  {zone.isDefault ? (
                    <Box
                      component="span"
                      data-testid={`zone-default-${zone.slug}`}
                      sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 12, fontWeight: 700 }}
                    >
                      <FontAwesomeIcon icon={faStar} aria-hidden="true" />
                      Default zone
                    </Box>
                  ) : null}
                </Box>
                <Box sx={{ fontSize: 12, color: 'text.secondary' }}>
                  Kind: {ZONE_KIND_LABELS[zone.kind]}. Slug: <code>{zone.slug}</code>.
                  {' '}Position {index + 1} of {zones.length}.
                </Box>
                {zone.description
                  ? <Box sx={{ fontSize: 12, mt: 0.25 }}>{zone.description}</Box>
                  : null}
              </Box>
              {canMutate ? (
                <Box role="group" aria-label={`Actions for ${zone.name}`} sx={rowGap}>
                  <ContentButton
                    label="Move up"
                    ariaLabel={`Move up, ${zone.name}`}
                    icon={faArrowUp}
                    disabled={index === 0}
                    testId={`zone-up-${zone.slug}`}
                    onClick={() => move(index, -1)}
                  />
                  <ContentButton
                    label="Move down"
                    ariaLabel={`Move down, ${zone.name}`}
                    icon={faArrowDown}
                    disabled={index === zones.length - 1}
                    testId={`zone-down-${zone.slug}`}
                    onClick={() => move(index, 1)}
                  />
                  <ContentButton
                    label="Edit"
                    ariaLabel={`Edit, ${zone.name}`}
                    icon={faPenToSquare}
                    testId={`zone-edit-${zone.slug}`}
                    onClick={() => !admin.busy && setDialog({ kind: 'form', zone })}
                  />
                  {!zone.isDefault ? (
                    <ContentButton
                      label="Make default"
                      ariaLabel={`Make default, ${zone.name}`}
                      icon={faStar}
                      testId={`zone-default-btn-${zone.slug}`}
                      onClick={() => {
                        focusAfter.current = { slug: zone.slug, action: 'edit' }
                        void act(() => admin.makeDefault(zone), `${zone.name} is now the default zone.`)
                      }}
                    />
                  ) : null}
                  <ContentButton
                    label="Delete"
                    ariaLabel={`Delete, ${zone.name}`}
                    icon={faTrash}
                    kind="danger"
                    testId={`zone-delete-${zone.slug}`}
                    onClick={() => {
                      if (admin.busy) return
                      setDeleteErrors([])
                      setDialog({ kind: 'delete', zone })
                    }}
                  />
                </Box>
              ) : null}
            </Box>
          ))}
        </Box>
      ) : null}

      {dialog?.kind === 'form' ? (
        <ZoneFormDialog
          zone={dialog.zone}
          onClose={() => setDialog(null)}
          onConflict={message => {
            setDialog(null)
            fail(new ZoneAdminError('conflict', message))
          }}
          onSubmit={async values => {
            const edited = dialog.zone
            const name = values.name.trim()
            const description = values.description.trim() === '' ? null : values.description.trim()
            if (edited) {
              await admin.edit(edited, { name, kind: values.kind, description })
            } else {
              await admin.create({ slug: values.slug.trim(), name, kind: values.kind, description })
            }
            setProblem(null)
            setAnnounce(edited ? `Saved ${name}.` : `Added ${name}.`)
            setDialog(null)
          }}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <ZoneDeleteDialog
          zone={dialog.zone}
          zoneCount={zones.length}
          busy={deleting}
          errors={deleteErrors}
          onConfirm={() => void confirmDelete(dialog.zone)}
          onCancel={() => setDialog(null)}
        />
      ) : null}
    </Box>
  )
}
