// 从 Server 的各个 API 路由模块中提取 TypeScript 类型，供前端 Hono RPC Client 使用，实现前后端接口类型共享
import type { createA2ARoutes } from './api/routes/a2a'
import type { createA2AExpertRoutes } from './api/routes/a2a-experts'
import type { createAgentRoutes } from './api/routes/agents'
import type { createAttachmentPickerRoutes } from './api/routes/attachment-picker'
import type { createConversationRoutes } from './api/routes/conversations'
import type { createProvidersRoutes } from './api/routes/providers'
import type { createScheduledJobRunRoutes } from './api/routes/scheduled-job-runs'
import type { createScheduledJobRoutes } from './api/routes/scheduled-jobs'

export type ConversationRoutes = ReturnType<typeof createConversationRoutes>
export type AgentRoutes = ReturnType<typeof createAgentRoutes>
export type AttachmentPickerRoutes = ReturnType<
  typeof createAttachmentPickerRoutes
>
export type A2ARoutes = ReturnType<typeof createA2ARoutes>
export type A2AExpertRoutes = ReturnType<typeof createA2AExpertRoutes>
export type ProviderRoutes = ReturnType<typeof createProvidersRoutes>
export type ScheduledJobRoutes = ReturnType<typeof createScheduledJobRoutes>
export type ScheduledJobRunRoutes = ReturnType<
  typeof createScheduledJobRunRoutes
>
