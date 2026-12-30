/**
 * features/controller/components/PersonaPicker.tsx
 * ---------------------------------------------------------------------------
 * The searchable, keyboard-first persona picker (feature: persona-operation,
 * story 02 "Fast persona switching"; CTL-002, D5-004/015/017/018; see
 * docs/features/persona-operation/02-fast-persona-switching.md).
 *
 * Per D5-017/018, "Personas" is a single toolstrip tool that opens the ⌘K
 * picker directly — there is no separate roster/"Cast" surface. This
 * component IS that picker's content, built standalone so the Wave-1
 * integration step can dock it into `console-shell/01`'s ⌘K
 * palette/persona-dock host PERSONAS section without this file importing
 * that host or the composer (parallel-build contract — this story does not
 * import `CommandPalette.tsx` / `personaDockHost.*`).
 *
 * ## Data source (COR-001 — exercise-scoped only)
 * Defaults to `useStaffPersonas()` (`@/features/personas`) — the shipped,
 * exercise-scoped STAFF read seam. NEVER `SEEDED_PERSONAS`/`personaById`
 * (those are mock-fixture-only exports that fail open on a shipped path), and
 * never the participant `usePersonas()`: this picker filters on
 * `personaType`, which exists ONLY on the staff projection
 * (`StaffPersona`, SOC-052/D1-008). If that read ever reaches the endpoint
 * without a live staff session it FAILS CLOSED (`resolveStaffPersonas`
 * throws) rather than handing back personas with an `undefined` archetype —
 * which would silently show every persona under "all" and render an
 * unlabeled category chip. The optional `personas` prop exists so the picker
 * is testable in isolation and so a host that already resolved the exercise's
 * cast (e.g. to share one fetch across several dock sections) can hand it a
 * list directly — it never substitutes a different, non-exercise-scoped
 * source, and it is typed `StaffPersona[]` so a participant-shaped list
 * cannot be passed in.
 *
 * When that default read FAILS, the list renders an explicit, icon-and-text
 * error row (`persona-picker-error`, `role="alert"` — never color-alone,
 * NFR-001) instead of the "No personas match this search" empty state: a
 * failed staff read must not be indistinguishable from a search that matched
 * nothing.
 *
 * ## Keyboard flow (CTL-002 "<10s reply", NFR-001)
 * Type-to-filter by `displayName`/`handle`/`personaType` (via the search
 * input and the persona-type filter chips), ↑/↓ to move the highlighted row,
 * Enter to select — no pointer required. The full ⌘K → type name → Enter →
 * composer flow this component supports lives one step up (the palette host
 * opens this component and, once `onSelect` fires, would typically hand off
 * to the composer — that hand-off is the integration step's wiring, not this
 * file's job).
 *
 * ## Recents + pinned favorites (AC2)
 * Sourced from `useActivePersona()` (`../hooks/useActivePersona`) — the
 * shared state this story also owns. When the search box is empty and no
 * type filter is active, the list groups into PINNED / RECENT / ALL sections
 * (in that order) so a controller's most-likely next persona is closest to
 * hand; typing a query collapses straight to a flat, ranked RESULTS section.
 * Arrow-key navigation always moves through one flattened, visible order
 * regardless of which sections are showing.
 *
 * ## Selecting a persona
 * `selectPersona()` (from `useActivePersona()`) is called first, so the
 * shared active-persona state updates immediately — this is what lets the
 * sibling composer (persona-operation/01) and persona-context panel
 * (persona-operation/03) stories pick up the new persona without importing
 * this component. The optional `onSelect` prop fires AFTER that, purely so a
 * host (the ⌘K palette) can react to the selection itself (e.g. closing the
 * overlay) without this component needing to know anything about the host.
 *
 * ## Exercise switch (demo-feedback 24, #542; #450 F-1)
 * The console does not remount when the controller switches exercise (the
 * scope commits in place), so this picker stays mounted across a switch. Its
 * default list comes from `useStaffPersonas()`, which is keyed by the active
 * exercise: the previous exercise's personas disappear in the render the scope
 * changes and the new exercise's list replaces them without a reload. On top of
 * that the picker itself:
 *  - only treats the shared `activePersona` as SELECTED (the ACTIVE badge) while
 *    that exact persona - same id AND same exercise - is in the list it is
 *    showing. A persona selected in the exercise just left is therefore never
 *    presented as the current selection under the new one, even though the
 *    route-level `ActivePersonaProvider` (not owned here) still remembers it;
 *  - resets its keyboard highlight to the top of the new list, so Enter can
 *    never act on a row position carried over from the old one;
 *  - shows a "Loading personas…" status row (`persona-picker-loading`) while
 *    the new list loads, never the "No personas match" empty state.
 *
 * World: staff (COBRA console) — `@/theme/styledComponents` (CobraTextField)
 * + FontAwesome only; never participant-surface chrome (XC-002). This
 * component never touches a post or the participant-visible feed — it is
 * pure staff-side selection state.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { Box, Stack, Typography } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBriefcase,
  faBuilding,
  faCloudSun,
  faMagnifyingGlass,
  faNewspaper,
  faSpinner,
  faThumbtack,
  faTriangleExclamation,
  faUser,
  faUserTie,
} from '@fortawesome/free-solid-svg-icons'
import { useStaffPersonas, type Persona, type PersonaType, type StaffPersona } from '@/features/personas'
// Direct leaf import (not the '@/features/social' barrel) so the staff picker
// doesn't transitively load the whole participant social feature (postService,
// Feed, Composer…) just for the seal SVG — and so a test that partially mocks
// `@/features/personas` isn't broken by the barrel eager-loading postService.
import { VerifiedMark } from '@/features/social/components/VerifiedMark'
import { CobraTextField } from '@/theme/styledComponents'
import { useActivePersona } from '../hooks/useActivePersona'
import { COARSE_GAP_SX, COARSE_TALL_SX, COARSE_TARGET_SX } from '../consoleTouch'

interface PersonaTypeFilterOption {
  value: PersonaType
  label: string
  icon: IconDefinition
}

/** Type-filter chip config, in the fixed display order the chips render. */
const PERSONA_TYPE_FILTERS: readonly PersonaTypeFilterOption[] = [
  { value: 'agency', label: 'Agency', icon: faBuilding },
  { value: 'news-outlet', label: 'News', icon: faNewspaper },
  { value: 'weather-scientific', label: 'Weather/Sci', icon: faCloudSun },
  { value: 'citizen', label: 'Citizen', icon: faUser },
  { value: 'influencer', label: 'Influencer', icon: faUserTie },
  { value: 'business', label: 'Business', icon: faBriefcase },
  { value: 'bad-actor', label: 'Bad actor', icon: faTriangleExclamation },
]

