/**
 * Help for the staff pages (#960, #961): what each page is for, in words that match the user guide.
 * `helpContent.test.ts` fails when a page has no help, a term is not in the glossary, or a guide
 * link points at a heading that is gone. STAFF world only: nothing here may break the fiction.
 */

import type { StaffSurfaceRole } from '@/features/app-shell'

const GUIDE_URL = 'https://github.com/dynamisinc/pulse/blob/main/docs/guide'

/** Short forms of the entries in `docs/guide/glossary.md`, under the same names. */
export const HELP_GLOSSARY = {
  'AI engine': 'Drafts posts for personas while the exercise runs. Drafts go to the review queue.',
  'Alert bar': 'The band across the top of every player screen. Its alerts can be info, advisory or emergency.',
  'Build': 'The first exercise state. You are preparing content and players cannot get in.',
  'Channel': 'One part of the player world, such as Social, Portal, News or Weather.',
  'Compliance chrome': 'The exercise markings on every player screen: the banners and the EXERCISE watermark.',
  'EndEx': 'The end of the exercise. Players keep a read-only view.',
  'Inject': 'A planned piece of scenario content on the run sheet. A controller fires it by hand.',
  'Invite link': 'The one-time link a new member of staff opens to choose a password. It works for 7 days.',
  'Lead controller': 'The one controller who can raise the AI engine settings. A planner chooses them.',
  'Pause tiers': 'Three levels of hold: Pause injects, Pause engine and Freeze world.',
  'Persona': 'A fictional account in the exercise world, such as a resident, an agency or a reporter.',
  'Personal link': 'A player’s own sign-in link. Opening it signs them in with nothing to type.',
  'Review queue': 'The list of AI engine drafts waiting for a controller.',
  'Run sheet': 'The ordered list of injects, with each one’s planned scenario time and status.',
  'Scenario time': 'The exercise’s own clock. Players only ever see scenario time.',
  'Staged': 'Players can sign in, but the scenario has not started.',
  'Today\'s word': 'One word for the whole exercise, for one day. Players sign in with it and their sign-in name.',
  'Verified account': 'A persona with a verified mark. Players should notice when a lookalike has none.',
  'View-only code': 'A shared code that lets observers read the feed. They cannot post.',
} as const

export type HelpTerm = keyof typeof HELP_GLOSSARY

export interface HelpText {
  /** One sentence: what the page or control is for. */
  summary: string
  /** Two or three sentences: what you do here. */
  details: string
  terms?: readonly HelpTerm[]
  /** What it means for one role, shown only to that role. */
  roleTips?: Partial<Record<StaffSurfaceRole, string>>
  /** The guide file and heading, for example `planner-guide.md#people-directory`; absent when it has none yet. */
  guide?: string
}

const VIEW_ONLY = 'You can read everything here. The controls that change the exercise are not shown to evaluators.'
const PLANNER_SETUP =
  'You can make changes here until the exercise is staged. After that, controllers take over.'

