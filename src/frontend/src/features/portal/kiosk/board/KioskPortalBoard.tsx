/**
 * features/portal/kiosk/board/KioskPortalBoard.tsx
 * ---------------------------------------------------------------------------
 * The kiosk-lite portal board (exercise-portal story 19, #783; PRT-040 lite,
 * NFR-002/008, COR-053, XC-001): ONE big-screen composition of the portal for a
 * wall display, the content of story 18's `KioskFrame`.
 *
 *   masthead name ............................... active-alert count
 *   lead story (hero + headline) | three more  |  weather tile
 *   trending | latest Pulse post | latest release  (size="display")
 *
 * NOT INTERACTIVE. No link, button or tab stop: headlines are text. No write,
 * no telemetry. No second alert surface: the alert COUNT only; the shell bar
 * carries the alerts.
 *
 * WHAT SHOWS. A block is mounted only when its module is in `portal.modules`
 * and its source channel is on (F08), and drawn only when its hook has content.
 * `loading`, `empty` and `error` draw NOTHING, so a failed read drops out and
 * the rest reflows: no error chrome on the TV. A retracted story, release or
 * weather product leaves with its frame, or the block drops if the read after a stream
 * gap fails. The Pulse blocks have no stream here: a takedown arrives with the 30 s
 * re-read (up to 30 s later), and if that read fails or hangs they drop out.
 *
 * The frame draws the scenario dateline and asks the shell for the kiosk
 * variant (which draws the EXERCISE chip and, being no affordance variant,
 * opens no social arrival stream: the Pulse blocks follow by re-reading).
 * World: participant. Portal skin, CSS module; no COBRA, no MUI.
 */

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { faCircleCheck, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  ContentMedia,
  ScenarioDateline,
  useSkin,
  type ChannelContentSummaryDto,
} from '@/features/channels'
import { useEnabledChannels } from '@/features/channels/routing'
import { useActiveAlerts } from '@/features/participant-shell/components/AlertBar/useActiveAlerts'
import { WeatherWidgetTile } from '@/features/weather/widget'
import type { UseWeatherSummaryResult } from '@/features/weather/hooks/useWeatherSummary'
import { PORTAL_MODULE_CHANNELS, type PortalDto, type PortalModuleId } from '../../contract'
import { PORTAL_FALLBACK_NAME } from '../../masthead'
import { usePressLatest } from '../../modules/pressLatest/usePressLatest'
import { useSocialExcerpt } from '../../modules/socialStream/useSocialExcerpt'
import { useTrendingExcerpt } from '../../modules/socialStream/useTrendingExcerpt'
import { storyStill } from '../../modules/topStories/storyStill'
import { useTopStories } from '../../modules/topStories/useTopStories'
import { PortalSkinScope } from '../../skin'
import { useBoardScale } from './boardScale'
import { useHeadlineSize } from './headlineSize'
import { kioskVars } from './kioskTokens'
import styles from './KioskPortalBoard.module.css'

export interface KioskPortalBoardProps {
  readonly portal: PortalDto
}

/** The lead plus three. */
const BOARD_STORY_COUNT = 4
const BOARD_TRENDING_SIZE = 4

const authored = (text: string | null): text is string => text !== null && text.trim() !== ''

function StoryMeta({ story, kicker }: {
  readonly story: ChannelContentSummaryDto
  readonly kicker?: string | null
}) {
  return (
    <p className={styles.meta}>
      {kicker !== undefined && authored(kicker) && <span className={styles.kicker}>{kicker}</span>}
      <span>{story.outlet.name}</span>
      <ScenarioDateline
        scenarioTime={story.publishedScenarioTime}
        updatedScenarioTime={story.updatedScenarioTime}
        format="relative"
      />
    </p>
  )
}

