/**
 * features/press/newsroom/NewsroomContainer.tsx
 * ---------------------------------------------------------------------------
 * `/press/:outletSlug`: one organization's newsroom (press-room story 09; PRS-012): its
 * letterhead (name is the `h1`, logo and address from the outlet's overrides), a `nav` to the
 * wire and the other newsrooms, and only its releases. An unknown or other-exercise slug is the
 * same not-found (the server's outlet list only ever holds this exercise's). The Wire Room's own
 * slug is the wire.
 *
 * World: participant. No COBRA, no MUI.
 */

import { Link } from 'react-router-dom'
import {
  ChannelNotFound,
  useOutlets,
  type OutletDto,
  type UseContentListOptions,
} from '@/features/channels'
import { useChannelTitle } from '@/features/channels/routing'
import { WIRE_ROOM_SLUG } from '../contract/vocabulary'
import { Letterhead } from '../shared/Letterhead'
import { letterheadAddressOf, newsroomsOf } from '../shared/outlets'
import { PressFrame } from '../shared/PressFrame'
import { PressError, PressLoading } from '../shared/PressStates'
import styles from '../shared/press.module.css'
import { NewReleaseLink } from '../wire/NewReleaseLink'
import { ReleaseList } from '../wire/ReleaseList'
import { WireContainer } from '../wire/WireContainer'

export interface NewsroomContainerProps {
  readonly outletSlug: string
  readonly stream?: UseContentListOptions['stream']
}

export function NewsroomContainer({ outletSlug, stream }: NewsroomContainerProps) {
  const lookup = useOutlets('press')
  if (outletSlug === WIRE_ROOM_SLUG) return <WireContainer stream={stream} />
  if (lookup.status === 'not-found') return <ChannelNotFound />
  if (lookup.status === 'error') return <PressError onRetry={() => void lookup.refetch()} />
  if (lookup.outlets === undefined) return <PressLoading />
  const newsrooms = newsroomsOf(lookup.outlets)
  const outlet = newsrooms.find(o => o.slug === outletSlug)
  if (outlet === undefined) return <ChannelNotFound />
  return (
    <Newsroom outlet={outlet} newsrooms={newsrooms} outlets={lookup.outlets} stream={stream} />
  )
}

function Newsroom({ outlet, newsrooms, outlets, stream }: {
  readonly outlet: OutletDto
  readonly newsrooms: readonly OutletDto[]
  readonly outlets: readonly OutletDto[]
  readonly stream?: UseContentListOptions['stream']
}) {
  useChannelTitle(`${outlet.name} newsroom`)
  return (
    <PressFrame outlet={outlet}>
      <nav className={styles.nav} aria-label="Newsrooms">
        <ul className={styles.navList}>
          <li><Link className={styles.action} to="/press">The Wire Room</Link></li>
          {newsrooms.map(o => (
            <li key={o.id}>
              <Link
                className={styles.action}
                to={o.homeRoute}
                aria-current={o.id === outlet.id ? 'page' : undefined}
              >
                {o.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <main>
        <header className={styles.masthead}>
          <Letterhead
            name={outlet.name}
            logo={outlet.logo}
            address={letterheadAddressOf(outlet)}
            as="h1"
          />
        </header>
        <NewReleaseLink />
        <ReleaseList
          outletSlug={outlet.slug}
          outlets={outlets}
          stream={stream}
          emptyTitle="No releases yet"
          emptyText={`${outlet.name} has not issued a release.`}
        />
      </main>
    </PressFrame>
  )
}
