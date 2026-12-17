/**
 * features/controller/avatarLibrary/AvatarLibraryPicker.tsx
 * ---------------------------------------------------------------------------
 * The staff AVATAR-LIBRARY PICKER (persona-management story 05, #57; COR-024, NFR-001). STAFF
 * world (COBRA look, CSS module like the media-library picker beside it). Used by the persona
 * create / edit dialogs (through `ImageChooser`) and by the template editor.
 *
 *   <AvatarLibraryPicker personaType="citizen" selectedId={…} onSelect={item => …} />
 *
 * It lists the bundled library (`useAvatarLibrary` -> `GET /api/staff/avatar-library`) in one TAB
 * PER PERSONA TYPE, the persona's own type first (so a citizen sees citizen portraits before the
 * org marks; an agency sees agency marks first). A tab is only offered for a type that has images.
 * Each tile is a thumbnail + its label; the label is also the tile's accessible name.
 *
 * Choosing is single-select: click, or Space / Enter on the focused tile, calls `onSelect(item)`.
 * The picker holds no selection of its own (`selectedId` is controlled, and only marks the tile);
 * what a pick DOES (copy into the exercise, store a template's library id) is the host's job.
 * `busy` (the host is copying) freezes the tiles and says so.
 *
 * KEYBOARD (NFR-001): the tablist is one tab stop (Left / Right / Home / End move and switch);
 * the tile grid is ONE tab stop (roving tabindex; arrows move, Up / Down by a row, Home / End).
 * STATE IS NEVER COLOUR-ONLY: the selected tile carries a check and the word "Selected"; the
 * active tab is bold and underlined. Loading / error / empty are said in words (role=status /
 * alert), with a Retry on error.
 *
 * SAFETY (NFR-004 / XC-009): thumbnail URLs are opaque wire strings, so each passes the shared
 * media allow-list first. Live, the staff-only image route needs the bearer token, so thumbnails
 * load through `useAuthedImageUrl` (blob -> object URL, cached per picker, revoked on unmount);
 * while loading, or if one fails, the tile says so in words and keeps its label.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCheck, faImage } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton } from '@/theme/styledComponents'
import { PERSONA_TYPES, type PersonaType } from '@/features/personas'
import { resolveSafeMediaUrl } from '@/features/social/components/media/safeMediaUrl'
import { typeOption } from '../personaEdit/personaCreateForm'
import { useAvatarLibrary } from './useAvatarLibrary'
import { revokeAll, useAuthedImageUrl, type AuthedImageCache } from './useAuthedImageUrl'
import type { AvatarLibraryItem } from './types'
import styles from './AvatarLibraryPicker.module.css'

export interface AvatarLibraryPickerProps {
  /** The persona's own type: its tab comes first and is open at the start. */
  readonly personaType?: PersonaType
  /** The library id to mark as selected (controlled). */
  readonly selectedId?: string
  readonly onSelect: (item: AvatarLibraryItem) => void
  /** The host is working on a pick (copying): tiles do nothing and the status says so. */
  readonly busy?: boolean
}

/** Tiles per row: the Up / Down arrow step. Must match the CSS grid's column count. */
const COLUMNS = 4

const NONE: readonly AvatarLibraryItem[] = []

function typeLabel(type: PersonaType): string {
  return typeOption(type)?.label ?? type
}

interface ThumbProps {
  readonly item: AvatarLibraryItem
  readonly cache: AuthedImageCache
}

/** One tile's image: loaded with the staff bearer (live), a word while loading / on failure. */
function Thumb({ item, cache }: ThumbProps) {
  const safe = resolveSafeMediaUrl(item.url)
  const { url, status } = useAuthedImageUrl(safe, cache)
  const [broken, setBroken] = useState(false)
  if (url !== undefined && !broken) {
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        onError={() => setBroken(true)}
      />
    )
  }
  return (
    <>
      <FontAwesomeIcon icon={faImage} />
      <span className={styles.name} data-testid="avatar-thumb-fallback">
        {status === 'loading' && !broken ? 'Loading...' : 'Preview unavailable'}
      </span>
    </>
  )
}

