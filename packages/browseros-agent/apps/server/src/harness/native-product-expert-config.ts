import { createHash } from 'node:crypto'
import { credentialRef } from '@browseros/harness-credentials/api'
import { createLaunchEnvCredentialSource } from '@browseros/harness-credentials/launch-env'
import { A2ANetworkPolicy } from '@browseros/harness-experts/a2a-client/network-policy'
import {
  EXPERT_CONFIG_REVISION,
  EXPERT_ID,
  MAX_TURN_EXPERTS,
} from '@browseros/harness-protocol/app/agent'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import { z } from 'zod'
import { nativeHttpsEndpoint as endpoint } from './native-product-endpoint'

// 启动时核对整批路由，后面的无效配置也不能让前面的专家先发出请求。

const route = z.strictObject({
  expertId: z.string().regex(EXPERT_ID),
  configRevision: z.string().regex(EXPERT_CONFIG_REVISION),
  cardUrl: endpoint,
  endpoints: z.array(endpoint).min(1).max(8).readonly(),
})
const expert = z.discriminatedUnion('authentication', [
  route.extend({ authentication: z.literal('none') }),
  route.extend({
    authentication: z.literal('bearer'),
    credentialRef: z
      .string()
      .regex(/^HARNESS_NATIVE_EXPERT_TOKEN_[A-Z0-9_]{1,64}$/u)
      .transform(credentialRef),
  }),
])
const predecessor = { fromConfigRevision: route.shape.configRevision }
const successor = z.discriminatedUnion('authentication', [
  expert.options[0].extend(predecessor),
  expert.options[1].extend(predecessor),
])
// 独立的发送许可。未配置、仅获准发现或换到另一个配置版本时都不能发送。
const grantTarget = route.pick({ expertId: true, configRevision: true })
const taskGrant = z.discriminatedUnion('authentication', [
  grantTarget.extend({ authentication: z.literal('none') }),
  grantTarget.extend({
    authentication: z.literal('bearer'),
    credentialRef: z
      .string()
      .regex(/^HARNESS_NATIVE_EXPERT_TASK_TOKEN_[A-Z0-9_]{1,64}$/u)
      .transform(credentialRef),
  }),
])
// 原任务查询单独授权与取凭据。发送许可不能隐式授予远端读取。
const readGrant = z.discriminatedUnion('authentication', [
  taskGrant.options[0],
  taskGrant.options[1].extend({
    credentialRef: z
      .string()
      .regex(/^HARNESS_NATIVE_EXPERT_READ_TOKEN_[A-Z0-9_]{1,64}$/u)
      .transform(credentialRef),
  }),
])
const cancelGrant = z.discriminatedUnion('authentication', [
  taskGrant.options[0],
  taskGrant.options[1].extend({
    credentialRef: z
      .string()
      .regex(/^HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_[A-Z0-9_]{1,64}$/u)
      .transform(credentialRef),
  }),
])
const config = z.strictObject({
  taskCancelGrants: z
    .array(cancelGrant.readonly())
    .max(MAX_TURN_EXPERTS * 2)
    .default([])
    .readonly(),
  taskReadGrants: z
    .array(readGrant.readonly())
    .max(MAX_TURN_EXPERTS * 2)
    .default([])
    .readonly(),
  taskGrants: z
    .array(taskGrant.readonly())
    .max(MAX_TURN_EXPERTS * 2)
    .default([])
    .readonly(),
  profileBinding: NativeProfileBindingSchema.readonly(),
  successors: z
    .array(successor.readonly())
    .max(MAX_TURN_EXPERTS)
    .default([])
    .readonly(),
  experts: z
    .array(expert.readonly())
    .max(MAX_TURN_EXPERTS)
    .default([])
    .readonly(),
  candidates: z
    .array(expert.readonly())
    .max(MAX_TURN_EXPERTS)
    .default([])
    .readonly(),
})
const privateHosts = z
  .array(
    z
      .string()
      .max(255)
      .regex(/^[^/]+(?:\/\d+)?$/u),
  )
  .max(128)

// 每个候选只允许一条从初始版本可达的单向链。声明顺序不影响选择，不能跳版或回环。
function checkSuccessors({ candidates, successors }: z.infer<typeof config>) {
  let visited = 0
  for (const candidate of candidates) {
    const seen = new Set([candidate.configRevision])
    let current = candidate.configRevision
    for (;;) {
      const next = successors.find(
        (entry) =>
          entry.expertId === candidate.expertId &&
          entry.fromConfigRevision === current,
      )
      if (!next) break
      if (seen.has(next.configRevision)) throw new Error('专家后继配置重复')
      seen.add(next.configRevision)
      current = next.configRevision
      visited++
    }
  }
  if (visited !== successors.length)
    throw new Error('专家后继配置存在分支或不可达')
}

