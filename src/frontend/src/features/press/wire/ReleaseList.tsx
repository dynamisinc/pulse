/**
 * features/press/wire/ReleaseList.tsx
 * ---------------------------------------------------------------------------
 * The live release list behind the wire and each newsroom (press-room story 09; PRS-010/012):
 * `useContentList` (F15, no exercise id, XC-001) newest first as the server orders it by
 * `publishedScenarioTime`, live publish / revise / retract through `useChannelStream`, arrivals
 * announced politely and held while the reader has scrolled, a staged empty state and older
 * pages on request. Mount it keyed by its filter so no held state crosses a change.
 *
 * `lead` renders above the public rows (the wire's author-only scheduled rows). A release that
 * is already public never also shows as scheduled.
 *
 * World: participant. No COBRA, no MUI.
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowUp } from '@fortawesome/free-solid-svg-icons'
import {
  ChannelNotFound,
  LiveRegionAnnouncer,
  useContentList,
  type OutletDto,
  type UseContentListOptions,
} from '@/features/channels'
import { useDeskArrivals } from '../approval/deskAnnounce'
import { PressErrorBody } from '../shared/PressStates'
import styles from '../shared/press.module.css'
import { ReleaseRow } from './ReleaseRow'
import { useHeldArrivals, useListArrivals } from './useHeldArrivals'

export interface ReleaseListProps {
  readonly outletSlug?: string
  readonly outlets: readonly OutletDto[]
  readonly emptyTitle: string
  readonly emptyText: string
  /** Rows before the public ones, given the ids already public. */
  readonly lead?: (publicPermalinks: ReadonlySet<string>) => ReactNode
  /** Test seam: an injected stream connection (stable identity). */
  readonly stream?: UseContentListOptions['stream']
}

const NOUN = { one: 'release', other: 'releases' } as const

const OLDER_FAILED = 'Older releases did not load.'

/**
 * The list's one polite region; the desk's approval arrivals (story 10) and a failed request for
 * older releases are spoken in it too.
 */
function ListAnnouncer({ arrivals, olderFailed }: {
  readonly arrivals: number
  readonly olderFailed: boolean
}) {
  const [said, setSaid] = useState('')
  // A repeat of identical text is skipped by screen readers: alternate a trailing space.
  const announce = useCallback((text: string) => {
    setSaid(previous => (previous === text ? `${text}\u00a0` : text))
  }, [])
  useDeskArrivals(announce)
  useEffect(() => {
    if (olderFailed) announce(OLDER_FAILED)
  }, [olderFailed, announce])
  return <LiveRegionAnnouncer arrivals={arrivals} noun={NOUN} extra={said} />
}

export function ReleaseList({
  outletSlug, outlets, emptyTitle, emptyText, lead, stream,
}: ReleaseListProps) {
  const list = useContentList({ channelId: 'press', outletSlug }, { stream })
  const ready = list.status === 'ready'
  const { shown, heldCount, firstHeldId, merge } = useHeldArrivals(list.items, ready)
  const arrivals = useListArrivals(list.items, ready)
  // After "Show N new releases" the button is gone: focus goes to the first row it revealed.
  const listRef = useRef<HTMLUListElement>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (focusId === null) return
    const link = listRef.current
      ?.querySelector<HTMLElement>(`[data-release-id="${CSS.escape(focusId)}"] h2 a`)
    if (!link) return
    link.focus({ preventScroll: true })
    setFocusId(null)
  }, [focusId, shown])

  if (list.status === 'not-found') return <ChannelNotFound />
  if (list.status === 'error') return <PressErrorBody as="h2" onRetry={() => void list.refetch()} />

  const leading = lead?.(new Set(list.items.map(i => i.permalink)))
  return (
    <>
      <ListAnnouncer
        arrivals={arrivals}
        // False while a retry is in flight, so a second failure is said again.
        olderFailed={list.isFetchNextPageError && !list.isFetchingNextPage}
      />
      {heldCount === 0
        ? null
        : (
          <button
            type="button"
            className={`${styles.button} ${styles.heldPill}`}
            onClick={() => {
              setFocusId(firstHeldId)
              merge()
              window.scrollTo?.({ top: 0 })
            }}
          >
            <FontAwesomeIcon icon={faArrowUp} aria-hidden="true" />
            <span>{`Show ${heldCount} new ${heldCount === 1 ? NOUN.one : NOUN.other}`}</span>
          </button>
        )}
      <div aria-busy={list.status === 'loading'}>
        {list.status === 'loading'
          // Not a live region of its own: the page has one.
          ? <p className={styles.state}>Opening the wire</p>
          : (
            <Fragment>
              {leading}
              {shown.length === 0
                ? (
                  <section className={styles.state} data-testid="press-empty">
                    <h2 className={styles.stateTitle}>{emptyTitle}</h2>
                    <p>{emptyText}</p>
                  </section>
                )
                : (
                  <ul ref={listRef} className={styles.list}>
                    {shown.map(item => (
                      <li key={item.id} data-release-id={item.id}>
                        <ReleaseRow
                          item={item}
                          logo={outlets.find(o => o.id === item.outlet.id)?.logo ?? null}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              {list.isFetchNextPageError
                ? <p className={styles.loadError}>{OLDER_FAILED}</p>
                : null}
              {list.hasNextPage
                ? (
                  <button
                    type="button"
                    className={styles.button}
                    disabled={list.isFetchingNextPage}
                    onClick={() => void list.fetchNextPage()}
                  >
                    {list.isFetchingNextPage
                      ? 'Loading older releases'
                      : list.isFetchNextPageError ? 'Retry older releases' : 'Older releases'}
                  </button>
                )
                : null}
            </Fragment>
          )}
      </div>
    </>
  )
}
