import { httpUrl } from '@browseros/harness-experts/a2a-client/network-policy'
import { z } from 'zod'
/** 可信启动清单中的完整 HTTPS 目标，解析前后均设边界。 */
export const nativeHttpsEndpoint = z
  .string()
  .max(2048)
  // 解析器会清理控制字符并展开非 ASCII 路径，原文和最终路由都要检查。
  .regex(/^https:\/\/[^/@?#\\\s\p{Cc}]+(?:\/[^?#\\\s\p{Cc}]*)?$/iu)
  .transform((value) => httpUrl(value).href)
  .pipe(z.string().max(2048))
