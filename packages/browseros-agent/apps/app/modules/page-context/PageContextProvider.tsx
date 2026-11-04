import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { LocalPageContextClient } from '@/lib/page-context/client'
import type { PageContextSnapshot } from '@/lib/page-context/types'

interface PageContextValue {
  snapshot?: PageContextSnapshot
  error?: string
  bind(tabIds: number[]): void
  refresh(): void
  read: LocalPageContextClient['read']
}

const PageContext = createContext<PageContextValue | undefined>(undefined)

/** Mount at the panel root, above routes and chat providers. */
export function PageContextProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<PageContextSnapshot>()
  const [error, setError] = useState<string>()
  const client = useRef<LocalPageContextClient | undefined>(undefined)
  useEffect(() => {
    const connection = new LocalPageContextClient((value) => {
      setSnapshot(value)
      setError(undefined)
    }, setError)
    client.current = connection
    void connection.start().catch(() => setError('无法初始化本地页面绑定'))
    return () => connection.stop()
  }, [])
  return (
    <PageContext.Provider
      value={{
        snapshot,
        error,
        bind: (tabIds) => client.current?.bind(tabIds),
        refresh: () => client.current?.refresh(),
        read: (tabId) =>
          client.current?.read(tabId) ?? Promise.resolve(undefined),
      }}
    >
      {children}
    </PageContext.Provider>
  )
}

export function usePageContext() {
  const context = useContext(PageContext)
  if (!context) throw new Error('usePageContext requires PageContextProvider')
  return context
}
