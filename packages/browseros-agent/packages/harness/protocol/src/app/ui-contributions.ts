import { z } from 'zod'
import {
  PluginConfigRevisionSchema,
  PluginReceiptSchema,
  PresentationChangeSchema,
} from './plugins'
import { serviceRequest, serviceResponse } from './service-catalog'

const identity = PresentationChangeSchema.pick({
  expertId: true,
  expertRevision: true,
})
const entry = PresentationChangeSchema.pick({
  pluginId: true,
  version: true,
  slot: true,
  key: true,
  schemaVersion: true,
  expertId: true,
})
const binding = entry.extend(identity.shape)
export type PresentationChoice = z.infer<typeof binding>
const moduleDescriptor = entry.extend({ apiVersion: z.literal(1) })
export type ClientPlugin = z.infer<typeof moduleDescriptor>
const moduleState = moduleDescriptor.extend({
  enabled: z.boolean(),
  generation: z.uuid(),
})
const expertView = identity.extend({
  registration: PluginConfigRevisionSchema,
  bindings: z.array(binding).max(2),
})
export type PresentationExpert = z.infer<typeof expertView>
export const UiContributionsSchema = z
  .strictObject({
    uiContributionVersion: z.literal(1),
    revision: z.int().nonnegative(),
    configRevision: PluginConfigRevisionSchema,
    catalogRevision: z.int().nonnegative(),
    canBind: z.boolean(),
    observable: z.boolean(),
    modules: z.array(moduleState).max(6),
    experts: z.array(expertView).max(2),
  })
  .refine(({ modules, experts, catalogRevision }) => {
    if (!catalogRevision && experts.length) return false
    if (
      new Set(modules.map((m) => m.key)).size !== modules.length ||
      new Set(modules.map((m) => m.pluginId)).size !== modules.length ||
      new Set(experts.map((e) => e.expertId)).size !== experts.length
    )
      return false
    return experts.every(
      (e) =>
        new Set(e.bindings.map((b) => b.slot)).size === e.bindings.length &&
        e.bindings.every(
          (b) =>
            e.expertId === b.expertId &&
            e.expertRevision === b.expertRevision &&
            modules.some(
              (m) =>
                m.expertId === b.expertId &&
                m.pluginId === b.pluginId &&
                m.version === b.version &&
                m.key === b.key &&
                m.slot === b.slot &&
                m.schemaVersion === b.schemaVersion,
            ),
        ),
    )
  })
export type UiContributions = z.infer<typeof UiContributionsSchema>
export const uiRequests = {
  'ui/contributions/read': serviceRequest(
    'ui/contributions/read',
    z.strictObject({}),
  ),
  'ui/presentation/set': serviceRequest(
    'ui/presentation/set',
    PresentationChangeSchema,
  ),
}
export const uiResponses = {
  'ui/contributions/read': serviceResponse(UiContributionsSchema),
  'ui/presentation/set': serviceResponse(
    PluginReceiptSchema.refine(({ request }) => 'slot' in request),
  ),
}
