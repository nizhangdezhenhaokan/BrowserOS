import { watch } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import {
  matchesLocalFileVersion,
  readLocalWorkspaceText,
} from '@browseros/harness-fs/backends/local-read'
import { captureWorkspaceRoot } from '@browseros/harness-fs/scope/workspace-root'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'

/** 可信启动路径只在 Host 解析一次。授权文件替换或撤销后本代不得自行接受扩大后的权限。 */
export async function readProfileManifest<T extends NativeProfileBinding>(
  path: string | undefined,
  principal: NativeProfileBinding,
  parse: (input: unknown) => T,
) {
  if (!path) return
  if (!isAbsolute(path)) throw new Error('服务配置需要绝对路径')
  const root = await captureWorkspaceRoot(dirname(path))
  const file = basename(path)
  const { text, version } = await readLocalWorkspaceText(
    root,
    file,
    32768,
    () => {},
  )
  const config = parse(JSON.parse(text.replace(/^\uFEFF/u, '')))
  if (!sameNativeProfileBinding(config, principal)) return
  let revoked = false
  function valid() {
    if (!matchesLocalFileVersion(root, file, version)) revoked = true
    return !revoked
  }
  return {
    config,
    valid,
    onRevoke(revoke: () => void) {
      const watcher = watch(root.path, (_event, name) => {
        if (name && name.toLowerCase() !== file.toLowerCase()) return
        if (!valid()) revoke()
      })
      watcher.on('error', () => {
        revoked = true
        revoke()
      })
      if (!valid()) {
        watcher.close()
        throw new Error('服务配置已撤销')
      }
      return () => watcher.close()
    },
  }
}
