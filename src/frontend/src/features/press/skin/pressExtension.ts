/**
 * features/press/skin/pressExtension.ts
 * The `ext.press` skin schema (press-room story 09; FC-8a): the flat letterhead keys an org
 * newsroom outlet's `skinOverrides` may carry (F03 allowlists the namespace; the server writes
 * them, `PressLetterhead.cs`). Undeclared keys are dropped. World: participant.
 */

import type { SkinExtensionSchema } from '@/features/channels/skin'
import { LETTERHEAD_EXT_KEYS, PRESS_LIMITS } from '../contract/vocabulary'

export const PRESS_SKIN_EXTENSION: SkinExtensionSchema = {
  keys: Object.fromEntries(
    LETTERHEAD_EXT_KEYS.map(key => [
      key,
      { type: 'string', maxLength: PRESS_LIMITS.letterheadAddressMaxLength } as const,
    ]),
  ),
}
