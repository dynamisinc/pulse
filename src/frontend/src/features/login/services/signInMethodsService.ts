/**
 * Which participant sign-in forms the exercise at this address allows (#577). Asked before
 * anyone has signed in, so no token is attached. The server refuses a switched-off method
 * whatever this page shows; hiding the form only spares people a way in that cannot work.
 *
 * World: PARTICIPANT. Pure data module.
 */

import { useQuery } from '@tanstack/react-query'
import type { AxiosRequestConfig } from 'axios'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { api, type PulseRequestFlags } from '@/core/services/api'

export interface ParticipantSignInMethods {
  readonly personalLink: boolean
  readonly dayWord: boolean
  readonly password: boolean
}

const NO_TOKEN: AxiosRequestConfig & PulseRequestFlags = { _pulseSkipAuthAttach: true }

/** Shown while loading and when the answer cannot be read: hiding a form that works is worse. */
export const ALL_SIGN_IN_METHODS: ParticipantSignInMethods = {
  personalLink: true,
  dayWord: true,
  password: true,
}

export async function getParticipantSignInMethods(): Promise<ParticipantSignInMethods> {
  if (USE_MOCK_DATA) return ALL_SIGN_IN_METHODS
  const { data } = await api.get<Partial<ParticipantSignInMethods> | null>(
    '/auth/participant/methods', NO_TOKEN)
  // Only an explicit `false` hides a form.
  return {
    personalLink: data?.personalLink !== false,
    dayWord: data?.dayWord !== false,
    password: data?.password !== false,
  }
}

/** Never throws and never blocks a render. */
export function useParticipantSignInMethods(): ParticipantSignInMethods {
  const { data } = useQuery({
    queryKey: ['login', 'participant-methods'],
    queryFn: getParticipantSignInMethods,
    retry: false,
  })
  return data ?? ALL_SIGN_IN_METHODS
}