/** The avatar-library picker. See the module header. */
export function AvatarLibraryPicker({
  personaType,
  selectedId,
  onSelect,
  busy = false,
}: AvatarLibraryPickerProps) {
  const library = useAvatarLibrary()
  // Object URLs of live thumbnails, shared by every tab so switching never refetches; revoked
  // when the picker goes away.
  const [thumbCache] = useState<AuthedImageCache>(() => new Map())
  useEffect(() => () => revokeAll(thumbCache), [thumbCache])
  const baseId = useId()
  const items = library.data ?? NONE

  // The tabs: the persona's own type first, then the rest in the canonical order; only types
  // that actually have images.
  const tabs = useMemo(() => {
    const present = PERSONA_TYPES.filter(type => items.some(item => item.personaType === type))
    return personaType !== undefined && present.includes(personaType)
      ? [personaType, ...present.filter(type => type !== personaType)]
      : present
  }, [items, personaType])

  const [chosenTab, setChosenTab] = useState<PersonaType | undefined>(undefined)
  const activeTab = chosenTab !== undefined && tabs.includes(chosenTab) ? chosenTab : tabs[0]
  const tabItems = useMemo(
    () => items.filter(item => item.personaType === activeTab),
    [items, activeTab],
  )

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const tileRefs = useRef<Array<HTMLDivElement | null>>([])
  const [activeId, setActiveId] = useState<string | undefined>(undefined)
  const tabStopId = tabItems.some(item => item.id === activeId)
    ? activeId
    : (tabItems.find(item => item.id === selectedId) ?? tabItems[0])?.id

  const selectedItem = items.find(item => item.id === selectedId)

  const moveTab = (index: number) => {
    const next = tabs[(index + tabs.length) % tabs.length]
    if (next === undefined) return
    setChosenTab(next)
    tabRefs.current[tabs.indexOf(next)]?.focus()
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault()
        moveTab(index + 1)
        return
      case 'ArrowLeft':
        event.preventDefault()
        moveTab(index - 1)
        return
      case 'Home':
        event.preventDefault()
        moveTab(0)
        return
      case 'End':
        event.preventDefault()
        moveTab(tabs.length - 1)
        return
      default:
    }
  }

  const pick = (item: AvatarLibraryItem) => {
    if (busy) return
    onSelect(item)
  }

  const focusTile = (index: number) => {
    const clamped = Math.min(tabItems.length - 1, Math.max(0, index))
    tileRefs.current[clamped]?.focus()
  }

  const handleTileKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    item: AvatarLibraryItem,
    index: number,
  ) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    switch (event.key) {
      case ' ':
      case 'Enter':
        event.preventDefault()
        pick(item)
        return
      case 'ArrowRight':
        event.preventDefault()
        focusTile(index + 1)
        return
      case 'ArrowLeft':
        event.preventDefault()
        focusTile(index - 1)
        return
      case 'ArrowDown':
        event.preventDefault()
        focusTile(index + COLUMNS <= tabItems.length - 1 ? index + COLUMNS : index)
        return
      case 'ArrowUp':
        event.preventDefault()
        focusTile(index - COLUMNS >= 0 ? index - COLUMNS : index)
        return
      case 'Home':
        event.preventDefault()
        focusTile(0)
        return
      case 'End':
        event.preventDefault()
        focusTile(tabItems.length - 1)
        return
      default:
    }
  }

  const panelId = `${baseId}-panel`

  return (
    <div className={styles.picker} data-testid="avatar-library-picker">
      {library.isPending && (
        <p className={styles.message} role="status" data-testid="avatar-library-loading">
          Loading the avatar library...
        </p>
      )}

      {library.isError && (
        <div className={`${styles.message} ${styles.messageError}`} role="alert">
          <span>The avatar library could not be loaded.</span>
          <CobraLinkButton type="button" size="small" onClick={() => void library.refetch()}>
            Retry
          </CobraLinkButton>
        </div>
      )}

      {library.isSuccess && items.length === 0 && (
        <p className={styles.message} role="status" data-testid="avatar-library-empty">
          The avatar library is empty. Upload an image instead.
        </p>
      )}

      {tabs.length > 0 && (
        <div role="tablist" aria-label="Avatar library: persona type" className={styles.tabs}>
          {tabs.map((type, index) => {
            const active = type === activeTab
            return (
              <button
                key={type}
                ref={element => {
                  tabRefs.current[index] = element
                }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${type}`}
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                className={`${styles.tab} ${active ? styles.tabActive : ''}`}
                onClick={() => setChosenTab(type)}
                onKeyDown={event => handleTabKeyDown(event, index)}
              >
                {typeLabel(type)}
              </button>
            )
          })}
        </div>
      )}

      {activeTab !== undefined && tabItems.length > 0 && (
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${activeTab}`}
        >
          <div
            role="listbox"
            aria-label={`${typeLabel(activeTab)} avatars`}
            aria-busy={busy}
            className={styles.grid}
            data-testid="avatar-library-grid"
          >
            {tabItems.map((item, index) => {
              const selected = item.id === selectedId
              return (
                <div
                  key={item.id}
                  ref={element => {
                    tileRefs.current[index] = element
                  }}
                  role="option"
                  aria-selected={selected}
                  aria-label={item.label}
                  aria-disabled={busy ? true : undefined}
                  tabIndex={item.id === tabStopId ? 0 : -1}
                  className={[
                    styles.tile,
                    selected ? styles.tileSelected : '',
                    busy ? styles.tileBusy : '',
                  ].filter(Boolean).join(' ')}
                  data-testid="avatar-tile"
                  data-avatar-id={item.id}
                  onClick={() => pick(item)}
                  onFocus={() => setActiveId(item.id)}
                  onKeyDown={event => handleTileKeyDown(event, item, index)}
                >
                  <span className={styles.thumb}>
                    <Thumb item={item} cache={thumbCache} />
                    {selected && (
                      <span className={styles.chosen} data-testid="avatar-tile-selected">
                        <FontAwesomeIcon icon={faCheck} />
                        Selected
                      </span>
                    )}
                  </span>
                  <span className={styles.name} title={item.label}>{item.label}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <p
        className={styles.status}
        role="status"
        aria-live="polite"
        data-testid="avatar-library-status"
      >
        {busy
          ? 'Adding the avatar...'
          : selectedItem !== undefined
            ? `Selected: ${selectedItem.label}`
            : library.isSuccess && tabItems.length > 0
              ? `${tabItems.length} avatars. Choose one.`
              : ''}
      </p>
    </div>
  )
}
