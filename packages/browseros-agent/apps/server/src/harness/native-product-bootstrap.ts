import { randomUUID } from 'node:crypto'
import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import { createReadCurrentToolPolicy } from '@browseros/harness-boot/factories/read-current-tool-policy'
import { createVerifyDispatchClaim } from '@browseros/harness-boot/factories/verify-dispatch-claim'
import { createCallerAccess } from '@browseros/harness-core/access/caller-access'
import { TOOL_TASK_CAPABILITIES } from '@browseros/harness-core/drivers/tool-task-driver'
import { CORE_PROJECTOR_VERSION } from '@browseros/harness-core/events/project-event'
import {
  createScopeRegistry,
  type ScopeRegistry,
} from '@browseros/harness-core/scopes/scope-registry'
import { toolBoundaryRejection } from '@browseros/harness-core/tools/tool-executor'
import { createToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { ExecutionResources } from '@browseros/harness-core-api/execution-context'
import { createWorkspaceReadService } from '@browseros/harness-fs/service'
import { createWorkspaceReadTool } from '@browseros/harness-fs/tools/read-text'
import { sameNativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { createSandboxService } from '@browseros/harness-sandbox/service'
import type { NativeClientControlOptions } from './native-control-plane'
import type { NativeLaunchConfig } from './native-launch-config'
import {
  createNativeProductBrowser,
  type NativeProductBrowserOptions,
} from './native-product-browser'
import type { NativeBrowserGatewayOptions } from './native-stdio'
import { createNativeWorkspace, type NativeWorkspace } from './native-workspace'
import {
  createNativeWorkspaceTask,
  isNativeWorkspaceThread,
  NATIVE_WORKSPACE_AGENT,
  type NativeWorkspaceTaskFactory,
  nativeWorkspaceFailure,
} from './native-workspace-task'

const authorization = {
  scopeId: 'native-profile-read',
  policyRevision: 'native-product-v1',
}

const readDriver = {
  kind: 'tool-task',
  capabilities: TOOL_TASK_CAPABILITIES,
} as const
const allowed = { ok: true, value: null } as const
const denied = () =>
  nativeWorkspaceFailure(
    HARNESS_ERROR_CODES.PERMISSION_DENIED,
    '工作区工具任务权限已失效',
  )
const staleWorkspace = () =>
  nativeWorkspaceFailure(HARNESS_ERROR_CODES.STALE_RESOURCE, '工作区授予已失效')

export type { NativeProductBrowserOptions } from './native-product-browser'

/** 业务范围由当前 Profile 固定，SQLite owner 仍走原启动和退出流程。 */
export function createNativeProductOptions(
  { database, identity: { profileBinding }, extensionId }: NativeLaunchConfig,
  browserOptions?: NativeProductBrowserOptions,
): {
  bootstrap: CoreBootstrapOptions & {
    core: { scopeRegistry: ScopeRegistry }
  }
  clientControl: NativeClientControlOptions
  workspace: NativeWorkspace
  workspaceTask: NativeWorkspaceTaskFactory
  browserGateway?: NativeBrowserGatewayOptions
} {
  const principal = Object.freeze({ ...profileBinding })
  const hostEpoch = randomUUID()
  const scopes = createScopeRegistry(hostEpoch)
  const sandbox = createSandboxService({ hostEpoch, scopes })
  const service = createWorkspaceReadService({
    hostEpoch,
    now: Date.now,
    sandbox,
  })
  const workspace = createNativeWorkspace({
    hostEpoch,
    principal,
    authorization,
    service,
  })
  const caller = { type: 'internal', hostEpoch, principal } as const
  const scope = <A extends 'read' | 'write'>(access: A) => ({
    hostEpoch,
    principal,
    authorization,
    access,
  })
  const activeWorkspace = (resource: ExecutionResources['workspace']) =>
    resource?.namespace === 'workspace' &&
    workspace.isCurrent(resource.resourceId)
  const isOwner = (value: { hostEpoch: string; principal: typeof principal }) =>
    value.hostEpoch === hostEpoch &&
    sameNativeProfileBinding(principal, value.principal)
  const scheduleDeadline: CoreBootstrapOptions['core']['scheduleDeadline'] = (
    at,
    due,
  ) => {
    const timer = setTimeout(due, Math.max(0, at - Date.now()))
    return () => clearTimeout(timer)
  }
  const browser =
    browserOptions &&
    createNativeProductBrowser(browserOptions, {
      hostEpoch,
      principal,
      authorization,
      scopes,
      scheduleDeadline,
    })
  const readTool = createWorkspaceReadTool(service, toolBoundaryRejection)
  const registry = createToolRegistry()
  const registration = registry.register(
    {
      scopeId: NATIVE_WORKSPACE_AGENT,
      ownerId: NATIVE_WORKSPACE_AGENT,
      namespace: 'workspace',
      toolName: readTool.toolName,
      revision: '1',
      schemaVersion: 1,
      description: readTool.description,
      inputSchema: readTool.inputSchema,
      outputSchema: readTool.outputSchema,
      effects: readTool.effects,
      requiredCapabilities: [],
      concurrencyKey: null,
      idempotency: 'none',
      timeoutMs: 5_000,
    },
    readTool,
    NATIVE_WORKSPACE_AGENT,
  )
  const verifyClaim = createVerifyDispatchClaim(scopes)
  return {
    ...(browser && { browserGateway: browser.browserGateway }),
    workspace,
    workspaceTask: (
      getFacade,
      getToolTasks,
      getWorkspaceResult,
      getWorkspaceAdmission,
    ) =>
      createNativeWorkspaceTask(
        caller,
        registration.descriptor.reference,
        getFacade,
        getToolTasks,
        getWorkspaceResult,
        getWorkspaceAdmission,
        workspace.readCurrent,
      ),
    bootstrap: {
      hostEpoch,
      sandbox,
      ...(browser && {
        presets: browser.presets,
        delegateAgent: browser.delegateAgent,
      }),
      workspaceReadResult: {
        tool: registration.descriptor.reference,
        isWorkspaceThread: isNativeWorkspaceThread,
        isWorkspaceCurrent: workspace.isCurrent,
      },
      storage: {
        path: database,
        journalMode: 'wal',
        busyTimeoutMs: 0,
        async resolveAccess(scope, options) {
          options?.signal?.throwIfAborted()
          if (
            !isOwner(scope) ||
            scope.authorization.scopeId !== authorization.scopeId ||
            scope.authorization.policyRevision !== authorization.policyRevision
          )
            throw new Error('Native Host storage access denied')
          return { type: 'profile' }
        },
        limits: {
          maxPendingOperations: 8,
          maxEventsPerWrite: 16,
          maxPageSize: 32,
        },
        nextEventId: randomUUID,
      },
      core: {
        scopeRegistry: scopes,
        ...(browser && { modelCatalog: browser.modelCatalog }),
        callerAccess: createCallerAccess(
          hostEpoch,
          async ({ caller, operation, access }) => {
            const { method } = operation
            if (caller.type === 'connection')
              return access === 'read' &&
                (method === 'thread/list' || method === 'thread/read') &&
                sameNativeProfileBinding(principal, caller.session)
                ? { allowed: true, authorization }
                : { allowed: false }
            if (
              caller.type === 'internal' &&
              isOwner(caller) &&
              (method === 'thread/create' ||
                method === 'thread/read' ||
                (method === 'thread/subscribe' && access === 'read') ||
                method === 'turn/start' ||
                method === 'turn/read' ||
                method === 'workspace/read/admission' ||
                method === 'workspace/read/result' ||
                method === 'turn/interrupt' ||
                (browser &&
                  (method === 'browser/turn/approval/read' ||
                    method === 'browser/turn/approval/receipt/read' ||
                    method === 'browser/turn/result/read' ||
                    method === 'events/read' ||
                    method === 'approval/respond')))
            )
              return { allowed: true, authorization }
            return { allowed: false }
          },
        ),
        clock: { now: Date.now },
        ids: {
          nextThreadId: randomUUID,
          nextTurnId: randomUUID,
          nextItemId: randomUUID,
          nextAgentInstanceId: randomUUID,
        },
        resolveBinding: async (request) =>
          isOwner(request) &&
          request.source === 'root' &&
          request.agentDefinitionId === NATIVE_WORKSPACE_AGENT
            ? {
                ok: true,
                value: {
                  agentDefinitionId: NATIVE_WORKSPACE_AGENT,
                  driver: readDriver,
                },
              }
            : denied(),
        async resolveAdmissionPlan(request) {
          if (!isOwner(request)) return denied()
          if (!isNativeWorkspaceThread(request.thread.thread)) {
            const plan = browser?.resolveAdmission(request)
            return plan ? { ok: true, value: plan } : denied()
          }
          const selected = request.workspace
          if (!selected || !activeWorkspace(selected)) return staleWorkspace()
          return {
            ok: true,
            value: {
              configuration: {
                revision: 'native-workspace-read-v1',
                profileId: principal.profileId,
                agent: {
                  agentDefinitionId: NATIVE_WORKSPACE_AGENT,
                  revision: '1',
                },
                driver: readDriver,
              },
              authorization: { ...authorization, readOnly: true },
              budget: {
                accountId: request.execution.turnId,
                limits: {
                  maxSteps: 0,
                  maxModelAttempts: 0,
                  maxToolCalls: 1,
                  maxInputTokens: 0,
                  maxOutputTokens: 0,
                  timeoutMs: 10_000,
                  maxConcurrency: 1,
                  maxArtifactBytes: 0,
                },
              },
              resources: {
                scopeId: request.execution.agentInstanceId,
                workspace: selected,
                references: [],
              },
              deadlineAt: null,
              parent: null,
            },
          }
        },
        async resolveOwnerScope(target) {
          if (!isOwner(target)) throw new Error('工作区工具任务 owner 已失效')
          return scope('write')
        },
        async authorizeDispatch(check) {
          const { context, configuration } = check
          if (configuration.driver.kind === 'native-loop')
            return browser?.canDispatch(check) ? allowed : denied()
          if (
            !isOwner(context) ||
            context.lineage.type !== 'root' ||
            !context.authorization.readOnly ||
            configuration.driver.kind !== readDriver.kind ||
            configuration.agent.agentDefinitionId !== NATIVE_WORKSPACE_AGENT
          )
            return denied()
          return activeWorkspace(context.resources.workspace)
            ? allowed
            : staleWorkspace()
        },
        // 原 owner 保留写入结算的权限，撤销文件授予只影响文件交付。
        verifySettlement: async ({ target }) =>
          isOwner(target) ? allowed : denied(),
        scheduleDeadline,
        limits: {
          maxControlTasks: 8,
          maxOwnedTurns: browser ? 2 : 1,
          maxAssistantItems: 4,
          maxAssistantTextLength: browser ? 4096 : 100,
        },
        historyLimits: { defaultPageSize: 8, maxPageSize: 32 },
        maxFacadeCalls: 4,
        maxShutdownWaiters: 2,
        // Boot 还会检查全库非终态 Turn，拒绝需要原执行证据的数据库。
        async checkStartup({ signal }, persistence) {
          const version = await persistence.read(
            { hostEpoch, principal, authorization, access: 'read' },
            async (view) => view.projectorVersion,
            { signal },
          )
          if (version !== CORE_PROJECTOR_VERSION)
            throw new Error('Native Host projector version mismatch')
        },
      },
      tools: {
        // 混合装配时仍以固定 Agent 从原产品入口提交工作区 ToolTask。
        fixedToolTaskAgentDefinitionId: NATIVE_WORKSPACE_AGENT,
        toolTaskLimits: {
          maxArgumentsBytes: 8192,
          // 读取上限为 1 MiB，正文和模型投影在 JSON 转义后仍有固定上限。
          maxResultBytes: 13 * 1024 * 1024,
          maxModelContentBytes: 6 * 1024 * 1024 + 1024,
          maxArtifacts: 0,
          maxResourceEffects: 0,
        },
        readCurrent: createReadCurrentToolPolicy({
          hostEpoch,
          scopes,
          now: Date.now,
          async readOwnerPolicy(live, request) {
            const { binding, intent } = request
            if (intent.origin.source === 'model')
              return (
                (await browser?.readDelegationPolicy(live, request)) ?? null
              )
            const selected = intent.context.resources.workspace
            if (
              !isOwner(live) ||
              intent.origin.source !== 'tool-task' ||
              intent.descriptor.reference.registrationId !==
                registration.descriptor.reference.registrationId ||
              !selected ||
              !activeWorkspace(selected)
            )
              return null
            return {
              binding,
              policyRevision: authorization.policyRevision,
              active: true,
              expiresAt: null,
              limits: { readOnly: true, effects: ['read'], capabilities: [] },
              resourceGrants: [
                {
                  resource: selected,
                  resourceScopeId: binding.resourceScopeId,
                  active: true,
                  expiresAt: null,
                },
              ],
              approval: null,
            }
          },
        }),
        ledger: {
          async resolveAccess(caller, request, signal) {
            signal.throwIfAborted()
            if (caller.type !== 'internal' || !isOwner(caller))
              throw new Error('工作区工具账本读取权限已失效')
            if (request.method === 'tool/read') return scope('read')
            if (browser) return scope('write')
            throw new Error('Browser 审批入口未启用')
          },
          async verifyDispatchClaim(tx, snapshot) {
            if (snapshot.intent.origin.source === 'model')
              return Boolean(browser) && (await verifyClaim(tx, snapshot))
            const selected = snapshot.intent.context.resources.workspace
            return (
              activeWorkspace(selected) &&
              (await verifyClaim(tx, snapshot)) &&
              activeWorkspace(selected)
            )
          },
        },
        executor: {
          registry,
          resolveScope: (_context, origin) =>
            origin.source === 'tool-task' ? NATIVE_WORKSPACE_AGENT : undefined,
          resolveAction: (_descriptor, _args, context) =>
            readTool.resolveAction(context),
        },
        // 审批事件已提交到原 Thread，Boot 等待该接纳的精确答复。
        ...(browser
          ? {
              notifyApproval: () => undefined,
              createDrivers: browser.createDrivers,
            }
          : { waitForApproval: async () => null, createDrivers: () => [] }),
      },
    },
    clientControl: {
      port: 0,
      advertiseDrivers: false,
      extensionId,
      allowedOrigins: [`chrome-extension://${extensionId}`],
      authenticate: () => null,
      serverInfo: { name: 'browseros-harness-native', version: '1' },
      maxConnections: 2,
      maxPendingRequests: 4,
      maxMessageBytes: 8_192,
      maxSubscriptionsPerConnection: 2,
      maxBufferedBytes: 65_536,
    },
  }
}
