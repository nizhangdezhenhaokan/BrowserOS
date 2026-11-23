import type { FileUIPart } from 'ai'
import {
  createStore,
  del,
  delMany,
  keys,
  promisifyRequest,
  set,
} from 'idb-keyval'

const FILE_LIFETIME_MS = 30_000
const panelFileStore = createStore('browseros-panel-handoff', 'files')

function expiresAt(token: string): number {
  return Number(token.split(':', 1)[0])
}

/** The home tab and side panel run in separate extension documents. */
export async function stagePendingPanelFiles(
  files: FileUIPart[],
): Promise<string> {
  const now = Date.now()
  const expired = (await keys<string>(panelFileStore)).filter(
    (key) => expiresAt(key) <= now,
  )
  if (expired.length) await delMany(expired, panelFileStore)

  const token = `${Date.now() + FILE_LIFETIME_MS}:${crypto.randomUUID()}`
  await set(token, files, panelFileStore)
  setTimeout(
    () => void discardPendingPanelFiles(token).catch(() => {}),
    FILE_LIFETIME_MS,
  )
  return token
}

export function discardPendingPanelFiles(token: string): Promise<void> {
  return del(token, panelFileStore)
}

export function takePendingPanelFiles(
  token: string,
): Promise<FileUIPart[] | undefined> {
  return panelFileStore('readwrite', (store) => {
    const read = store.get(token)
    const done = promisifyRequest(store.transaction)
    // Reading and deleting in the same transaction prevents duplicate sends.
    read.onsuccess = () => store.delete(token)
    return done.then(() =>
      expiresAt(token) > Date.now()
        ? (read.result as FileUIPart[] | undefined)
        : undefined,
    )
  })
}
