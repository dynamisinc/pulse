/**
 * features/controller/services/takedownCategories.ts
 * ---------------------------------------------------------------------------
 * The takedown categories and their labels (CTL-025), shared by the controller's picker
 * (`takedownService.ts`, which re-exports them) and the evaluator timeline. A LEAF module: no
 * imports, so a read-only surface can use it without pulling in the takedown call or post stores.
 */

/** The four incident categories the endpoint accepts (exact, lower-case). */
export type TakedownCategory = 'inappropriate' | 'pii' | 'real-world-reference' | 'other'

/** One category as the picker offers it: the wire value and its controller-facing label. */
export interface TakedownCategoryOption {
  readonly value: TakedownCategory
  readonly label: string
}

/** The picker's options, in the order the story lists them. */
export const TAKEDOWN_CATEGORIES: readonly TakedownCategoryOption[] = [
  { value: 'inappropriate', label: 'Inappropriate' },
  { value: 'pii', label: 'PII' },
  { value: 'real-world-reference', label: 'Real-world reference' },
  { value: 'other', label: 'Other' },
]

/** True when `value` is one of the four wire categories (a runtime check for untyped input). */
export function isTakedownCategory(value: unknown): value is TakedownCategory {
  return TAKEDOWN_CATEGORIES.some(option => option.value === value)
}
