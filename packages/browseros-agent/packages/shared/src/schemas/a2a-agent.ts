import { z } from 'zod'

export const A2AExpertRemoteSchema = z
  .object({
    baseUrl: z.url(),
    cardPath: z.string().optional(),
    legacyCompat: z.boolean().optional(),
    preferredTransports: z.array(z.enum(['JSONRPC', 'HTTP+JSON'])).optional(),
    allowedOrigins: z.array(z.url()).optional(),
    extensions: z.array(z.string().min(1)).optional(),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict()
export const RegisterA2AExpertSchema = A2AExpertRemoteSchema.extend({
  name: z.string().trim().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
})
export const UpdateA2AExpertSchema = RegisterA2AExpertSchema.partial()
export type A2AExpertRemote = z.infer<typeof A2AExpertRemoteSchema>
export type RegisterA2AExpert = z.infer<typeof RegisterA2AExpertSchema>
export type UpdateA2AExpert = z.infer<typeof UpdateA2AExpertSchema>

/** Public registry projection: credentials and full security declarations stay server-side. */
export interface A2AExpert {
  id: string
  type: 'a2a'
  name: string
  enabled: boolean
  remote: Omit<A2AExpertRemote, 'headers'>
  credentialHeaders: string[]
  card: {
    name: string
    description: string
    version: string
    streaming: boolean
    skills: { id: string; name: string; description: string; tags: string[] }[]
  }
  protocol: { binding: string; version: string }
  createdAt: number
  updatedAt: number
  discoveredAt: number
}
