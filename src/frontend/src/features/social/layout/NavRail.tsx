/**
 * features/social/layout/NavRail.tsx
 * ---------------------------------------------------------------------------
 * The left rail of the three-column frame (demo-polish F1; D1-013 "240px nav
 * rail"): the Pulse logomark, the pill links
 * **Home - Explore - Notifications - Messages - Profile**, the **Post** button, and the
 * account card. It is the `nav[aria-label="Primary"]` landmark -- the whole rail, so the logo,
 * the links, Post and the account card are one navigation region, as on the platforms this
 * mimics.
 *
 * LINKS ARE REAL ANCHORS (`<a href>`), not buttons: you can see the URL, copy it,
 * open it in a new tab. A plain left-click is intercepted and routed through the
 * navigation adapter (so it is a push in-app, and a memory-only move under the
 * preview's memory provider); a modified click (ctrl/cmd/shift/alt/middle) falls
 * through to the browser in the browser kind, and is swallowed in the memory
 * kind, which has no URL of its own to open.
 *
 * ACTIVE STATE is `aria-current="page"` on exactly one pill -- never color alone:
 * the active pill is also heavier and carries an inset accent bar (NFR-001).
 *   - Home          -> `/home`
 *   - Explore       -> `/explore`
 *   - Notifications -> `/notifications` (F7; see below)
 *   - Profile       -> the viewer's own single-segment profile path (`/:handle`)
 *
 * ABSENT, NOT DISABLED (D1-011 / COR-015):
 *   - **Profile** appears only for a persona-bound session whose persona has
 *     resolved (it needs the persona's handle for its URL).
 *   - **Post** appears only when the mount may compose AND the session can post --
 *     `onCompose` is simply not passed otherwise, and no button renders.
 *   - **Notifications** (demo-polish F7) appears only when BOTH hold: the host passes
 *     `showNotifications` (the shell variant grants interactive affordances) AND the
 *     notifications engine is running for this viewer -- an interactive, persona-bound, not
 *     read-only participant (`notifications/useNotificationsEligibility`). The rail reads no
 *     session itself: it asks the notifications store (`useNotificationsSummary`), so this
 *     component stays renderable on its own. A read-only, observer, kiosk, preview or
 *     persona-less session therefore gets no bell at all, never a disabled one (D1-011).
 *   - **Messages** (direct messages) appears only when the host passes `messagesUnread`, which
 *     it does only while DMs are available to this viewer. Its badge and name carry the count
 *     the same way the bell's do.
 *
 * THE BELL'S BADGE is the unread count as TEXT ("3", capped at "99+"), never a colour-only
 * dot, and the link's accessible name carries it: "Notifications, 3 unread" (just
 * "Notifications" when nothing is unread, and then no badge is drawn). See
 * `notifications/unreadBadge.ts`, which keeps the seen and the heard text together.
 *
 * ICON RAIL. Below 840px the rail collapses to icons: every label stays in the DOM
 * (visually hidden), so each control keeps its accessible name at every width. In the
 * icon rail the logo ("Pulse home"), each link, Post and the account card's Sign out
 * also show their name in a `ParticipantTooltip` (to the right) on hover and keyboard
 * focus (demo-feedback 13, #494); from 840px no tooltip shows there.
 *
 * The logo/links/Post group is `sticky` below the shell's compliance banner and any
 * active alert (`--pulse-chrome-top` + `--pulse-alert-height`); the account card is
 * `sticky` above the bottom banner (`--pulse-chrome-bottom`) -- so neither can slide
 * under an EXERCISE banner or the alert, and the card (with Sign out) is on screen
 * at scroll 0 whatever the shell stacks above the channel. See `NavRail.module.css`.
 *
 * World: participant. CSS Module + FontAwesome only -- no COBRA, no MUI.
 */

import type { Ref } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faBell,
  faEnvelope,
  faFeatherPointed,
  faHashtag,
  faHouse,
  faUser,
} from '@fortawesome/free-solid-svg-icons'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import type { Persona } from '@/features/personas'
import { formatUnreadBadge, notificationsLinkName } from '../notifications/unreadBadge'
import { useNotificationsSummary } from '../notifications/useNotifications'
import { messagesLinkName } from '../messages/dmUnread'
import { ParticipantTooltip } from '../components/ParticipantTooltip'
import { AccountCard } from './AccountCard'
import { NAV_ICON_RAIL_QUERY } from './frameMetrics'
import { PulseLogo } from './PulseLogo'
import {
  EXPLORE_PATH,
  HOME_PATH,
  MESSAGES_PATH,
  NOTIFICATIONS_PATH,
  soleSegment,
  socialPaths,
  useSocialLinkClick,
  useSocialNavigation,
} from './socialNavigation'
import styles from './NavRail.module.css'

