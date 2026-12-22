import { createHash } from 'node:crypto'
/** 接纳与核对必须针对未经裁剪的同一段 UTF-8 原文。 */
export function turnTextDigest(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