/** Page help by staff route id. */
export const PAGE_HELP: Readonly<Record<string, HelpText>> = {
  'exercise-management': {
    summary: 'Every exercise your organization owns.',
    details:
      'See each exercise’s state, web address and creation date. What you can do with one depends on its state ' +
      'and your role.',
    terms: ['Build', 'Staged', 'EndEx'],
    roleTips: {
      orgAdmin: 'You create exercises here. To work inside one, you need a role on it.',
      planner: 'You can rename, duplicate and archive the exercises you plan. An org admin creates new ones.',
      controller: 'You can see the list. An org admin or a planner makes changes.',
    },
    guide: 'planner-guide.md#exercise-management',
  },
  'planner-workspace': {
    summary: 'Set up one exercise: the one you are signed in to.',
    details:
      'Work through the sections on the left. Readiness shows what is still missing before you can stage the ' +
      'exercise and let players in.',
    terms: ['Staged', 'Channel', 'Compliance chrome', 'Lead controller'],
    guide: 'planner-guide.md#exercise-settings',
  },
  'participant-admin': {
    summary: 'Everyone who can sign in to this exercise as a player.',
    details:
      'Add people, choose the account each one posts as, and get them signed in with a personal link, a printed ' +
      'card or today’s word.',
    terms: ['Personal link', 'Today\'s word', 'View-only code', 'Persona'],
    guide: 'planner-guide.md#adding-players-to-the-roster',
  },
  'controller-console': {
    summary: 'Run the exercise from here.',
    details:
      'Live world shows every post as it happens. The run sheet holds your planned injects. The review queue holds ' +
      'AI drafts waiting for a decision.',
    terms: ['Inject', 'Run sheet', 'Review queue', 'Pause tiers', 'AI engine'],
    roleTips: {
      controller: 'Nothing on the run sheet fires by itself. You fire each inject when the time is right.',
      evaluator: VIEW_ONLY,
      planner: 'You can edit the run sheet and personas here. Only controllers start, fire, pause and end.',
    },
    guide: 'controller-guide.md#console-tour',
  },
  'channel-content': {
    summary: 'Write and publish news articles, weather products and other channel content.',
    details:
      'Start a new item, check it in Preview as participant, then publish it, schedule it or add it to the inject ' +
      'queue.',
    terms: ['Channel', 'Alert bar', 'Scenario time'],
    roleTips: {
      planner: PLANNER_SETUP,
      evaluator: VIEW_ONLY,
    },
    guide: 'controller-guide.md#weather-authoring',
  },
  'direct-messages': {
    summary: 'Private messages between players and personas.',
    details:
      'Conversations marked Needs reply come first. Players are told that exercise staff can read their messages.',
    terms: ['Persona'],
    roleTips: {
      controller: 'You answer as a persona. You cannot answer for a persona a player holds.',
      evaluator: 'You can read every conversation, but not reply.',
    },
    guide: 'controller-guide.md#direct-messages',
  },
  'evaluator-dashboard': {
    summary: 'Everything that happened in the exercise, newest first.',
    details:
      'Posts, takedowns, published content, alerts and fired injects, each with scenario time and the real time. ' +
      'Filter by channel, origin or time, or search the text. New rows appear by themselves.',
    terms: ['Scenario time', 'Inject'],
    roleTips: {
      evaluator:
        'On the Timeline you can add a note to a post or to the current moment, as Strength, Improvement or ' +
        'Observation. Only evaluators see notes, and they cannot be edited or deleted.',
    },
    guide: 'controller-guide.md#console-tour',
  },
  'exercise-report': {
    summary: 'A printable record of the exercise.',
    details:
      'It holds the main numbers, response times and every post, in scenario time. It shows who really wrote each ' +
      'post, so do not hand it to players during the exercise.',
    terms: ['Scenario time', 'Verified account'],
    guide: 'controller-guide.md#exercise-report-save-as-pdf',
  },
  'weather-zones': {
    summary: 'The places weather products are issued for.',
    details: 'A watch, warning or advisory needs at least one zone. Players see the zone names.',
    roleTips: {
      controller: 'Add the zones before you write a weather product.',
      planner: `Add the zones before you write a weather product. ${PLANNER_SETUP}`,
      evaluator: VIEW_ONLY,
    },
    guide: 'controller-guide.md#to-write-a-weather-product',
  },
  'weather-timeline': {
    summary: 'What weather plays out in each zone, and when.',
    details:
      'Items are grouped by zone, earliest first. The Now line is the exercise clock. While it says Clock frozen, ' +
      'scheduled items do not publish.',
    terms: ['Scenario time'],
    roleTips: { planner: PLANNER_SETUP, evaluator: VIEW_ONLY },
    guide: 'controller-guide.md#weather-timeline',
  },
  'org-people-directory': {
    summary: 'Everyone in your organization who works on exercises.',
    details:
      'Invite staff, reset a password, and make someone an org admin. A person’s role on one exercise is set in ' +
      'that exercise’s settings, under Staff.',
    terms: ['Invite link'],
    guide: 'planner-guide.md#people-directory',
  },
  'persona-library': {
    summary: 'Your organization’s reusable personas.',
    details:
      'Write a persona once and start from it in any exercise. Archiving one does not affect the personas already ' +
      'made from it.',
    terms: ['Persona', 'Verified account'],
    roleTips: {
      controller: 'You can read the library. Org admins and planners change it.',
      evaluator: 'You can read the library. Org admins and planners change it.',
    },
    guide: 'planner-guide.md#the-persona-library',
  },
  'portal-setup': {
    summary: 'The front page players open: its masthead, modules and resources.',
    details: 'You can add starter stories too, so the News pages are not empty when players arrive.',
    terms: ['Channel'],
    guide: 'planner-guide.md#portal-setup',
  },
  'top-stories-board': {
    summary: 'Which news stories the portal leads with.',
    details: 'Pin a story to keep it in place, or change the order. Players see the change on the portal.',
    terms: ['Channel'],
    roleTips: { planner: PLANNER_SETUP },
    guide: 'planner-guide.md#portal-setup',
  },
  'press-approval': {
    summary: 'Whether press releases written by players need approval before they publish.',
    details: 'It also shows who approves for each organization.',
    terms: ['Channel'],
    roleTips: {
      controller: 'You choose whether approval is on, and who approves.',
      planner: 'You can see these settings. Only controllers change them.',
      evaluator: VIEW_ONLY,
    },
  },
}