/** The "no type filter applied" sentinel — distinct from any real `PersonaType`. */
type TypeFilter = PersonaType | 'all'

// `matchesQuery` reads only the fields COMMON to both worlds, so it is typed
// against the narrower `Persona` (a `StaffPersona` is assignable to it) —
// declaring the field you need, not the widest shape you happen to hold.

interface PickerRow {
  persona: StaffPersona
  pinned: boolean
}

interface PickerSection {
  key: string
  label: string
  rows: PickerRow[]
}

function matchesQuery(persona: Persona, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true
  return (
    persona.displayName.toLowerCase().includes(normalizedQuery) ||
    persona.handle.toLowerCase().includes(normalizedQuery)
  )
}

export interface PersonaPickerProps {
  /**
   * Exercise-scoped candidate personas, in the STAFF projection (the picker
   * filters on `personaType`). Defaults to `useStaffPersonas()`. Pass
   * explicitly to test this component in isolation, or when a host has
   * already resolved the exercise's cast — never a substitute for the
   * exercise-scoped read seam on a shipped path.
   */
  personas?: readonly StaffPersona[]
  /** Initial search text (uncontrolled after mount unless `onQueryChange` is supplied). */
  query?: string
  /** Notified on every keystroke, for a host that wants to mirror the query elsewhere. */
  onQueryChange?: (query: string) => void
  /**
   * Called AFTER the persona has been set active via `useActivePersona()`.
   * Optional — lets a host (the ⌘K palette) react to the selection (e.g.
   * close itself) without this component knowing about the host.
   */
  onSelect?: (persona: StaffPersona) => void
  /** Autofocus the search input on mount (the palette-opened case). Defaults `true`. */
  autoFocus?: boolean
}

