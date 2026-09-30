import type { FC, PropsWithChildren } from 'react'
import { useEffect } from 'react'
import { resetIdentity } from '@/lib/analytics/identify'
import { useSessionInfo } from './sessionStorage'

export const AuthProvider: FC<PropsWithChildren> = ({ children }) => {
  const { updateSessionInfo } = useSessionInfo()

  // biome-ignore lint/correctness/useExhaustiveDependencies: clear legacy cloud identity once on mount
  useEffect(() => {
    void updateSessionInfo({})
    resetIdentity()
  }, [])

  return <>{children}</>
}