const EVALUATOR_SEES = 'You can see the current setting, but not change it. This console is view only for you.'

/** Help on single controls (#962), by an id of its own. */
export const CONTROL_HELP = {
  autonomy: {
    title: 'Autonomy',
    summary: 'How much the AI engine may do without a person.',
    details:
      'With Suggest, every draft waits for a controller. With Delayed-auto, each draft shows a countdown, and is ' +
      'held for you when it ends. It posts by itself only while Swamped mode is on.',
    terms: ['Review queue', 'Lead controller'],
    roleTips: {
      controller: 'Any controller can lower it. Only the lead controller can raise it.',
      planner: 'You can see the current setting. Only controllers change it.',
      evaluator: EVALUATOR_SEES,
    },
    guide: 'controller-guide.md#autonomy-suggest-and-delayed-auto',
  },
  'review-queue': {
    title: 'Review queue',
    summary: 'AI drafts waiting for a decision. Players see none of them yet.',
    details:
      'Approve publishes a draft under its persona. Veto discards it. Edit lets you rewrite it first. Re-roll asks ' +
      'for another one. A draft whose countdown ends is held for you, unless Swamped mode is on.',
    terms: ['Persona'],
    roleTips: {
      controller: 'Any controller can decide on any draft.',
      planner: 'You can read the drafts. Only controllers decide on them.',
      evaluator: 'You can read the drafts, but not decide on them. This console is view only for you.',
    },
    guide: 'controller-guide.md#the-review-queue',
  },
  'pause-tiers': {
    title: 'Pause tiers',
    summary: 'Three levels of hold, from the lightest to a full stop.',
    details:
      'Pause injects suspends bursts, and you can still fire by hand. Pause engine stops new AI drafts. Players ' +
      'notice neither. Freeze world stops injects, white noise, new AI drafts and the scenario clock, and players ' +
      'see a holding page. Posting as a persona and approving a draft still publish.',
    terms: ['Inject', 'AI engine', 'Scenario time'],
    guide: 'controller-guide.md#the-three-tiers',
  },
  escalation: {
    title: 'Escalation',
    summary: 'How intense the storyline is now, and how intense you want it to get.',
    details:
      'Set a target on the track, and the AI engine moves the storyline toward it while the storyline is escalating ' +
      'or at its peak. It does not jump there.',
    terms: ['AI engine'],
    guide: 'controller-guide.md#steering-a-storyline',
  },
  'day-word': {
    title: 'Today’s word',
    summary: 'One word that lets every player sign in for one day.',
    details:
      'Players type it with their own sign-in name. Pulse shows a new word once only, so write it down. Changing it ' +
      'signs nobody out. Observers use the view-only code instead, which Dynamis support sets up.',
    terms: ['Personal link', 'View-only code'],
    guide: 'planner-guide.md#setting-todays-word',
  },
} as const satisfies Record<string, HelpText & { title: string }>

export type HelpControlId = keyof typeof CONTROL_HELP

/** The address of a {@link HelpText.guide} reference. */
export const guideUrl = (reference: string) => `${GUIDE_URL}/${reference}`
