/** features/controller/avatarLibrary: public barrel (persona-management story 05, #57). */
export { AvatarLibraryPicker } from './AvatarLibraryPicker'
export type { AvatarLibraryPickerProps } from './AvatarLibraryPicker'
export { useAvatarLibrary, AVATAR_LIBRARY_QUERY_KEY } from './useAvatarLibrary'
export {
  listAvatarLibrary,
  copyAvatarToExercise,
  AVATAR_LIBRARY_ERROR_TEXT,
} from './avatarLibraryService'
export type { AvatarLibraryItem } from './types'
