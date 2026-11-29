import { isAbsolute, relative, win32 } from 'node:path'

/** 原 Server 文件工具的词法判定，双方共用，文件服务另检查实际目录身份。 */
export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  const escapesRoot =
    rel === '..' || rel.startsWith('../') || rel.startsWith('..\\')
  return (
    rel === '' || (!escapesRoot && !isAbsolute(rel) && !win32.isAbsolute(rel))
  )
}
