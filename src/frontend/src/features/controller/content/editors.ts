/**
 * features/controller/content/editors.ts
 * ---------------------------------------------------------------------------
 * THE ONE PLACE kind editors are imported, so they are registered whenever `/staff/content` loads
 * (`ContentAuthoringRoute` imports this file for its side effects). STAFF world, no UI.
 *
 * Each channel story that ships a kind editor adds ONE import line here, e.g.
 *
 *   import '@/features/channels/news/staff/registerArticleEditor'
 *
 * and that module calls `registerContentKindEditor('article', ArticleEditor)` at its top level
 * (see `README.md`). Nothing else in this folder names a channel, which keeps the seam one-way:
 * channels depend on this folder's barrel; this folder depends on no channel.
 *
 * A kind with no import here shows "No editor for this kind" until its channel story lands, and the
 * lifecycle actions (publish, schedule, retract, restore, delete, feature) work without one.
 */

import './article/registerArticleEditor'
import '@/features/weather/staff/register'
import './editors/release/registerReleaseEditor'
