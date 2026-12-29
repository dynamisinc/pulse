/**
 * features/controller/directMessages/StaffDmListingProbe.tsx
 * ---------------------------------------------------------------------------
 * The registry entry's `availability` probe: renders nothing, and tells the surface launcher
 * whether to list the Direct messages page. It is mounted only for roles the entry allows.
 */

import { useEffect } from 'react'
import { useOptionalExerciseContext } from '@/core/exerciseContext'
import { useStaffDmAvailability } from './useStaffDmAvailability'

interface ProbeProps {
  onChange: (available: boolean) => void
}

function Probe({ onChange }: ProbeProps) {
  const available = useStaffDmAvailability().status === 'available'
  useEffect(() => {
    onChange(available)
  }, [available, onChange])
  return null
}

export function StaffDmListingProbe({ onChange }: ProbeProps) {
  // No exercise (org scope) means no direct messages.
  return useOptionalExerciseContext() === undefined ? null : <Probe onChange={onChange} />
}
