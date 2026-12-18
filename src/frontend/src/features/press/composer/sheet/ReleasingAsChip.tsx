/**
 * features/press/composer/sheet/ReleasingAsChip.tsx
 * ---------------------------------------------------------------------------
 * "Releasing as {org}" (press-room story 07; D4-005, PRS-001, COR-018). A person releases as
 * ONE organization at a time, from the orgs the server granted them (`GET /api/press/orgs`):
 *
 *   - one org  -> read-only text, "Releasing as <strong>Kestrel County EM</strong>". No menu,
 *     no affordance that suggests a choice.
 *   - several  -> a button "Releasing as {org} v" opening a small menu of the granted orgs
 *     (name, @handle). Choosing one swaps the letterhead, contacts and paired handle live
 *     (the parent re-renders from `org`); it never offers an org that was not granted.
 *
 * The social composer has no "Posting as" chip yet (posts/06 is not a December dependency),
 * so this is the thin, self-contained chip the implementation plan allows; it is a
 * disclosure menu (`menu` + `menuitemradio`): ArrowUp / ArrowDown move, Home / End jump,
 * Escape closes and returns focus to the chip, and the chosen org is `aria-checked`.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCheck, faChevronDown } from '@fortawesome/free-solid-svg-icons'
import type { ReleaseOrgDto } from '../../contract'
import styles from './sheet.module.css'

export interface ReleasingAsChipProps {
  /** The granted orgs (never empty). */
  readonly orgs: readonly ReleaseOrgDto[]
  readonly current: ReleaseOrgDto
  readonly onSelect: (org: ReleaseOrgDto) => void
  /** Locks the swap (a locked release keeps its org). */
  readonly disabled?: boolean
  /** A short reason shown beside the read-only text (why the org cannot change). */
  readonly fixedReason?: string | undefined
}

export function ReleasingAsChip(
  { orgs, current, onSelect, disabled = false, fixedReason }: ReleasingAsChipProps,
) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!open) return undefined
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('button')
    const checked = Array.from(items ?? []).find(item => item.getAttribute('aria-checked') === 'true')
    ;(checked ?? items?.[0])?.focus()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      const inside = menuRef.current?.contains(target) || buttonRef.current?.contains(target)
      if (!inside) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  if (orgs.length <= 1 || disabled) {
    return (
      <div>
        <p className={styles.releasingAs} data-testid="releasing-as">
          Releasing as&nbsp;<strong>{current.name}</strong>
        </p>
        {fixedReason !== undefined && orgs.length > 1
          ? <p className={styles.fixedReason} data-testid="releasing-as-reason">{fixedReason}</p>
          : null}
      </div>
    )
  }

  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    const at = items.findIndex(item => item === document.activeElement)
    let next = -1
    if (event.key === 'ArrowDown') next = (at + 1) % items.length
    else if (event.key === 'ArrowUp') next = (at - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    } else if (event.key === 'Tab') {
      setOpen(false)
      return
    }
    if (next >= 0) {
      event.preventDefault()
      items[next]?.focus()
    }
  }

  return (
    <div className={styles.releasingWrap}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.releasingAs}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid="releasing-as"
        onClick={() => setOpen(value => !value)}
      >
        <span>
          Releasing as&nbsp;<strong>{current.name}</strong>
        </span>
        <FontAwesomeIcon icon={faChevronDown} aria-hidden="true" />
      </button>
      {open
        ? (
          <ul
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label="Release as"
            className={styles.menu}
            onKeyDown={onMenuKeyDown}
          >
            {orgs.map(org => {
              const selected = org.personaId === current.personaId
              return (
                <li key={org.personaId} role="none">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    className={styles.menuItem}
                    onClick={() => {
                      if (!selected) onSelect(org)
                      close()
                    }}
                  >
                    <span className={styles.grow}>
                      <strong>{org.name}</strong>
                      <span className={styles.menuMeta}>{org.handle}</span>
                    </span>
                    {selected ? <FontAwesomeIcon icon={faCheck} aria-hidden="true" /> : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )
        : null}
    </div>
  )
}