export interface NavRailProps {
  /**
   * Opens the compose modal. Omit it and the **Post** button is ABSENT (a
   * read-only / observer / persona-less session -- D1-011).
   */
  onCompose?: () => void
  /** Ref to the Post button, so the host can return focus to it when the modal closes. */
  postButtonRef?: Ref<HTMLButtonElement>
  /** The viewer's persona; drives the Profile pill and the account card. */
  self: Persona | undefined
  /**
   * Whether to render the account card (and its Sign out). Off for a `preview` /
   * `kiosk` mount: a staff preview must never be able to sign the staff user out.
   */
  showAccount: boolean
  /**
   * Whether this mount may show the Notifications bell: the shell variant grants interactive
   * affordances (`affordancesAvailable(variant)` -- false for `readOnly`, `kiosk`, `preview`).
   * Omit it and the bell is ABSENT whatever the notifications store says, so a rail in a
   * staff preview can never show a bell that belongs to another mount's session (D1-011).
   */
  showNotifications?: boolean
  /** Unread direct messages. Omit it and Messages is ABSENT (no DMs for this viewer). */
  messagesUnread?: number
}

interface NavItemSpec {
  readonly id: 'home' | 'explore' | 'notifications' | 'messages' | 'profile'
  readonly label: string
  readonly path: string
  readonly icon: IconDefinition
}

export function NavRail({
  onCompose,
  postButtonRef,
  self,
  showAccount,
  showNotifications = false,
  messagesUnread,
}: NavRailProps) {
  const { location } = useSocialNavigation()
  const handleLinkClick = useSocialLinkClick()
  const { available: notificationsAvailable, unread } = useNotificationsSummary()
  // The PARTICIPANT-facing exercise name (story 09). Null/absent -> brand-only: no placeholder
  // and never the internal name (the scope carries no fallback).
  const exerciseName = useOptionalExerciseContext()?.exerciseName ?? null
  const current = soleSegment(location.pathname)

  const items: NavItemSpec[] = [
    { id: 'home', label: 'Home', path: HOME_PATH, icon: faHouse },
    { id: 'explore', label: 'Explore', path: EXPLORE_PATH, icon: faHashtag },
  ]
  if (showNotifications && notificationsAvailable) {
    items.push({
      id: 'notifications',
      label: 'Notifications',
      path: NOTIFICATIONS_PATH,
      icon: faBell,
    })
  }
  if (messagesUnread !== undefined) {
    items.push({ id: 'messages', label: 'Messages', path: MESSAGES_PATH, icon: faEnvelope })
  }
  if (self !== undefined) {
    items.push({
      id: 'profile',
      label: 'Profile',
      path: socialPaths.profile(self.handle),
      icon: faUser,
    })
  }

  const isActive = (item: NavItemSpec): boolean => {
    if (current === undefined) return false
    if (item.id === 'home') return current === 'home'
    if (item.id === 'explore') return current === 'explore'
    if (item.id === 'notifications') return current === 'notifications'
    if (item.id === 'messages') return current === 'messages'
    return self !== undefined && current === self.handle.toLowerCase()
  }

  return (
    <nav className={styles.rail} aria-label="Primary" data-testid="nav-rail">
      <div className={styles.top}>
        <ParticipantTooltip label="Pulse home" placement="right" media={NAV_ICON_RAIL_QUERY}>
          <a
            className={styles.logo}
            href={HOME_PATH}
            aria-label="Pulse home"
            onClick={event => handleLinkClick(event, HOME_PATH)}
          >
            <PulseLogo size={32} />
          </a>
        </ParticipantTooltip>

        {exerciseName && (
          <p className={styles.exerciseName} data-testid="nav-rail-exercise-name">
            {exerciseName}
          </p>
        )}

        <ul className={styles.list}>
          {items.map(item => {
            const active = isActive(item)
            const isBell = item.id === 'notifications'
            const isMail = item.id === 'messages'
            const count = isBell ? unread : isMail ? messagesUnread ?? 0 : 0
            const countedName = isBell
              ? notificationsLinkName(unread)
              : isMail ? messagesLinkName(count) : undefined
            return (
              <li key={item.id}>
                <ParticipantTooltip
                  label={item.label}
                  placement="right"
                  media={NAV_ICON_RAIL_QUERY}
                >
                  <a
                    className={active ? `${styles.link} ${styles.linkActive}` : styles.link}
                    href={item.path}
                    aria-current={active ? 'page' : undefined}
                    // The name carries the count ("Notifications, 3 unread"); the badge
                    // below is the same count as visible TEXT, so it is hidden from AT.
                    aria-label={countedName}
                    onClick={event => handleLinkClick(event, item.path)}
                  >
                    <FontAwesomeIcon icon={item.icon} aria-hidden="true" className={styles.icon} />
                    <span className={styles.label}>{item.label}</span>
                    {count > 0 && (
                      <span
                        className={styles.badge}
                        aria-hidden="true"
                        data-testid={`${item.id}-badge`}
                      >
                        {formatUnreadBadge(count)}
                      </span>
                    )}
                  </a>
                </ParticipantTooltip>
              </li>
            )
          })}
        </ul>

        {onCompose !== undefined && (
          <ParticipantTooltip label="Post" placement="right" media={NAV_ICON_RAIL_QUERY}>
            <button
              ref={postButtonRef}
              type="button"
              className={styles.post}
              data-testid="nav-post-button"
              onClick={onCompose}
            >
              <FontAwesomeIcon
                icon={faFeatherPointed}
                aria-hidden="true"
                className={styles.postIcon}
              />
              <span className={styles.postLabel}>Post</span>
            </button>
          </ParticipantTooltip>
        )}
      </div>

      {showAccount && (
        <div className={styles.bottom}>
          <AccountCard persona={self} />
        </div>
      )}
    </nav>
  )
}
