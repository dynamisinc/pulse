/**
 * features/weather/staff/register.ts
 * ---------------------------------------------------------------------------
 * Registers the two weather kind editors with the F17 authoring shell (weather-source story 11;
 * channels-foundation FC-8, FU-6). Imported ONCE, for its side effect, from
 * `features/controller/content/editors.ts` (the orchestrator adds the line). STAFF world, no UI.
 *
 *   weather_product  ProductEditor, `ownsDeliveryOptions: true`: the shell hides its generic
 *                    "Raise alert / Post" block in the publish and schedule dialogs and
 *                    sends no `PublishOptions`; the editor's payload `delivery` block is what the
 *                    server resolves at publish (FC-7a, `PublishOptionsResolver`: a persisted
 *                    schedule-time option set, if any, outranks it, see `kindEditors.ts`).
 *   forecast         ForecastEditor, no delivery of its own (a forecast raises no alert and posts
 *                    nothing by default, story 04), so the shell's generic block applies.
 *
 * `isReadyToPublish` is the SAME client validation the editors show (story 01's rules), so a draft
 * the server would refuse never opens the Publish or Schedule dialog. `suggestAlert` is omitted:
 * the product's alert is chosen in the editor, not suggested by the shell.
 */

import { registerContentKindEditor } from '@/features/controller/content'
import { ForecastEditor } from './ForecastEditor'
import { ProductEditor } from './ProductEditor'
import { forecastReadiness } from './model/forecastModel'
import { productReadiness } from './model/productModel'
// Mock mode: makes the timeline's demo items findable by id on a fresh load of Channel content.
import './timeline/weatherTimelineMock'

registerContentKindEditor('weather_product', ProductEditor, {
  ownsDeliveryOptions: true,
  isReadyToPublish: productReadiness,
})

registerContentKindEditor('forecast', ForecastEditor, {
  isReadyToPublish: forecastReadiness,
})