/**
 * The searchable persona picker. See module header for the full contract.
 * Requires an `<ActivePersonaProvider>` ancestor (via `useActivePersona()`).
 */
export function PersonaPicker({
  personas: personasProp,
  query: initialQuery,
  onQueryChange,
  onSelect,
  autoFocus = true,
}: PersonaPickerProps) {
  const {
    personas: resolvedPersonas,
    loading: resolveLoading,
    error: resolveError,
  } = useStaffPersonas()
  const candidatePersonas = personasProp ?? resolvedPersonas
  // Only the DEFAULT (hook) data source can fail; a host-supplied `personas`
  // prop has already resolved. Surfaced explicitly so a failed staff read
  // reads as a FAILURE, not as "your search matched nothing" — the
  // fail-closed state must be visible, never quietly indistinguishable from
  // an empty result (see `resolveStaffPersonas`).
  const resolutionFailed = personasProp === undefined && resolveError !== undefined
  // The default list is still loading (first open, or the new exercise's list
  // after a switch): say so, rather than "No personas match this search", which
  // would read as an empty cast.
  const resolutionLoading = personasProp === undefined && !resolutionFailed && resolveLoading

  const {
    activePersona,
    recentPersonaIds,
    pinnedPersonaIds,
    selectPersona,
    togglePinned,
    isPinned,
  } = useActivePersona()

  const [searchQuery, setSearchQuery] = useState(initialQuery ?? '')
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  // The selection the picker SHOWS: the shared active persona, but only while
  // that persona (same id, same exercise) is in the list on screen - see the
  // module header's "Exercise switch". A persona left over from the previous
  // exercise is cleared from view rather than badged in the new one.
  const selectedPersonaId = useMemo(() => {
    if (!activePersona) return null
    const match = candidatePersonas.find(persona => persona.id === activePersona.id)
    if (!match) return null
    return match.exerciseId === activePersona.exerciseId ? match.id : null
  }, [activePersona, candidatePersonas])
  // Which exercise the list on screen belongs to (every persona in one read
  // shares it). Used only to reset the keyboard highlight on a switch.
  const listExerciseId = candidatePersonas[0]?.exerciseId

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const isBrowsing = normalizedQuery === '' && typeFilter === 'all'

  const filteredPersonas = useMemo(
    () => candidatePersonas.filter(persona => (
      (typeFilter === 'all' || persona.personaType === typeFilter) &&
      matchesQuery(persona, normalizedQuery)
    )),
    [candidatePersonas, typeFilter, normalizedQuery],
  )

  const sections = useMemo<PickerSection[]>(() => {
    // #1102: a real person's account never sits among the cast, where one wrong pick would put
    // words in their mouth. They get their own group, last; only a pin moves one up, still marked.
    const isParticipant = (persona: StaffPersona) => persona.heldByParticipant === true
    const participantSection = (rows: PickerRow[]): PickerSection[] => (rows.length === 0
      ? []
      : [{ key: 'participants', label: 'Participants (real people)', rows }])

    if (!isBrowsing) {
      const rows = filteredPersonas.map(persona => ({ persona, pinned: isPinned(persona.id) }))
      return [
        { key: 'results', label: 'Results', rows: rows.filter(row => !isParticipant(row.persona)) },
        ...participantSection(rows.filter(row => isParticipant(row.persona))),
      ]
    }

    const byId = new Map(candidatePersonas.map(persona => [persona.id, persona]))
    const pinnedRows: PickerRow[] = pinnedPersonaIds
      .map(id => byId.get(id))
      .filter((persona): persona is StaffPersona => persona !== undefined)
      .map(persona => ({ persona, pinned: true }))
    const pinnedIdSet = new Set(pinnedPersonaIds)

    const recentRows: PickerRow[] = recentPersonaIds
      .map(id => byId.get(id))
      .filter((persona): persona is StaffPersona => persona !== undefined)
      .filter(persona => !pinnedIdSet.has(persona.id) && !isParticipant(persona))
      .map(persona => ({ persona, pinned: false }))
    const recentIdSet = new Set(recentRows.map(row => row.persona.id))

    const allRows: PickerRow[] = candidatePersonas
      .filter(persona => !pinnedIdSet.has(persona.id) && !recentIdSet.has(persona.id))
      .map(persona => ({ persona, pinned: false }))

    const result: PickerSection[] = []
    if (pinnedRows.length > 0) result.push({ key: 'pinned', label: 'Pinned', rows: pinnedRows })
    if (recentRows.length > 0) result.push({ key: 'recent', label: 'Recent', rows: recentRows })
    result.push({
      key: 'all',
      label: 'All personas',
      rows: allRows.filter(row => !isParticipant(row.persona)),
    })
    result.push(...participantSection(allRows.filter(row => isParticipant(row.persona))))
    return result
  }, [
    isBrowsing,
    filteredPersonas,
    candidatePersonas,
    pinnedPersonaIds,
    recentPersonaIds,
    isPinned,
  ])

  const flatRows = useMemo(() => sections.flatMap(section => section.rows), [sections])

  // The visible list changes shape on every keystroke/filter change — reset
  // the highlight to the top rather than let it point at a row that just
  // scrolled out of the filtered set. An exercise switch replaces the list
  // wholesale (possibly with one of the same length), so it resets too.
  useEffect(() => {
    setHighlightedIndex(0)
  }, [flatRows.length, typeFilter, normalizedQuery, listExerciseId])

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const handleQueryChange = useCallback((value: string) => {
    setSearchQuery(value)
    onQueryChange?.(value)
  }, [onQueryChange])

  const handleSelect = useCallback((persona: StaffPersona) => {
    selectPersona(persona)
    onSelect?.(persona)
  }, [selectPersona, onSelect])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setHighlightedIndex(prev => Math.min(prev + 1, Math.max(flatRows.length - 1, 0)))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlightedIndex(prev => Math.max(prev - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const row = flatRows[highlightedIndex]
      if (row) handleSelect(row.persona)
    }
  }, [flatRows, highlightedIndex, handleSelect])

  let rowCursor = -1

  return (
    <Stack
      data-testid="persona-picker"
      sx={{ gap: 1.25, width: '100%' }}
    >
      <CobraTextField
        inputRef={inputRef}
        placeholder="Search personas by name, handle, or type…"
        size="small"
        fullWidth
        autoComplete="off"
        value={searchQuery}
        onChange={event => handleQueryChange(event.target.value)}
        onKeyDown={handleKeyDown}
        slotProps={{
          input: {
            startAdornment: (
              <FontAwesomeIcon icon={faMagnifyingGlass} size="xs" style={{ marginRight: 8, opacity: 0.6 }} />
            ),
          },
          // Native <input> attributes — MUST go through `htmlInput` rather
          // than as top-level TextField props: TextField spreads unrecognized
          // top-level props onto the ROOT FormControl div, not the actual
          // <input>, so `data-testid`/`aria-controls`/`aria-activedescendant`
          // given at the top level would land on the wrong element (this bit
          // a first draft of this component's own tests — `data-testid`
          // resolved to the wrapper div, not something `userEvent.type()`
          // could type into).
          htmlInput: {
            'data-testid': 'persona-picker-search',
            'aria-label': 'Search personas',
            role: 'combobox',
            'aria-expanded': true,
            'aria-haspopup': 'grid',
            'aria-autocomplete': 'list',
            'aria-controls': 'persona-picker-grid',
            'aria-activedescendant': flatRows[highlightedIndex]
              ? `persona-picker-option-${flatRows[highlightedIndex].persona.id}`
              : undefined,
          },
        }}
      />

      <Stack
        direction="row"
        data-testid="persona-picker-type-filters"
        sx={{ flexWrap: 'wrap', gap: 0.75, ...COARSE_GAP_SX }}
      >
        <TypeFilterChip
          label="All types"
          icon={undefined}
          active={typeFilter === 'all'}
          onClick={() => setTypeFilter('all')}
        />
        {PERSONA_TYPE_FILTERS.map(filter => (
          <TypeFilterChip
            key={filter.value}
            label={filter.label}
            icon={filter.icon}
            active={typeFilter === filter.value}
            onClick={() => setTypeFilter(prev => (prev === filter.value ? 'all' : filter.value))}
          />
        ))}
      </Stack>

      {resolutionFailed && (
        // Icon + explicit text (never color-alone, NFR-001) and a live
        // region so the failure is announced, not silently rendered.
        <Stack
          direction="row"
          role="alert"
          data-testid="persona-picker-error"
          sx={{ alignItems: 'flex-start', gap: 0.75, px: 1, py: 1.5 }}
        >
          <FontAwesomeIcon icon={faTriangleExclamation} size="sm" style={{ marginTop: 2 }} />
          <Typography sx={{ fontSize: 12.5, fontWeight: 600 }}>
            Persona list unavailable — the staff persona read failed. No personas can be
            selected until it succeeds.
          </Typography>
        </Stack>
      )}

      {resolutionLoading && flatRows.length === 0 && (
        <Stack
          direction="row"
          role="status"
          data-testid="persona-picker-loading"
          sx={{ alignItems: 'center', gap: 0.75, px: 1, py: 1.5 }}
        >
          <FontAwesomeIcon icon={faSpinner} spin size="sm" />
          <Typography sx={{ fontSize: 12.5, color: 'text.secondary' }}>
            Loading personas…
          </Typography>
        </Stack>
      )}

      {!resolutionFailed && !resolutionLoading && flatRows.length === 0 && (
        <Typography
          role="status"
          data-testid="persona-picker-empty"
          sx={{ px: 1, py: 1.5, fontSize: 12.5, color: 'text.secondary' }}
        >
          No personas match this search.
        </Typography>
      )}

      {/* A grid, not a listbox: each row holds a second control (Pin); an `option` may not. */}
      <Box
        id="persona-picker-grid"
        role="grid"
        aria-label="Personas"
        data-testid="persona-picker-list"
        sx={{ maxHeight: 360, overflowY: 'auto' }}
      >
        {sections.map(section => (
          section.rows.length === 0 ? null : (
            <Box key={section.key} role="rowgroup" aria-label={section.label}>
              <Typography
                aria-hidden="true"
                data-testid={`persona-picker-section-${section.key}`}
                sx={{
                  px: 1,
                  pt: 1,
                  pb: 0.5,
                  fontSize: 10,
                  fontWeight: 800,
                  letterSpacing: '0.1em',
                  color: 'text.secondary',
                }}
              >
                {section.label.toUpperCase()}
              </Typography>
              <Box role="presentation">
                {section.rows.map(row => {
                  rowCursor += 1
                  const index = rowCursor
                  return (
                    <PersonaPickerRow
                      key={row.persona.id}
                      row={row}
                      highlighted={index === highlightedIndex}
                      isActive={selectedPersonaId === row.persona.id}
                      onSelect={() => handleSelect(row.persona)}
                      onTogglePin={() => togglePinned(row.persona.id)}
                    />
                  )
                })}
              </Box>
            </Box>
          )
        ))}
      </Box>
    </Stack>
  )
}