function readJSON(raw: string | undefined): unknown {
  if (!raw || Buffer.byteLength(raw) > 32 * 1024)
    throw new Error('专家启动配置缺失或过大')
  return JSON.parse(raw)
}

/** 只消费可信启动环境。同一 Chromium 进程的其他 Profile 不借用本次许可。 */
export async function readNativeProductExpertOptions(
  environment: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
) {
  const enabled = environment.HARNESS_NATIVE_EXPERTS
  if (enabled === undefined || enabled === '0') return undefined
  try {
    if (enabled !== '1') throw new Error('启用值无效')
    const parsed = config.parse(
      readJSON(environment.HARNESS_NATIVE_EXPERT_CONFIG),
    )
    const { profileBinding, experts, candidates, successors } = parsed
    if (!sameNativeProfileBinding(principal, profileBinding)) return undefined
    const all = [...experts, ...candidates]
    if (
      !all.length ||
      all.length > MAX_TURN_EXPERTS ||
      new Set(all.map(({ expertId }) => expertId)).size !== all.length
    )
      throw new Error('专家与候选的数量或 ID 无效')

    checkSuccessors(parsed)
    const { taskGrants, taskReadGrants, taskCancelGrants } = parsed
    const permitted = new Set<string>()
    for (const grant of taskGrants) {
      const id = JSON.stringify([grant.expertId, grant.configRevision])
      if (
        permitted.has(id) ||
        ![...all, ...successors].some(
          (entry) =>
            entry.expertId === grant.expertId &&
            entry.configRevision === grant.configRevision &&
            entry.authentication === grant.authentication,
        )
      )
        throw new Error('专家任务授权必须唯一绑定原配置')
      permitted.add(id)
    }

    // 两种管理动作各自默认关闭，均只核对发送配置，不相互授予。
    for (const grants of [taskReadGrants, taskCancelGrants]) {
      const remaining = new Set(permitted)
      for (const grant of grants) {
        const id = JSON.stringify([grant.expertId, grant.configRevision])
        if (
          !remaining.delete(id) ||
          !taskGrants.some(
            (send) =>
              send.expertId === grant.expertId &&
              send.configRevision === grant.configRevision &&
              send.authentication === grant.authentication,
          )
        )
          throw new Error('原任务管理授权必须唯一匹配发送配置')
      }
    }
    // 私网许可独立于 Card 和接口清单。未配置时沿用默认网络拒绝策略。
    const hosts = environment.HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS
    const network = new A2ANetworkPolicy({
      allowedPrivateHosts:
        hosts === undefined ? [] : privateHosts.parse(readJSON(hosts)),
    })
    const references = [
      ...all,
      ...successors,
      ...taskGrants,
      ...taskReadGrants,
      ...taskCancelGrants,
    ].flatMap((entry) =>
      entry.authentication === 'bearer' ? [entry.credentialRef] : [],
    )
    // 先检查这一启动快照。发现、发送、查询和取消在 DNS 校验后分别按用途取凭据。
    const credentialSource = createLaunchEnvCredentialSource(
      references,
      environment,
    )
    const signal = new AbortController().signal
    for (const name of new Set(references)) {
      const material = await credentialSource(name, signal)
      if (
        !material ||
        material.key.length > 4096 ||
        !/^[A-Za-z0-9._~+/-]+=*$/u.test(material.key)
      )
        throw new Error('专家发现凭据无效')
    }
    return Object.freeze({
      profileBinding,
      experts,
      taskGrants,
      taskReadGrants,
      taskCancelGrants,
      candidates,
      network,
      successors,
      fetch,
      credentialSource,
    })
  } catch {
    // JSON、URL、Schema 和凭据错误都可能带入原始配置。
    throw new Error('Native Host 专家启动配置无效')
  }
}

export type NativeProductExpertOptions = NonNullable<
  Awaited<ReturnType<typeof readNativeProductExpertOptions>>
>

export type ProductExpert = NativeProductExpertOptions['candidates'][number]

/** 即使受信清单误复用了版本号，也不能把原注册转向新路由或另一凭据引用。 */
export function configDigest(entry: ProductExpert) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        entry.expertId,
        entry.configRevision,
        entry.cardUrl,
        entry.endpoints,
        entry.authentication,
        entry.authentication === 'bearer' ? entry.credentialRef : null,
      ]),
    )
    .digest('hex')
}

export function trustedSuccessor(
  options: NativeProductExpertOptions,
  source: Pick<ProductExpert, 'expertId' | 'configRevision'>,
) {
  return options.successors.find(
    (item) =>
      item.expertId === source.expertId &&
      item.fromConfigRevision === source.configRevision,
  )
}
