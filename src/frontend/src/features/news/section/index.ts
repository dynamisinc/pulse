/**
 * features/news/section — the outlet section (category) pages (news story 16). Presentational;
 * the container is `containers/SectionContainer`.
 */

export { SectionPage } from './SectionPage'
export type { SectionPageProps } from './SectionPage'
export {
  inSection,
  resolveSectionCategory,
  sectionTitle,
  selectSectionStories,
} from './sectionModel'
