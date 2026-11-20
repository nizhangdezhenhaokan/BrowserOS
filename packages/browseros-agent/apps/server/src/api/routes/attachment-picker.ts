import {
  MAX_OFFICE_DOCUMENT_BYTES,
  resolveAttachmentMediaType,
} from '@browseros/shared/constants/attachments'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  extractOfficeDocumentText,
  OfficeDocumentError,
} from '../services/office-document-text'
import type { Env } from '../types'
import { isAllowedOrigin } from '../utils/cors'
import { isLocalhostRequest } from '../utils/security'

export function createAttachmentPickerRoutes() {
  return new Hono<Env>()
    .use('*', async (c, next) => {
      const origin = c.req.header('origin')
      // 文件内容仅对明确配置的本地应用来源开放，缺少来源的请求同样拒绝。
      if (!origin || !isAllowedOrigin(origin) || !isLocalhostRequest(c)) {
        return c.json({ error: 'Forbidden' }, 403)
      }
      return next()
    })
    .post(
      '/extract',
      bodyLimit({
        maxSize: MAX_OFFICE_DOCUMENT_BYTES + 64 * 1024,
        onError: (c) =>
          c.json({ error: 'Word、Excel 文件不能超过 20 MB。' }, 413),
      }),
      async (c) => {
        try {
          const form = await c.req.formData()
          const file = form.get('file')
          if (!(file instanceof File))
            return c.json({ error: '请选择文档。' }, 400)
          if (file.size > MAX_OFFICE_DOCUMENT_BYTES)
            return c.json({ error: 'Word、Excel 文件不能超过 20 MB。' }, 413)
          const mediaType = resolveAttachmentMediaType(file.name, file.type)
          const text = await extractOfficeDocumentText(
            new Uint8Array(await file.arrayBuffer()),
            mediaType,
          )
          return c.json({ text })
        } catch (cause) {
          return c.json(
            {
              error:
                cause instanceof OfficeDocumentError
                  ? cause.message
                  : '无法解析文档。',
            },
            400,
          )
        }
      },
    )
}
