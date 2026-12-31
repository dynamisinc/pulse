/**
 * features/staffAccount/components/StaffAccountMenu.tsx
 * ---------------------------------------------------------------------------
 * The staff account menu (identity-auth-roles story 31, #886), mounted by `StaffHeader` on every
 * staff surface, beside "Sign out". A menu button shows the signed-in person's name (icon only in
 * tablet portrait, where the row has no room; the accessible name always carries the name) and
 * opens a menu with "Edit my name", which opens {@link EditMyNameDialog}, and "Help", which opens
 * the user guide in a new tab (#963). "Show tips again" brings back the closed welcome cards (#964).
 *
 * - Renders nothing without a real staff-world session (the participant-world dev mock, a
 *   participant, a shared read-only view): the route refuses those, so there is nothing to edit.
 * - The name comes from the own-profile cache (`useStaffProfile`); the dialog's save writes the
 *   answer back into it, so this button and the identity badge change at once.
 * - After a save, focus goes back to the menu button (the menu item that opened the dialog no
 *   longer exists) and then a polite status region announces "Your name is now …" (set after the
 *   dialog has unmounted, so the region is no longer aria-hidden).
 *
 * STAFF world: COBRA dialog, FontAwesome only, MUI 9 sx-only. The header's own button look
 * (navy pill, 1px light border) is reused so the control sits with its neighbours.
 */

import { useId, useRef, useState, type CSSProperties } from 'react'
import { Box, Menu, MenuItem } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowUpRightFromSquare,
  faChevronDown,
  faCircleQuestion,
  faCircleUser,
  faLightbulb,
  faPen,
} from '@fortawesome/free-solid-svg-icons'
import { useOptionalSession } from '@/core/auth/session'
import {
  STAFF_COARSE_POINTER_MEDIA,
  STAFF_TOUCH_TARGET_PX,
  staffShellTokens,
} from '@/features/staffShell/staffShellTokens'
import { showTipsAgain } from '@/features/help/dismissedTips'
import { USER_GUIDE_URL } from '@/features/staffShell/userGuide'
import { isStaffSession, useStaffProfile } from '../hooks/useStaffProfile'
import { EditMyNameDialog } from './EditMyNameDialog'
import { savedMessage } from './editMyNameText'

const VISUALLY_HIDDEN: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

export interface StaffAccountMenuProps {
  /** Show the icon alone (tablet portrait). The accessible name still carries the name. */
  readonly iconOnly?: boolean
}

export function StaffAccountMenu({ iconOnly = false }: StaffAccountMenuProps) {
  const session = useOptionalSession()
  if (!isStaffSession(session)) return null
  return <StaffAccountMenuInner iconOnly={iconOnly} />
}

function StaffAccountMenuInner({ iconOnly }: { readonly iconOnly: boolean }) {
  const profile = useStaffProfile()
  const menuId = useId()
  const buttonId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [editing, setEditing] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  // The name just saved, announced only AFTER the dialog has unmounted: while the modal is open the
  // rest of the page (this status region included) is aria-hidden, and a change there is not read
  // out (code review W-001).
  const savedNameRef = useRef<string | null>(null)

  const name = profile.data?.displayName ?? ''
  const open = anchor !== null
  const accessibleName = name.length > 0 ? `Account menu for ${name}` : 'Account menu'

  const openEditor = () => {
    setAnchor(null)
    setAnnouncement('')
    setEditing(true)
  }

  const bringTipsBack = () => {
    setAnchor(null)
    setAnnouncement('')
    showTipsAgain()
    // Once the menu has closed: while it is open this page is hidden from a screen reader.
    requestAnimationFrame(() => setAnnouncement('The welcome tips will show again on your first page.'))
  }

  const closeEditor = () => {
    setEditing(false)
    // The menu item that opened the dialog is gone; hand focus back to the button.
    requestAnimationFrame(() => {
      buttonRef.current?.focus()
      const saved = savedNameRef.current
      savedNameRef.current = null
      if (saved !== null) setAnnouncement(savedMessage(saved))
    })
  }

  return (
    <>
      <Box
        component="button"
        type="button"
        ref={buttonRef}
        id={buttonId}
        data-testid="staff-account-menu-button"
        aria-label={accessibleName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={event => setAnchor(event.currentTarget)}
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 0.875,
          minWidth: 0,
          background: 'transparent',
          border: '1px solid rgba(255, 255, 255, 0.35)',
          borderRadius: '999px',
          color: staffShellTokens.header.textMuted,
          font: '600 12px ui-sans-serif, system-ui, sans-serif',
          px: iconOnly ? 1.25 : 1.75,
          py: 0.875,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          flex: 'none',
          '&:hover': { background: 'rgba(255, 255, 255, 0.12)' },
          '&:focus-visible': {
            outline: '2px solid rgba(255, 255, 255, 0.85)',
            outlineOffset: '2px',
          },
          [STAFF_COARSE_POINTER_MEDIA]: iconOnly
            ? { minHeight: STAFF_TOUCH_TARGET_PX, minWidth: STAFF_TOUCH_TARGET_PX }
            : { minHeight: STAFF_TOUCH_TARGET_PX },
        }}
      >
        <FontAwesomeIcon icon={faCircleUser} size="sm" aria-hidden="true" />
        {!iconOnly && (
          <Box
            component="span"
            data-testid="staff-account-menu-name"
            aria-hidden="true"
            sx={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {name.length > 0 ? name : 'Account'}
          </Box>
        )}
        {!iconOnly && <FontAwesomeIcon icon={faChevronDown} size="xs" aria-hidden="true" />}
      </Box>

      <Menu
        id={menuId}
        anchorEl={anchor}
        open={open}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ list: { 'aria-labelledby': buttonId } }}
      >
        <MenuItem
          data-testid="staff-account-edit-name"
          onClick={openEditor}
          disabled={profile.data === undefined}
          sx={{ fontSize: 13, gap: 1.25 }}
        >
          <FontAwesomeIcon icon={faPen} size="sm" aria-hidden="true" />
          Edit my name
        </MenuItem>
        <MenuItem
          component="a"
          href={USER_GUIDE_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="staff-account-help"
          onClick={() => setAnchor(null)}
          sx={{ fontSize: 13, gap: 1.25 }}
        >
          <FontAwesomeIcon icon={faCircleQuestion} size="sm" aria-hidden="true" />
          Help
          <FontAwesomeIcon icon={faArrowUpRightFromSquare} size="xs" aria-hidden="true" />
          <span style={VISUALLY_HIDDEN}>(user guide, opens in a new tab)</span>
        </MenuItem>
        <MenuItem data-testid="staff-account-show-tips" onClick={bringTipsBack} sx={{ fontSize: 13, gap: 1.25 }}>
          <FontAwesomeIcon icon={faLightbulb} size="sm" aria-hidden="true" />
          Show tips again
        </MenuItem>
      </Menu>

      {editing && profile.data !== undefined && (
        <EditMyNameDialog
          profile={profile.data}
          onClose={closeEditor}
          onSaved={saved => { savedNameRef.current = saved }}
        />
      )}

      <span role="status" aria-live="polite" data-testid="staff-account-status" style={VISUALLY_HIDDEN}>
        {announcement}
      </span>
    </>
  )
}