function TopStoriesBlocks() {
  const { status, stories } = useTopStories()
  const [lead, ...rest] = stories.slice(0, BOARD_STORY_COUNT)
  if (status !== 'ready' || lead === undefined) return null
  const still = storyStill(lead.hero)
  return (
    <>
      <section className={styles.lead} aria-label="Top story">
        {/* Keyed by story: a new lead fades in; a revision updates in place. */}
        <article key={lead.id} className={styles.fade} data-testid="board-lead">
          {still && (
            // A fixed-height crop, so the headline under it always keeps its room.
            <div className={styles.hero}>
              <ContentMedia media={still} watermark showCaption={false} />
            </div>
          )}
          <h2 className={styles.leadHeadline}>{lead.headline}</h2>
          <StoryMeta story={lead} kicker={lead.kicker} />
        </article>
      </section>
      {rest.length > 0 && (
        <section className={styles.more} aria-labelledby="board-more-heading">
          <h2 id="board-more-heading" className={styles.srOnly}>More stories</h2>
          <ul className={styles.moreList} role="list">
            {rest.map(story => (
              <li key={story.id} className={styles.fade} data-testid="board-story">
                <h3 className={styles.headline}>{story.headline}</h3>
                <StoryMeta story={story} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/** The shell bar is the alert surface; this is only how many it is showing. */
function AlertCount() {
  const count = useActiveAlerts().length
  // Nothing at zero: an unread alert set also reads as zero, and "none" would be a claim.
  if (count === 0) return null
  // "Above" points at the bar, which this counts; the weather tile's own "alerts in
  // effect or pending" counts weather products, a different set.
  return (
    <p className={styles.alertCount} data-testid="board-alert-count">
      <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
      <span>{`${count} ${count === 1 ? 'alert' : 'alerts'} above`}</span>
    </p>
  )
}

/** The weather desk's own tile: verbatim headline, fail closed (D4-010). */
function WeatherBlock() {
  const [status, setStatus] = useState<UseWeatherSummaryResult['status']>('loading')
  const ref = useRef<HTMLElement>(null)
  const size = useHeadlineSize(ref)
  return (
    // The tile stays mounted while hidden: it does the read and reports the status.
    <section
      ref={ref}
      className={styles.weather}
      data-headline-size={size}
      aria-labelledby="board-weather-heading"
      hidden={status !== 'ready'}
      data-testid="board-weather"
    >
      <h2 id="board-weather-heading" className={styles.srOnly}>Weather</h2>
      <WeatherWidgetTile size="display" onStatus={next => setStatus(next)} />
    </section>
  )
}

function StripSection({ id, title, className, children }: {
  readonly id: string
  readonly title: string
  readonly className: string | undefined
  readonly children: ReactNode
}) {
  return (
    <section className={className} aria-labelledby={id} data-testid={id}>
      <h2 id={id} className={styles.label}>{title}</h2>
      {children}
    </section>
  )
}

function TrendingBlock() {
  const { slots, status } = useTrendingExcerpt(BOARD_TRENDING_SIZE)
  if (status !== 'ready') return null
  return (
    <StripSection id="board-trending" title="Trending" className={styles.trending}>
      <ol className={styles.tags} role="list">
        {slots.map((topic, index) => (
          // A removed tag keeps its slot, so nothing else moves.
          <li
            key={topic ? topic.tag : `empty-${index}`}
            className={styles.tag}
            aria-hidden={topic ? undefined : true}
          >
            {topic?.display}
          </li>
        ))}
      </ol>
    </StripSection>
  )
}

/** The newest public post, coalesced by story 10's hook. */
function PulseBlock() {
  const { slots, status, paused, setPaused } = useSocialExcerpt()
  // A wall display has no Resume button, so it never inherits a pause.
  useEffect(() => {
    if (paused) setPaused(false)
  }, [paused, setPaused])
  if (status !== 'ready') return null
  const post = slots[0]
  return (
    <StripSection id="board-pulse" title="Latest on Pulse" className={styles.pulse}>
      {post && (
        <div key={post.id} className={styles.fade} data-testid="board-post">
          <p className={styles.meta}>
            <span className={styles.author}>{post.author.displayName}</span>
            {post.author.verified && (
              <span>
                <FontAwesomeIcon icon={faCircleCheck} aria-hidden="true" />
                <span className={styles.srOnly}>Verified account</span>
              </span>
            )}
            <span>@{post.author.handle}</span>
          </p>
          <p className={styles.postText}>{post.text}</p>
          <p className={styles.meta}>
            <ScenarioDateline scenarioTime={post.scenarioTime} format="relative" />
          </p>
        </div>
      )}
    </StripSection>
  )
}

function PressBlock() {
  const { status, releases } = usePressLatest()
  const release = releases[0]
  if (status !== 'ready' || release === undefined) return null
  return (
    <StripSection id="board-press" title="Press release" className={styles.press}>
      <div key={release.id} className={styles.fade} data-testid="board-release">
        <h3 className={styles.headline}>{release.headline}</h3>
        <StoryMeta story={release} />
      </div>
    </StripSection>
  )
}

function Board({ portal }: KioskPortalBoardProps) {
  const rootRef = useRef<HTMLElement>(null)
  const zoom = useBoardScale(rootRef)
  const { tokens } = useSkin()
  const enabled = useEnabledChannels()
  // While the enabled set is unknown, trust the server's list (as `PortalLayout` does).
  const has = (id: PortalModuleId): boolean =>
    portal.modules.some(module => module.id === id)
    && (enabled.status !== 'ready' || enabled.isEnabled(PORTAL_MODULE_CHANNELS[id]))

  return (
    <main
      ref={rootRef}
      className={styles.board}
      style={{ ...kioskVars(tokens.palette.accent), zoom } as CSSProperties}
      data-testid="kiosk-portal-board"
    >
      <header className={styles.masthead}>
        <h1 className={styles.name}>{portal.masthead.name.trim() || PORTAL_FALLBACK_NAME}</h1>
        <AlertCount />
      </header>
      <div className={styles.body}>
        <div className={styles.columns}>
          <div className={styles.stories}>{has('topStories') && <TopStoriesBlocks />}</div>
          <div className={styles.strip}>
            {has('trending') && <TrendingBlock />}
            {has('socialStream') && <PulseBlock />}
            {has('pressLatest') && <PressBlock />}
          </div>
        </div>
        {has('weather') && <WeatherBlock />}
      </div>
    </main>
  )
}

export function KioskPortalBoard({ portal }: KioskPortalBoardProps) {
  return (
    <PortalSkinScope skinOverrides={portal.skinOverrides}>
      <Board portal={portal} />
    </PortalSkinScope>
  )
}
