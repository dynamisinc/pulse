/**
 * features/press/skin — registers the final `wire-room` tokens and the `ext.press` schema
 * (press-room story 09, FU-1). Imported for its side effect by `features/press/index.ts` and by
 * the press pages. The foundation's stub is replaced once; re-importing is a no-op.
 *
 * World: participant.
 */

import { registerSkinExtension, registerSkinTokens } from '@/features/channels/skin'
import { PRESS_SKIN_EXTENSION } from './pressExtension'
import { WIRE_ROOM_SKIN_KEY, WIRE_ROOM_TOKENS } from './tokens'

registerSkinExtension('press', PRESS_SKIN_EXTENSION)
registerSkinTokens(WIRE_ROOM_SKIN_KEY, WIRE_ROOM_TOKENS)

export { PRESS_SKIN_EXTENSION, WIRE_ROOM_SKIN_KEY, WIRE_ROOM_TOKENS }
