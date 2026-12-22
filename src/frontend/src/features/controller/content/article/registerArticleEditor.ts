/**
 * features/controller/content/article/registerArticleEditor.ts
 * ---------------------------------------------------------------------------
 * Registers the article editor with the authoring shell (news-network story 17, FC-8). Imported
 * once,
 * for its side effect, from `../editors.ts`. STAFF world, no UI.
 *
 *  - `isReadyToPublish`: headline, outlet, a non-empty body, and alt text on every hero / inline
 *    media entry (`articleModel.articleReadiness`). The shell shows the message and does not open
 *    Publish / Schedule until it passes.
 *  - `suggestAlert`: mirrors the server descriptor (`ArticleKindDescriptor.SuggestAlert`): an
 *    `advisory` ONLY when the payload carries a breaking banner, else nothing. A suggestion only;
 *    the alert stays unchecked and nothing raises it (NWS-012).
 *  - `ownsDeliveryOptions` is NOT set: an article uses the shell's generic alert / paired-post
 *  block.
 */

import type { ChannelContentStaffDto } from '@/features/channels/contract'
import { registerContentKindEditor } from '../kindEditors'
import { ArticleEditor } from './ArticleEditor'
import { articleReadiness, readPayload } from './articleModel'

export function suggestArticleAlert(item: ChannelContentStaffDto): { severity: 'advisory' } | null {
  return readPayload(item.payload).breaking.trim() === '' ? null : { severity: 'advisory' }
}

registerContentKindEditor('article', ArticleEditor, {
  isReadyToPublish: articleReadiness,
  suggestAlert: suggestArticleAlert,
})
