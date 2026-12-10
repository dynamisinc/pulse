/**
 * features/news/article/headModel.ts
 * ---------------------------------------------------------------------------
 * Pure helpers for the head block (news-network 04): the skin-formatted byline and
 * the wire dateline place. No React, no time: dates are `ScenarioDateline`'s job.
 */

import type { ChannelContentDto } from '@/features/channels'

/**
 * `skin.byline.format` with `{name}` replaced by the byline name. Org and staff bylines are
 * legal ("BY THE NATIONAL WIRE", "By Scoop Staff"), so the name is used as authored. An
 * absent or blank byline returns `null`: the head block renders nothing, no placeholder.
 */
export function formatByline(
  byline: ChannelContentDto['byline'],
  format: string,
): string | null {
  const name = byline?.name.trim() ?? ''
  if (name === '') return null
  const text = (format.includes('{name}') ? format.replaceAll('{name}', () => name) : name).trim()
  return text === '' ? null : text
}

/**
 * The wire dateline place ("FAIRHAVEN, Fulton County (NW) —") from `payload.dateline`, or
 * `null` when the kind payload carries none (or something that is not a string).
 */
export function datelinePlace(payload: ChannelContentDto['payload']): string | null {
  const value = payload.dateline
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text === '' ? null : text
}

/** The `ext.news.kickerCase` value, or `'none'` when absent or not one of the known cases. */
export function kickerCase(
  ext: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
): 'none' | 'uppercase' | 'small-caps' {
  const value = ext?.news?.kickerCase
  return value === 'uppercase' || value === 'small-caps' ? value : 'none'
}
