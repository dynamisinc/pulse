import { consoleChrome as chrome } from './consoleChrome'

/**
 * `sx` for COBRA secondary and link buttons placed on the console's dark surfaces. Their default
 * ink is COBRA's navy blue, made for light pages: about 2:1 on `card` or `panel`, so "Resume" and
 * "Cancel" were all but invisible. `ink` is 15:1.
 */
export const darkSecondaryButtonSx = {
  color: chrome.ink,
  borderColor: chrome.inkFaint,
  '&:hover': { borderColor: chrome.blue, background: 'transparent' },
  '&.Mui-disabled': { color: chrome.inkFaint, borderColor: chrome.line },
} as const

export const darkLinkButtonSx = {
  color: chrome.ink,
  '&:hover': { color: chrome.ink, background: chrome.line },
} as const
