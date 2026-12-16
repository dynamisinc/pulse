/**
 * Weather story 11: the editors are registered by the console's own import point. Importing
 * `controller/content/editors` (what `/staff/content` loads) must register both weather kinds,
 * without this folder's `./register` being imported by the test itself.
 */
import { describe, expect, it } from 'vitest'
import '@/features/controller/content/editors'
import { getContentKindEditor } from '@/features/controller/content/kindEditors'
import { ForecastEditor } from './ForecastEditor'
import { ProductEditor } from './ProductEditor'

describe('registration through the console import point', () => {
  it('registers the product and forecast editors', () => {
    expect(getContentKindEditor('weather_product')?.component).toBe(ProductEditor)
    expect(getContentKindEditor('forecast')?.component).toBe(ForecastEditor)
  })
})
