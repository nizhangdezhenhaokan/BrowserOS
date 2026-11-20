import { resolveAgentServerUrlWithRetry } from '@/modules/browseros/agent-server-url.helpers'

export async function extractAttachmentDocument(file: File): Promise<string> {
  const baseUrl = await resolveAgentServerUrlWithRetry()
  const form = new FormData()
  form.set('file', file)
  const response = await fetch(`${baseUrl}/attachment-picker/extract`, {
    method: 'POST',
    body: form,
  }).catch(fileServiceUnavailable)
  if (response.status === 404)
    throw new Error('请更新本地服务后添加 Word、Excel 文档。')
  const result = (await response.json()) as { text?: string; error?: string }
  if (!response.ok || typeof result.text !== 'string')
    throw new Error(result.error ?? '无法解析文档。')
  return result.text
}

function fileServiceUnavailable(): never {
  throw new Error('无法连接本地文件服务，请确认服务已启动。')
}
