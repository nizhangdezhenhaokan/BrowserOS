import { useEffect, useState } from 'react'

const storageKey = 'browseros.skill-center.folders'

interface SkillFolders {
  names: string[]
  assignments: Record<string, string>
}

function readFolders(): SkillFolders {
  try {
    const data: {
      names?: unknown
      assignments?: Record<string, unknown>
    } | null = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (Array.isArray(data?.names)) {
      const names = data.names.filter(
        (name: unknown): name is string => typeof name === 'string',
      )
      return {
        names,
        assignments: Object.fromEntries(
          Object.entries(data.assignments ?? {}).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' && names.includes(entry[1]),
          ),
        ),
      }
    }
  } catch {
    // Use an empty organization when stored preferences cannot be read.
  }
  return { names: [], assignments: {} }
}

export function useSkillFolders() {
  const [folders, setFolders] = useState(readFolders)
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null)
        setFolders(readFolders())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function updateFolders(update: (current: SkillFolders) => SkillFolders) {
    const next = update(readFolders())
    localStorage.setItem(storageKey, JSON.stringify(next))
    setFolders(next)
  }

  return { folders, updateFolders }
}