interface TypeFilterChipProps {
  label: string
  icon: IconDefinition | undefined
  active: boolean
  onClick: () => void
}

function TypeFilterChip({ label, icon, active, onClick }: TypeFilterChipProps) {
  return (
    <Box
      component="button"
      type="button"
      data-testid={`persona-picker-type-filter-${label.toLowerCase().replace(/[^a-z]+/g, '-')}`}
      aria-pressed={active}
      onClick={onClick}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        px: 1,
        py: 0.375,
        borderRadius: '999px',
        border: '1px solid',
        borderColor: active ? 'text.primary' : 'divider',
        bgcolor: active ? 'action.selected' : 'transparent',
        color: active ? 'text.primary' : 'text.secondary',
        fontSize: 11,
        fontWeight: 700,
        cursor: 'pointer',
        lineHeight: 1.4,
        ...COARSE_TARGET_SX,
      }}
    >
      {icon && <FontAwesomeIcon icon={icon} size="xs" />}
      {label}
    </Box>
  )
}

interface PersonaPickerRowProps {
  row: PickerRow
  highlighted: boolean
  isActive: boolean
  onSelect: () => void
  onTogglePin: () => void
}

function PersonaPickerRow({
  row,
  highlighted,
  isActive,
  onSelect,
  onTogglePin,
}: PersonaPickerRowProps) {
  const { persona, pinned } = row

  return (
    <Stack
      id={`persona-picker-option-${persona.id}`}
      data-testid={`persona-picker-option-${persona.id}`}
      role="row"
      aria-selected={highlighted}
      direction="row"
      onClick={onSelect}
      sx={{
        alignItems: 'center',
        gap: 1,
        px: 1,
        py: 0.75,
        cursor: 'pointer',
        borderRadius: 1,
        bgcolor: highlighted ? 'action.hover' : 'transparent',
        border: highlighted ? '1px solid' : '1px solid transparent',
        borderColor: highlighted ? 'primary.main' : 'transparent',
        // Story 14: a single tap selects (the row's onClick); the row is a >= 44px target.
        ...COARSE_TALL_SX,
      }}
    >
      <Box
        aria-hidden="true"
        sx={{
          width: 28,
          height: 28,
          flexShrink: 0,
          borderRadius: '50%',
          bgcolor: persona.avatarColor,
          color: '#fff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          fontWeight: 800,
        }}
      >
        {/* An account whose name has no letter or digit has `initials === ""`: an empty
            coloured disc reads as a rendering bug, so it gets the silhouette the participant
            Avatar shows in that case (Gate-2 B S-2). The disc is decorative (aria-hidden); the
            name beside it is what identifies the persona. */}
        {persona.initials.trim() === ''
          ? <FontAwesomeIcon icon={faUser} size="sm" data-testid={`persona-picker-silhouette-${persona.id}`} />
          : persona.initials}
      </Box>

      <Stack role="gridcell" sx={{ flex: 1, minWidth: 0, gap: '1px' }}>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          <Typography
            sx={{
              fontSize: 12.5,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {persona.displayName}
          </Typography>
          {/* The canonical cross-surface seal (R-001) — never a theme-colored,
              hand-rolled mark; the fixed seal-blue lives in <VerifiedMark>. */}
          {persona.verified && <VerifiedMark size={13} />}
          {persona.heldByParticipant === true && (
            <Typography
              data-testid={`persona-picker-participant-${persona.id}`}
              sx={{
                fontSize: 9.5,
                fontWeight: 800,
                letterSpacing: '0.06em',
                whiteSpace: 'nowrap',
                color: 'text.primary',
                border: '1px solid',
                borderColor: 'text.primary',
                borderRadius: '4px',
                px: 0.5,
              }}
            >
              PARTICIPANT
            </Typography>
          )}
          {isActive && (
            <Typography
              data-testid={`persona-picker-active-badge-${persona.id}`}
              sx={{
                fontSize: 9.5,
                fontWeight: 800,
                letterSpacing: '0.06em',
                color: 'success.main',
                border: '1px solid',
                borderColor: 'success.main',
                borderRadius: '4px',
                px: 0.5,
              }}
            >
              ACTIVE
            </Typography>
          )}
        </Stack>
        <Typography sx={{ fontSize: 11, color: 'text.secondary' }}>
          @{persona.handle} · {persona.personaType}
        </Typography>
      </Stack>

      <Box role="gridcell" sx={{ flexShrink: 0 }}>
        <Box
          component="button"
          type="button"
          data-testid={`persona-picker-pin-${persona.id}`}
          aria-pressed={pinned}
          aria-label={pinned ? `Unpin ${persona.displayName}` : `Pin ${persona.displayName}`}
          onClick={event => {
            event.stopPropagation()
            onTogglePin()
          }}
          sx={{
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.375,
            border: 'none',
            background: 'none',
            cursor: 'pointer',
            color: pinned ? 'text.primary' : 'text.secondary',
            fontSize: 10,
            fontWeight: 700,
            justifyContent: 'center',
            ...COARSE_TARGET_SX,
          }}
        >
          <FontAwesomeIcon icon={faThumbtack} size="xs" />
          {pinned ? 'Pinned' : 'Pin'}
        </Box>
      </Box>
    </Stack>
  )
}
