import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { AdmissionPlan } from '@browseros/harness-core/access/admission-resolver'
import type {
  TurnBrowserRead,
  TurnConfigurationSnapshot,
} from '@browseros/harness-core-api/configuration'
import type { ExecutionResourceReference } from '@browseros/harness-core-api/execution-context'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import type { BrowserReadSelection } from '@browseros/harness-protocol/app/browser-turn'
import type { PluginDirectory } from './plugin-directory'

export type BrowserReads = PluginDirectory['browserRead']
type Resources = readonly ExecutionResourceReference[]
const namespace = 'harness.browser.read-binding'

export const frozenRead = (configuration: TurnConfigurationSnapshot) =>
  configuration.driver.kind === 'native-loop'
    ? configuration.driver.browserRead
    : undefined
export const resourceDigest = ({
  namespace,
  resourceId,
}: ExecutionResourceReference) =>
  createHash('sha256')
    .update(JSON.stringify([namespace, resourceId]))
    .digest('hex')

// 上下文只带原实例摘要。它不加入 intent.resources，不增加页面授权，也不能单独用于解析 Tab。
function marker(binding: TurnBrowserRead) {
  const { selection, delegate, tool, resourceDigest: resource } = binding
  const id = createHash('sha256')
    .update(
      JSON.stringify([
        selection.pluginId,
        selection.version,
        selection.purpose,
        selection.schemaVersion,
        selection.generation,
        selection.configRevision,
        delegate.registrationId,
        tool.registrationId,
        tool.revision,
        resource,
      ]),
    )
    .digest('hex')
  return { namespace, resourceId: id }
}
export function matchesReadResources(
  binding: TurnBrowserRead,
  resources: Resources,
  tab: ExecutionResourceReference,
) {
  const refs = resources.filter((ref) => ref.namespace === namespace)
  return (
    binding.resourceDigest === resourceDigest(tab) &&
    refs.length === 1 &&
    isDeepStrictEqual(refs[0], marker(binding))
  )
}

/** 当前注册只用于新接纳或执行。原证据读取不解析活实例。 */
export function bindBrowserReads(
  reads: BrowserReads,
  delegate: ToolRegistrationReference,
) {
  function capture(tab: ExecutionResourceReference) {
    const live = reads?.current()
    if (!live) return
    const binding: TurnBrowserRead = {
      selection: live.selection,
      delegate,
      tool: live.reference,
      resourceDigest: resourceDigest(tab),
    }
    return { ...live, binding }
  }
  function resolve(references: Resources, tab: ExecutionResourceReference) {
    if (!references.some((r) => r.namespace === namespace)) return null
    const live = capture(tab)
    return live && matchesReadResources(live.binding, references, tab)
      ? live
      : undefined
  }
  function plan(
    original: AdmissionPlan,
    tab: ExecutionResourceReference,
    selection: BrowserReadSelection | undefined,
    parent?: Resources,
  ) {
    const live = parent ? resolve(parent, tab) : selection ? capture(tab) : null
    if (
      live === undefined ||
      (!parent && !isDeepStrictEqual(live?.selection, selection))
    )
      return
    const { configuration } = original
    if (
      frozenRead(configuration) ||
      configuration.driver.kind !== 'native-loop'
    )
      return
    if (!live) return { configuration, references: [tab] }
    return {
      configuration: {
        ...configuration,
        driver: { ...configuration.driver, browserRead: live.binding },
      },
      // 子任务只继承原审批指定的 Tab。固定用途从活父派发核对，不把摘要标记当作可转授资源。
      references: parent ? [tab] : [tab, marker(live.binding)],
    }
  }
  return {
    plan,
    resolve,
    source: reads,
    marker: (r: ExecutionResourceReference) => r.namespace === namespace,
  }
}
