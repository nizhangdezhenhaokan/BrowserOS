import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  AgentDiscoveryChangedNotificationSchema,
  AgentDiscoveryRefreshRequestSchema,
  AgentDiscoveryRefreshSuccessResponseSchema,
  AgentDiscoveryWatchRequestSchema,
  AgentDiscoveryWatchSuccessResponseSchema,
  AgentExpertCandidatesReadRequestSchema,
  AgentExpertCandidatesReadSuccessResponseSchema,
  AgentExpertConfigCandidatesReadRequestSchema,
  AgentExpertConfigCandidatesReadSuccessResponseSchema,
  AgentExpertConfigChangeReadRequestSchema,
  AgentExpertConfigChangeReadSuccessResponseSchema,
  AgentExpertConfigChangeRequestSchema,
  AgentExpertConfigChangeSuccessResponseSchema,
  AgentExpertEnabledSetRequestSchema,
  AgentExpertEnabledSetSuccessResponseSchema,
  AgentExpertRegisterRequestSchema,
  AgentExpertRegisterSuccessResponseSchema,
  AgentExpertRegistrationListRequestSchema,
  AgentExpertRegistrationListSuccessResponseSchema,
  AgentExpertRegistrationReadRequestSchema,
  AgentExpertRegistrationReadSuccessResponseSchema,
  AgentExpertSettingsReadRequestSchema,
  AgentExpertSettingsReadSuccessResponseSchema,
  AgentExpertSkillsReadRequestSchema,
  AgentExpertSkillsReadSuccessResponseSchema,
  AgentExpertUnregisterRequestSchema,
  AgentExpertUnregisterSuccessResponseSchema,
  AgentExpertUnregistrationReadRequestSchema,
  AgentExpertUnregistrationReadSuccessResponseSchema,
  AgentListChangedNotificationSchema,
  AgentListRequestSchema,
  AgentListSuccessResponseSchema,
  AgentListWatchRequestSchema,
  AgentListWatchSuccessResponseSchema,
} from '../../src/app/agent'
import {
  AgentExecutionRequestSchema,
  AgentExecutionSuccessResponseSchema,
} from '../../src/app/agent-execution'
import {
  ApprovalRespondRequestSchema,
  ApprovalRespondSuccessResponseSchema,
} from '../../src/app/approval'
import {
  BrowserTurnAdmissionRequestSchema,
  BrowserTurnAdmissionSuccessResponseSchema,
  BrowserTurnApprovalReadRequestSchema,
  BrowserTurnApprovalReadSuccessResponseSchema,
  BrowserTurnApprovalReceiptReadRequestSchema,
  BrowserTurnApprovalReceiptReadSuccessResponseSchema,
  BrowserTurnDelegationChangedNotificationSchema,
  BrowserTurnDelegationReadRequestSchema,
  BrowserTurnDelegationReadSuccessResponseSchema,
  BrowserTurnDelegationUnwatchRequestSchema,
  BrowserTurnDelegationUnwatchSuccessResponseSchema,
  BrowserTurnDelegationWatchRequestSchema,
  BrowserTurnDelegationWatchSuccessResponseSchema,
  BrowserTurnInterruptRequestSchema,
  BrowserTurnOutlineReadRequestSchema,
  BrowserTurnOutlineReadSuccessResponseSchema,
  BrowserTurnResultReadRequestSchema,
  BrowserTurnResultReadSuccessResponseSchema,
  BrowserTurnStartRequestSchema,
  BrowserTurnThreadCreateRequestSchema,
} from '../../src/app/browser-turn'
import {
  CapabilitiesReadRequestSchema,
  CapabilitiesReadSuccessResponseSchema,
} from '../../src/app/capabilities'
import {
  ChatTurnAdmissionRequestSchema,
  ChatTurnAdmissionSuccessResponseSchema,
  ChatTurnCreateRequestSchema,
  ChatTurnCreateSuccessResponseSchema,
  ChatTurnStartRequestSchema,
} from '../../src/app/chat-turn'
import {
  DiagnosticsExportRequestSchema,
  DiagnosticsExportSuccessResponseSchema,
  DiagnosticsReadRequestSchema,
  DiagnosticsReadSuccessResponseSchema,
} from '../../src/app/diagnostics'
import {
  EventsReadRequestSchema,
  EventsReadSuccessResponseSchema,
  ThreadEventNotificationSchema,
  ThreadSubscribeRequestSchema,
  ThreadSubscribeSuccessResponseSchema,
  ThreadUnsubscribeRequestSchema,
  ThreadUnsubscribeSuccessResponseSchema,
} from '../../src/app/event-stream'
import {
  ExpertTaskCancelApprovalRequestSchema,
  ExpertTaskCancelRequestSchema,
  ExpertTaskCancelSuccessResponseSchema,
  ExpertTaskReadRequestSchema,
  ExpertTaskReadSuccessResponseSchema,
  ExpertTaskRefreshRequestSchema,
  ExpertTaskRefreshSuccessResponseSchema,
} from '../../src/app/expert-task'
import {
  ExpertTurnAdmissionRequestSchema,
  ExpertTurnAdmissionSuccessResponseSchema,
  ExpertTurnApprovalRequestSchema,
  ExpertTurnCapabilityRequestSchema,
  ExpertTurnCapabilitySuccessResponseSchema,
  ExpertTurnChangedNotificationSchema,
  ExpertTurnInterruptRequestSchema,
  ExpertTurnReadRequestSchema,
  ExpertTurnReadSuccessResponseSchema,
  ExpertTurnStartRequestSchema,
  ExpertTurnThreadCreateRequestSchema,
  ExpertTurnUnwatchRequestSchema,
  ExpertTurnUnwatchSuccessResponseSchema,
  ExpertTurnWatchRequestSchema,
  ExpertTurnWatchSuccessResponseSchema,
} from '../../src/app/expert-turn'
import {
  HealthPingRequestSchema,
  HealthPingSuccessResponseSchema,
} from '../../src/app/health'
import {
  HistoryChangedNotificationSchema,
  HistoryReadRequestSchema,
  HistoryReadSuccessResponseSchema,
  HistoryWatchRequestSchema,
  HistoryWatchSuccessResponseSchema,
} from '../../src/app/history'
import {
  InitializedNotificationSchema,
  InitializeRequestSchema,
  InitializeSuccessResponseSchema,
} from '../../src/app/initialize'
import {
  inspectionRequests,
  inspectionResponses,
} from '../../src/app/inspection'
import {
  JobsChangedNotificationSchema,
  jobsRequests,
  jobsResponses,
} from '../../src/app/jobs'
import {
  McpDiscoverRequestSchema,
  McpDiscoverSuccessResponseSchema,
  McpListRequestSchema,
  McpListSuccessResponseSchema,
} from '../../src/app/mcp'
import type {
  HarnessClientNotification,
  HarnessClientNotificationMethod,
  HarnessNotification,
  HarnessNotificationMap,
  HarnessNotificationMethod,
  HarnessNotificationParams,
  HarnessRequest,
  HarnessRequestMap,
  HarnessRequestMethod,
  HarnessRequestParams,
  HarnessRequestResult,
  HarnessResponse,
  HarnessServerNotification,
  HarnessServerNotificationMethod,
  HarnessSuccessResponse,
} from '../../src/app/methods'
import {
  ModelListRequestSchema,
  ModelListSuccessResponseSchema,
} from '../../src/app/model'
import {
  PluginsSnapshotRequestSchema,
  PluginsSnapshotSuccessResponseSchema,
  pluginRequests,
  pluginResponses,
} from '../../src/app/plugins'
import {
  PresetListRequestSchema,
  PresetListSuccessResponseSchema,
} from '../../src/app/preset'
import {
  RolloutExportRequestSchema,
  RolloutExportSuccessResponseSchema,
} from '../../src/app/rollout'
import {
  ServiceCatalogChangedNotificationSchema,
  ServiceWatchRequestSchema,
  ServiceWatchSuccessResponseSchema,
} from '../../src/app/service-catalog'
import {
  SkillListRequestSchema,
  SkillListSuccessResponseSchema,
  SkillReadRequestSchema,
  SkillReadSuccessResponseSchema,
} from '../../src/app/skill'
import {
  ThreadCreateRequestSchema,
  ThreadCreateSuccessResponseSchema,
  ThreadListChangedNotificationSchema,
  ThreadListRequestSchema,
  ThreadListSuccessResponseSchema,
  ThreadListWatchRequestSchema,
  ThreadListWatchSuccessResponseSchema,
  ThreadReadRequestSchema,
  ThreadReadSuccessResponseSchema,
  ThreadResumeRequestSchema,
  ThreadResumeSuccessResponseSchema,
} from '../../src/app/thread'
import {
  ThreadTurnLocateRequestSchema,
  ThreadTurnLocateSuccessResponseSchema,
  ThreadTurnReadRequestSchema,
  ThreadTurnReadSuccessResponseSchema,
  TurnInterruptRequestSchema,
  TurnInterruptSuccessResponseSchema,
  TurnReadRequestSchema,
  TurnReadSuccessResponseSchema,
  TurnStartRequestSchema,
  TurnStartSuccessResponseSchema,
} from '../../src/app/turn'
import { uiRequests, uiResponses } from '../../src/app/ui-contributions'
import { workflowRequests, workflowResponses } from '../../src/app/workflow'
import {
  WorkspaceReadAdmissionRequestSchema,
  WorkspaceReadAdmissionSuccessResponseSchema,
  WorkspaceReadCurrentGrantRequestSchema,
  WorkspaceReadCurrentGrantSuccessResponseSchema,
  WorkspaceReadGrantChangedNotificationSchema,
  WorkspaceReadGrantUnwatchRequestSchema,
  WorkspaceReadGrantUnwatchSuccessResponseSchema,
  WorkspaceReadGrantWatchRequestSchema,
  WorkspaceReadGrantWatchSuccessResponseSchema,
  WorkspaceReadResultRequestSchema,
  WorkspaceReadResultSuccessResponseSchema,
  WorkspaceReadStartRequestSchema,
  WorkspaceReadThreadCreateRequestSchema,
} from '../../src/app/workspace-read'
import {
  JsonRpcErrorResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import agentFixture from './fixtures/agent.json'
import { agentExecution } from './fixtures/agent-execution'
import approvalFixture from './fixtures/approval.json'
import { browserTurnFixture } from './fixtures/browser-turn'
import capabilitiesFixture from './fixtures/capabilities.json'
import { chat } from './fixtures/chat-turn'
import diagnosticsFixture from './fixtures/diagnostics.json'
import diagnosticsExportFixture from './fixtures/diagnostics-export.json'
import eventFixture from './fixtures/event-stream.json'
import { expertTaskFixture as task } from './fixtures/expert-task'
import { expertTurnFixture as expert } from './fixtures/expert-turn'
import healthFixture from './fixtures/health.json'
import historyFixture from './fixtures/history.json'
import initializeFixture from './fixtures/initialize.json'
import { inspectionFixtures } from './fixtures/inspection'
import { jobFixtures as jobsFixtures } from './fixtures/jobs'
import { mcp } from './fixtures/mcp'
import modelFixture from './fixtures/model.json'
import { pluginFixtures } from './fixtures/plugin-settings'
import pluginsFixture from './fixtures/plugins.json'
import { presetFixture } from './fixtures/preset'
import rolloutFixture from './fixtures/rollout.json'
import { skill } from './fixtures/skill'
import threadFixture from './fixtures/thread.json'
import turnFixture from './fixtures/turn.json'
import { workflowFixtures } from './fixtures/workflow'
import { workspaceReadFixture } from './fixtures/workspace-read'

/** 每个已知方法都必须有独立 Schema 产生的请求与结果，不能遗漏映射项。 */
const samples = {
  initialize: {
    request: InitializeRequestSchema.parse(initializeFixture.request),
    response: InitializeSuccessResponseSchema.parse(initializeFixture.response),
  },
  'health/ping': {
    request: HealthPingRequestSchema.parse(healthFixture.request),
    response: HealthPingSuccessResponseSchema.parse(healthFixture.response),
  },
  'capabilities/read': {
    request: CapabilitiesReadRequestSchema.parse(capabilitiesFixture.request),
    response: CapabilitiesReadSuccessResponseSchema.parse(
      capabilitiesFixture.response,
    ),
  },
  'rollout/export': {
    request: RolloutExportRequestSchema.parse(rolloutFixture.request),
    response: RolloutExportSuccessResponseSchema.parse(rolloutFixture.response),
  },
  'diagnostics/export': {
    request: DiagnosticsExportRequestSchema.parse(
      diagnosticsExportFixture.request,
    ),
    response: DiagnosticsExportSuccessResponseSchema.parse(
      diagnosticsExportFixture.response,
    ),
  },
  'diagnostics/read': {
    request: DiagnosticsReadRequestSchema.parse(diagnosticsFixture.request),
    response: DiagnosticsReadSuccessResponseSchema.parse(
      diagnosticsFixture.response,
    ),
  },
  'ui/contributions/read': {
    request: uiRequests['ui/contributions/read'].parse(
      pluginFixtures['ui/contributions/read'].request,
    ),
    response: uiResponses['ui/contributions/read'].parse(
      pluginFixtures['ui/contributions/read'].response,
    ),
  },
  'ui/presentation/set': {
    request: uiRequests['ui/presentation/set'].parse(
      pluginFixtures['ui/presentation/set'].request,
    ),
    response: uiResponses['ui/presentation/set'].parse(
      pluginFixtures['ui/presentation/set'].response,
    ),
  },
  'plugins/settings/read': {
    request: pluginRequests['plugins/settings/read'].parse(
      pluginFixtures['plugins/settings/read'].request,
    ),
    response: pluginResponses['plugins/settings/read'].parse(
      pluginFixtures['plugins/settings/read'].response,
    ),
  },
  'plugins/enabled/set': {
    request: pluginRequests['plugins/enabled/set'].parse(
      pluginFixtures['plugins/enabled/set'].request,
    ),
    response: pluginResponses['plugins/enabled/set'].parse(
      pluginFixtures['plugins/enabled/set'].response,
    ),
  },
  'plugins/mutation/read': {
    request: pluginRequests['plugins/mutation/read'].parse(
      pluginFixtures['plugins/mutation/read'].request,
    ),
    response: pluginResponses['plugins/mutation/read'].parse(
      pluginFixtures['plugins/mutation/read'].response,
    ),
  },
  'plugins/snapshot': {
    request: PluginsSnapshotRequestSchema.parse(pluginsFixture.request),
    response: PluginsSnapshotSuccessResponseSchema.parse(
      pluginsFixture.response,
    ),
  },
  'agent/discovery/refresh': {
    request: AgentDiscoveryRefreshRequestSchema.parse(
      agentFixture.refresh.request,
    ),
    response: AgentDiscoveryRefreshSuccessResponseSchema.parse(
      agentFixture.refresh.response,
    ),
  },
  'agent/discovery/watch': {
    request: AgentDiscoveryWatchRequestSchema.parse(
      agentFixture.discovery.request,
    ),
    response: AgentDiscoveryWatchSuccessResponseSchema.parse(
      agentFixture.discovery.response,
    ),
  },
  'agent/expert/candidates/read': {
    request: AgentExpertCandidatesReadRequestSchema.parse(
      agentFixture.candidates.request,
    ),
    response: AgentExpertCandidatesReadSuccessResponseSchema.parse(
      agentFixture.candidates.response,
    ),
  },
  'agent/expert/register': {
    request: AgentExpertRegisterRequestSchema.parse(
      agentFixture.register.request,
    ),
    response: AgentExpertRegisterSuccessResponseSchema.parse(
      agentFixture.register.response,
    ),
  },
  'agent/expert/registration/read': {
    request: AgentExpertRegistrationReadRequestSchema.parse(
      agentFixture.registration.request,
    ),
    response: AgentExpertRegistrationReadSuccessResponseSchema.parse(
      agentFixture.registration.response,
    ),
  },
  'agent/expert/registration/list': {
    request: AgentExpertRegistrationListRequestSchema.parse(
      agentFixture.registrations.request,
    ),
    response: AgentExpertRegistrationListSuccessResponseSchema.parse(
      agentFixture.registrations.response,
    ),
  },
  'agent/expert/config/candidates/read': {
    request: AgentExpertConfigCandidatesReadRequestSchema.parse(
      agentFixture.configCandidates.request,
    ),
    response: AgentExpertConfigCandidatesReadSuccessResponseSchema.parse(
      agentFixture.configCandidates.response,
    ),
  },
  'agent/expert/config/change': {
    request: AgentExpertConfigChangeRequestSchema.parse(
      agentFixture.configChange.request,
    ),
    response: AgentExpertConfigChangeSuccessResponseSchema.parse(
      agentFixture.configChange.response,
    ),
  },
  'agent/expert/config/change/read': {
    request: AgentExpertConfigChangeReadRequestSchema.parse(
      agentFixture.configChangeRead.request,
    ),
    response: AgentExpertConfigChangeReadSuccessResponseSchema.parse(
      agentFixture.configChangeRead.response,
    ),
  },
  'agent/expert/unregister': {
    request: AgentExpertUnregisterRequestSchema.parse(
      agentFixture.unregister.request,
    ),
    response: AgentExpertUnregisterSuccessResponseSchema.parse(
      agentFixture.unregister.response,
    ),
  },
  'agent/expert/unregistration/read': {
    request: AgentExpertUnregistrationReadRequestSchema.parse(
      agentFixture.unregistration.request,
    ),
    response: AgentExpertUnregistrationReadSuccessResponseSchema.parse(
      agentFixture.unregistration.response,
    ),
  },
  'agent/expert/settings/read': {
    request: AgentExpertSettingsReadRequestSchema.parse(
      agentFixture.settings.request,
    ),
    response: AgentExpertSettingsReadSuccessResponseSchema.parse(
      agentFixture.settings.response,
    ),
  },
  'agent/expert/enabled/set': {
    request: AgentExpertEnabledSetRequestSchema.parse(
      agentFixture.enablement.request,
    ),
    response: AgentExpertEnabledSetSuccessResponseSchema.parse(
      agentFixture.enablement.response,
    ),
  },
  'agent/list': {
    request: AgentListRequestSchema.parse(agentFixture.request),
    response: AgentListSuccessResponseSchema.parse(agentFixture.response),
  },
  'agent/expert/skills/read': {
    request: AgentExpertSkillsReadRequestSchema.parse(
      agentFixture.skills.request,
    ),
    response: AgentExpertSkillsReadSuccessResponseSchema.parse(
      agentFixture.skills.response,
    ),
  },
  'agent/list/watch': {
    request: AgentListWatchRequestSchema.parse(agentFixture.watch.request),
    response: AgentListWatchSuccessResponseSchema.parse(
      agentFixture.watch.response,
    ),
  },
  'agent/execution/read': {
    request: AgentExecutionRequestSchema.parse(agentExecution.request),
    response: AgentExecutionSuccessResponseSchema.parse(
      agentExecution.response,
    ),
  },
  'diagnostics/access': {
    request: inspectionRequests['diagnostics/access'].parse(
      inspectionFixtures['diagnostics/access'].request,
    ),
    response: inspectionResponses['diagnostics/access'].parse(
      inspectionFixtures['diagnostics/access'].response,
    ),
  },
  'context/read': {
    request: inspectionRequests['context/read'].parse(
      inspectionFixtures['context/read'].request,
    ),
    response: inspectionResponses['context/read'].parse(
      inspectionFixtures['context/read'].response,
    ),
  },
  'artifact/release': {
    request: inspectionRequests['artifact/release'].parse(
      inspectionFixtures['artifact/release'].request,
    ),
    response: inspectionResponses['artifact/release'].parse(
      inspectionFixtures['artifact/release'].response,
    ),
  },
  'artifact/read': {
    request: inspectionRequests['artifact/read'].parse(
      inspectionFixtures['artifact/read'].request,
    ),
    response: inspectionResponses['artifact/read'].parse(
      inspectionFixtures['artifact/read'].response,
    ),
  },
  'workflow/list': {
    request: workflowRequests['workflow/list'].parse(
      workflowFixtures['workflow/list'].request,
    ),
    response: workflowResponses['workflow/list'].parse(
      workflowFixtures['workflow/list'].response,
    ),
  },
  'workflow/read': {
    request: workflowRequests['workflow/read'].parse(
      workflowFixtures['workflow/read'].request,
    ),
    response: workflowResponses['workflow/read'].parse(
      workflowFixtures['workflow/read'].response,
    ),
  },
  'workflow/submit': {
    request: workflowRequests['workflow/submit'].parse(
      workflowFixtures['workflow/submit'].request,
    ),
    response: workflowResponses['workflow/submit'].parse(
      workflowFixtures['workflow/submit'].response,
    ),
  },
  'workflow/admission/read': {
    request: workflowRequests['workflow/admission/read'].parse(
      workflowFixtures['workflow/admission/read'].request,
    ),
    response: workflowResponses['workflow/admission/read'].parse(
      workflowFixtures['workflow/admission/read'].response,
    ),
  },
  'workflow/cancel': {
    request: workflowRequests['workflow/cancel'].parse(
      workflowFixtures['workflow/cancel'].request,
    ),
    response: workflowResponses['workflow/cancel'].parse(
      workflowFixtures['workflow/cancel'].response,
    ),
  },
  'jobs/list': {
    request: jobsRequests['jobs/list'].parse(jobsFixtures['jobs/list'].request),
    response: jobsResponses['jobs/list'].parse(
      jobsFixtures['jobs/list'].response,
    ),
  },
  'jobs/read': {
    request: jobsRequests['jobs/read'].parse(jobsFixtures['jobs/read'].request),
    response: jobsResponses['jobs/read'].parse(
      jobsFixtures['jobs/read'].response,
    ),
  },
  'jobs/events/read': {
    request: jobsRequests['jobs/events/read'].parse(
      jobsFixtures['jobs/events/read'].request,
    ),
    response: jobsResponses['jobs/events/read'].parse(
      jobsFixtures['jobs/events/read'].response,
    ),
  },
  'jobs/submit': {
    request: jobsRequests['jobs/submit'].parse(
      jobsFixtures['jobs/submit'].request,
    ),
    response: jobsResponses['jobs/submit'].parse(
      jobsFixtures['jobs/submit'].response,
    ),
  },
  'jobs/admission/read': {
    request: jobsRequests['jobs/admission/read'].parse(
      jobsFixtures['jobs/admission/read'].request,
    ),
    response: jobsResponses['jobs/admission/read'].parse(
      jobsFixtures['jobs/admission/read'].response,
    ),
  },
  'jobs/cancel': {
    request: jobsRequests['jobs/cancel'].parse(
      jobsFixtures['jobs/cancel'].request,
    ),
    response: jobsResponses['jobs/cancel'].parse(
      jobsFixtures['jobs/cancel'].response,
    ),
  },
  'jobs/watch': {
    request: jobsRequests['jobs/watch'].parse(
      jobsFixtures['jobs/watch'].request,
    ),
    response: jobsResponses['jobs/watch'].parse(
      jobsFixtures['jobs/watch'].response,
    ),
  },
  'mcp/list': {
    request: McpListRequestSchema.parse(mcp.list.request),
    response: McpListSuccessResponseSchema.parse(mcp.list.response),
  },
  'mcp/discover': {
    request: McpDiscoverRequestSchema.parse(mcp.discover.request),
    response: McpDiscoverSuccessResponseSchema.parse(mcp.discover.response),
  },
  'skill/list': {
    request: SkillListRequestSchema.parse(skill.list.request),
    response: SkillListSuccessResponseSchema.parse(skill.list.response),
  },
  'skill/read': {
    request: SkillReadRequestSchema.parse(skill.read.request),
    response: SkillReadSuccessResponseSchema.parse(skill.read.response),
  },
  'service/catalog/watch': {
    request: ServiceWatchRequestSchema.parse(skill.watch.request),
    response: ServiceWatchSuccessResponseSchema.parse(skill.watch.response),
  },
  'preset/list': {
    request: PresetListRequestSchema.parse(presetFixture.request),
    response: PresetListSuccessResponseSchema.parse(presetFixture.response),
  },
  'model/list': {
    request: ModelListRequestSchema.parse(modelFixture.request),
    response: ModelListSuccessResponseSchema.parse(modelFixture.response),
  },
  'thread/create': {
    request: ThreadCreateRequestSchema.parse(threadFixture.create.request),
    response: ThreadCreateSuccessResponseSchema.parse(
      threadFixture.create.response,
    ),
  },
  'thread/read': {
    request: ThreadReadRequestSchema.parse(threadFixture.read.request),
    response: ThreadReadSuccessResponseSchema.parse(
      threadFixture.read.response,
    ),
  },
  'thread/list/watch': {
    request: ThreadListWatchRequestSchema.parse(threadFixture.watch.request),
    response: ThreadListWatchSuccessResponseSchema.parse(
      threadFixture.watch.response,
    ),
  },
  'thread/list': {
    request: ThreadListRequestSchema.parse(threadFixture.list.request),
    response: ThreadListSuccessResponseSchema.parse(
      threadFixture.list.response,
    ),
  },
  'thread/resume': {
    request: ThreadResumeRequestSchema.parse(threadFixture.resume.request),
    response: ThreadResumeSuccessResponseSchema.parse(
      threadFixture.resume.response,
    ),
  },
  'turn/start': {
    request: TurnStartRequestSchema.parse(turnFixture.start.request),
    response: TurnStartSuccessResponseSchema.parse(turnFixture.start.response),
  },
  'expert/task/cancel': {
    request: ExpertTaskCancelRequestSchema.parse(task.cancel.request),
    response: ExpertTaskCancelSuccessResponseSchema.parse(task.cancel.response),
  },
  'expert/task/cancel/approval/respond': {
    request: ExpertTaskCancelApprovalRequestSchema.parse(
      task.cancelApproval.request,
    ),
    response: ApprovalRespondSuccessResponseSchema.parse(
      task.cancelApproval.response,
    ),
  },
  'expert/task/read': {
    request: ExpertTaskReadRequestSchema.parse(task.read.request),
    response: ExpertTaskReadSuccessResponseSchema.parse(task.read.response),
  },
  'expert/task/refresh': {
    request: ExpertTaskRefreshRequestSchema.parse(task.refresh.request),
    response: ExpertTaskRefreshSuccessResponseSchema.parse(
      task.refresh.response,
    ),
  },
  'expert/turn/capability': {
    request: ExpertTurnCapabilityRequestSchema.parse(expert.Capability.request),
    response: ExpertTurnCapabilitySuccessResponseSchema.parse(
      expert.Capability.response,
    ),
  },
  'chat/turn/thread/create': {
    request: ChatTurnCreateRequestSchema.parse(chat.create.request),
    response: ChatTurnCreateSuccessResponseSchema.parse(chat.create.response),
  },
  'chat/turn/start': {
    request: ChatTurnStartRequestSchema.parse(chat.start.request),
    response: TurnStartSuccessResponseSchema.parse(chat.start.response),
  },
  'chat/turn/admission': {
    request: ChatTurnAdmissionRequestSchema.parse(chat.admission.request),
    response: ChatTurnAdmissionSuccessResponseSchema.parse(
      chat.admission.response,
    ),
  },
  'expert/turn/thread/create': {
    request: ExpertTurnThreadCreateRequestSchema.parse(
      expert.ThreadCreate.request,
    ),
    response: ThreadCreateSuccessResponseSchema.parse(
      expert.ThreadCreate.response,
    ),
  },
  'expert/turn/start': {
    request: ExpertTurnStartRequestSchema.parse(expert.Start.request),
    response: TurnStartSuccessResponseSchema.parse(expert.Start.response),
  },
  'expert/turn/admission': {
    request: ExpertTurnAdmissionRequestSchema.parse(expert.Admission.request),
    response: ExpertTurnAdmissionSuccessResponseSchema.parse(
      expert.Admission.response,
    ),
  },
  'expert/turn/watch': {
    request: ExpertTurnWatchRequestSchema.parse(expert.Watch.request),
    response: ExpertTurnWatchSuccessResponseSchema.parse(expert.Watch.response),
  },
  'expert/turn/unwatch': {
    request: ExpertTurnUnwatchRequestSchema.parse(expert.Unwatch.request),
    response: ExpertTurnUnwatchSuccessResponseSchema.parse(
      expert.Unwatch.response,
    ),
  },
  'expert/turn/read': {
    request: ExpertTurnReadRequestSchema.parse(expert.Read.request),
    response: ExpertTurnReadSuccessResponseSchema.parse(expert.Read.response),
  },
  'expert/turn/approval/respond': {
    request: ExpertTurnApprovalRequestSchema.parse(expert.Approval.request),
    response: ApprovalRespondSuccessResponseSchema.parse(
      expert.Approval.response,
    ),
  },
  'expert/turn/interrupt': {
    request: ExpertTurnInterruptRequestSchema.parse(expert.Interrupt.request),
    response: TurnInterruptSuccessResponseSchema.parse(
      expert.Interrupt.response,
    ),
  },
  'browser/turn/thread/create': {
    request: BrowserTurnThreadCreateRequestSchema.parse(
      browserTurnFixture.create.request,
    ),
    response: ThreadCreateSuccessResponseSchema.parse(
      browserTurnFixture.create.response,
    ),
  },
  'browser/turn/start': {
    request: BrowserTurnStartRequestSchema.parse(
      browserTurnFixture.start.request,
    ),
    response: TurnStartSuccessResponseSchema.parse(
      browserTurnFixture.start.response,
    ),
  },
  'browser/turn/admission': {
    request: BrowserTurnAdmissionRequestSchema.parse(
      browserTurnFixture.admission.request,
    ),
    response: BrowserTurnAdmissionSuccessResponseSchema.parse(
      browserTurnFixture.admission.response,
    ),
  },
  'browser/turn/interrupt': {
    request: BrowserTurnInterruptRequestSchema.parse(
      browserTurnFixture.interrupt.request,
    ),
    response: TurnInterruptSuccessResponseSchema.parse(
      browserTurnFixture.interrupt.response,
    ),
  },
  'browser/turn/approval/read': {
    request: BrowserTurnApprovalReadRequestSchema.parse(
      browserTurnFixture.approval.request,
    ),
    response: BrowserTurnApprovalReadSuccessResponseSchema.parse(
      browserTurnFixture.approval.response,
    ),
  },
  'browser/turn/approval/receipt/read': {
    request: BrowserTurnApprovalReceiptReadRequestSchema.parse(
      browserTurnFixture.approvalReceipt.request,
    ),
    response: BrowserTurnApprovalReceiptReadSuccessResponseSchema.parse(
      browserTurnFixture.approvalReceipt.response,
    ),
  },
  'browser/turn/delegation/read': {
    request: BrowserTurnDelegationReadRequestSchema.parse(
      browserTurnFixture.delegation.request,
    ),
    response: BrowserTurnDelegationReadSuccessResponseSchema.parse(
      browserTurnFixture.delegation.response,
    ),
  },
  'browser/turn/delegation/unwatch': {
    request: BrowserTurnDelegationUnwatchRequestSchema.parse(
      browserTurnFixture.delegationUnwatch.request,
    ),
    response: BrowserTurnDelegationUnwatchSuccessResponseSchema.parse(
      browserTurnFixture.delegationUnwatch.response,
    ),
  },
  'browser/turn/delegation/watch': {
    request: BrowserTurnDelegationWatchRequestSchema.parse(
      browserTurnFixture.delegationWatch.request,
    ),
    response: BrowserTurnDelegationWatchSuccessResponseSchema.parse(
      browserTurnFixture.delegationWatch.response,
    ),
  },
  'browser/turn/outline/read': {
    request: BrowserTurnOutlineReadRequestSchema.parse(
      browserTurnFixture.outline.request,
    ),
    response: BrowserTurnOutlineReadSuccessResponseSchema.parse(
      browserTurnFixture.outline.response,
    ),
  },
  'browser/turn/result/read': {
    request: BrowserTurnResultReadRequestSchema.parse(
      browserTurnFixture.result.request,
    ),
    response: BrowserTurnResultReadSuccessResponseSchema.parse(
      browserTurnFixture.result.response,
    ),
  },
  'workspace/read/grant/current': {
    request: WorkspaceReadCurrentGrantRequestSchema.parse(
      workspaceReadFixture.grant.request,
    ),
    response: WorkspaceReadCurrentGrantSuccessResponseSchema.parse(
      workspaceReadFixture.grant.response,
    ),
  },
  'workspace/read/grant/unwatch': {
    request: WorkspaceReadGrantUnwatchRequestSchema.parse(
      workspaceReadFixture.unwatch.request,
    ),
    response: WorkspaceReadGrantUnwatchSuccessResponseSchema.parse(
      workspaceReadFixture.unwatch.response,
    ),
  },
  'workspace/read/grant/watch': {
    request: WorkspaceReadGrantWatchRequestSchema.parse(
      workspaceReadFixture.watch.request,
    ),
    response: WorkspaceReadGrantWatchSuccessResponseSchema.parse(
      workspaceReadFixture.watch.response,
    ),
  },
  'workspace/read/thread/create': {
    request: WorkspaceReadThreadCreateRequestSchema.parse(
      workspaceReadFixture.create.request,
    ),
    response: ThreadCreateSuccessResponseSchema.parse(
      workspaceReadFixture.create.response,
    ),
  },
  'workspace/read/start': {
    request: WorkspaceReadStartRequestSchema.parse(
      workspaceReadFixture.start.request,
    ),
    response: TurnStartSuccessResponseSchema.parse(
      workspaceReadFixture.start.response,
    ),
  },
  'workspace/read/admission': {
    request: WorkspaceReadAdmissionRequestSchema.parse(
      workspaceReadFixture.admission.request,
    ),
    response: WorkspaceReadAdmissionSuccessResponseSchema.parse(
      workspaceReadFixture.admission.response,
    ),
  },
  'workspace/read/result': {
    request: WorkspaceReadResultRequestSchema.parse(
      workspaceReadFixture.result.request,
    ),
    response: WorkspaceReadResultSuccessResponseSchema.parse(
      workspaceReadFixture.result.response,
    ),
  },
  'thread/turn/locate': {
    request: ThreadTurnLocateRequestSchema.parse(
      turnFixture.locateTurn.request,
    ),
    response: ThreadTurnLocateSuccessResponseSchema.parse(
      turnFixture.locateTurn.response,
    ),
  },
  'thread/turn/read': {
    request: ThreadTurnReadRequestSchema.parse(turnFixture.threadTurn.request),
    response: ThreadTurnReadSuccessResponseSchema.parse(
      turnFixture.threadTurn.response,
    ),
  },
  'turn/read': {
    request: TurnReadRequestSchema.parse(turnFixture.read.request),
    response: TurnReadSuccessResponseSchema.parse(turnFixture.read.response),
  },
  'turn/interrupt': {
    request: TurnInterruptRequestSchema.parse(turnFixture.interrupt.request),
    response: TurnInterruptSuccessResponseSchema.parse(
      turnFixture.interrupt.response,
    ),
  },
  'approval/respond': {
    request: ApprovalRespondRequestSchema.parse(approvalFixture.request),
    response: ApprovalRespondSuccessResponseSchema.parse(
      approvalFixture.response,
    ),
  },
  'events/read': {
    request: EventsReadRequestSchema.parse(eventFixture.read.request),
    response: EventsReadSuccessResponseSchema.parse(eventFixture.read.response),
  },
  'thread/subscribe': {
    request: ThreadSubscribeRequestSchema.parse(eventFixture.subscribe.request),
    response: ThreadSubscribeSuccessResponseSchema.parse(
      eventFixture.subscribe.response,
    ),
  },
  'thread/unsubscribe': {
    request: ThreadUnsubscribeRequestSchema.parse(
      eventFixture.unsubscribe.request,
    ),
    response: ThreadUnsubscribeSuccessResponseSchema.parse(
      eventFixture.unsubscribe.response,
    ),
  },
  'history/watch': {
    request: HistoryWatchRequestSchema.parse(historyFixture.watch.request),
    response: HistoryWatchSuccessResponseSchema.parse(
      historyFixture.watch.response,
    ),
  },
  'history/read': {
    request: HistoryReadRequestSchema.parse(historyFixture.request),
    response: HistoryReadSuccessResponseSchema.parse(historyFixture.response),
  },
} satisfies {
  [TMethod in HarnessRequestMethod]: {
    request: HarnessRequest<TMethod>
    response: HarnessSuccessResponse<TMethod>
  }
}

/** 两个方向的通知也必须复用已有消息格式。 */
const notifications = {
  initialized: InitializedNotificationSchema.parse(
    initializeFixture.initialized,
  ),
  'jobs/changed': JobsChangedNotificationSchema.parse({
    ...skill.changed,
    method: 'jobs/changed',
  }),
  'service/catalog/changed': ServiceCatalogChangedNotificationSchema.parse(
    skill.changed,
  ),
  'thread/list/changed': ThreadListChangedNotificationSchema.parse(
    threadFixture.watch.changed,
  ),
  'history/changed': HistoryChangedNotificationSchema.parse(
    historyFixture.watch.changed,
  ),
  'thread/event': ThreadEventNotificationSchema.parse(
    eventFixture.notifications[0],
  ),
  'agent/discovery/changed': AgentDiscoveryChangedNotificationSchema.parse(
    agentFixture.discovery.changed,
  ),
  'agent/list/changed': AgentListChangedNotificationSchema.parse(
    agentFixture.watch.changed,
  ),
  'expert/turn/changed': ExpertTurnChangedNotificationSchema.parse(
    expert.Changed,
  ),
  'browser/turn/delegation/changed':
    BrowserTurnDelegationChangedNotificationSchema.parse(
      browserTurnFixture.delegationWatch.changed,
    ),
  'workspace/read/grant/changed':
    WorkspaceReadGrantChangedNotificationSchema.parse(
      workspaceReadFixture.watch.changed,
    ),
} satisfies {
  [TMethod in HarnessNotificationMethod]: HarnessNotification<TMethod>
}

/** 保留故意无效的消费者代码，只由 tsc 检查，不在运行时调用。 */
function _checkRejectedConsumers() {
  // @ts-expect-error 未知方法不属于封闭请求表。
  type _UnknownRequest = HarnessRequest<'unknown/method'>
  // @ts-expect-error 请求表不能用通知名索引。
  type _NotificationAsRequest = HarnessRequestMap['thread/event']
  // @ts-expect-error 通知表不能用请求名索引。
  type _RequestAsNotification = HarnessNotificationMap['turn/start']
  // @ts-expect-error 无参请求必须省略 params，不能传空对象。
  const _emptyParams: HarnessRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'health/ping',
    params: {},
  }
  // @ts-expect-error 无参请求也不能显式传 undefined。
  const _undefinedParams: HarnessRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'capabilities/read',
    params: undefined,
  }
  // @ts-expect-error 默认创建也必须传入参数对象。
  const _missingParams: HarnessRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'thread/create',
  }
  // @ts-expect-error 联合请求仍须保持方法与参数匹配。
  const _mixedRequest: HarnessRequest<'thread/read' | 'turn/start'> = {
    jsonrpc: '2.0',
    id: 1,
    method: 'turn/start',
    params: { threadId: 'thr_1' },
  }
  // @ts-expect-error 无参分支不能让同一联合中的有参分支省略参数。
  const _mixedNoParams: HarnessRequest<'health/ping' | 'thread/read'> = {
    jsonrpc: '2.0',
    id: 1,
    method: 'thread/read',
  }
  const _injectedScope: HarnessRequest<'history/read'> = {
    jsonrpc: '2.0',
    id: 1,
    method: 'history/read',
    // @ts-expect-error 宿主 Profile 不能由客户端参数选择。
    params: { threadId: 'thr_1', profileId: 'other' },
  }
  const _nullId: HarnessRequest = {
    jsonrpc: '2.0',
    // @ts-expect-error 请求 ID 不能使用 null。
    id: null,
    method: 'health/ping',
  }
  const _notificationId: HarnessNotification = {
    jsonrpc: '2.0',
    // @ts-expect-error initialized 不能携带请求 ID。
    id: 1,
    method: 'initialized',
  }
  const _initializedParams: HarnessNotification = {
    jsonrpc: '2.0',
    method: 'initialized',
    // @ts-expect-error initialized 必须省略参数，不能传空对象。
    params: {},
  }
  // @ts-expect-error 无参通知也不能显式传 undefined。
  const _initializedUndefined: HarnessNotification = {
    jsonrpc: '2.0',
    method: 'initialized',
    params: undefined,
  }
  // @ts-expect-error thread/event 必须携带订阅通知载荷。
  const _missingEvent: HarnessNotification = {
    jsonrpc: '2.0',
    method: 'thread/event',
  }
  // @ts-expect-error 服务端不能按客户端通知类型发送 thread/event。
  const _wrongClientDirection: HarnessClientNotification =
    notifications['thread/event']
  // @ts-expect-error 客户端不能按服务端通知类型发送 initialized。
  const _wrongServerDirection: HarnessServerNotification =
    notifications.initialized
  const _wrongResult: HarnessSuccessResponse<'health/ping'> = {
    jsonrpc: '2.0',
    id: 1,
    // @ts-expect-error 活性结果不能用历史页替代。
    result: samples['history/read'].response.result,
  }
  const _responseMethod: HarnessSuccessResponse<'health/ping'> = {
    ...samples['health/ping'].response,
    // @ts-expect-error 成功响应不添加 method 字段。
    method: 'health/ping',
  }
  // @ts-expect-error 成功结果与错误不能同时出现。
  const _mixedResponse: HarnessResponse<'health/ping'> = {
    ...samples['health/ping'].response,
    error: { code: -32603, message: 'Failure' },
  }
}

describe('方法映射与已有消息组合', () => {
  for (const [method, { request, response }] of Object.entries(samples)) {
    test(`${method} 保持请求与结果的既有 wire 格式`, () => {
      expect<string>(request.method).toBe(method)
      expect(response.id).toBe(request.id)
      for (const message of [request, response]) {
        expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
          success: true,
          data: message,
        })
      }
    })
  }

  test('完整请求联合恰好覆盖各具体 Schema 的输出类型', () => {
    type KnownRequests = (typeof samples)[keyof typeof samples]['request']
    expectTypeOf<HarnessRequest>().toExtend<KnownRequests>()
    expectTypeOf<KnownRequests>().toExtend<HarnessRequest>()
    expectTypeOf<HarnessRequestMethod>().toEqualTypeOf<keyof typeof samples>()
    expect(Object.keys(samples)).toHaveLength(102)
  })

  test('按方法名取得参数与结果，无参标记不构成 JSON 载荷', () => {
    expectTypeOf<
      HarnessRequestParams<'health/ping'>
    >().toEqualTypeOf<undefined>()
    expectTypeOf<
      HarnessRequestParams<'capabilities/read'>
    >().toEqualTypeOf<undefined>()
    expectTypeOf<HarnessRequestParams<'turn/start'>>().toEqualTypeOf<
      (typeof samples)['turn/start']['request']['params']
    >()
    expectTypeOf<HarnessRequestResult<'history/read'>>().toEqualTypeOf<
      (typeof samples)['history/read']['response']['result']
    >()
    expect('params' in samples['health/ping'].request).toBe(false)
    expect('params' in samples['capabilities/read'].request).toBe(false)
    const create: HarnessRequest<'thread/create'> = {
      jsonrpc: '2.0',
      id: 0,
      method: 'thread/create',
      params: {},
    }
    expect(create.params).toEqual({})
  })

  test('默认请求联合可以通过 method 收窄到对应参数', () => {
    const request: HarnessRequest = samples['turn/start'].request
    if (request.method !== 'turn/start') throw new Error('Expected turn/start')
    expectTypeOf(request.params).toEqualTypeOf<
      HarnessRequestParams<'turn/start'>
    >()
    expect(request.params.clientRequestId).toBe(
      turnFixture.start.request.params.clientRequestId,
    )
  })

  test('同一结果类型可以走成功或通用错误响应，错误不增加 method', () => {
    const success: HarnessResponse<'health/ping'> =
      samples['health/ping'].response
    const failure: HarnessResponse<'health/ping'> =
      JsonRpcErrorResponseSchema.parse(approvalFixture.expiredErrorResponse)
    expect(success.result.status).toBe('ok')
    expect(failure.error.code).toBe(-32000)
    expect('method' in failure).toBe(false)
  })
})

describe('通知映射与方向', () => {
  test('客户端确认握手，服务端通知 Thread 事件、目录、委派及授予变更', () => {
    expectTypeOf<HarnessClientNotificationMethod>().toEqualTypeOf<'initialized'>()
    expectTypeOf<HarnessServerNotificationMethod>().toEqualTypeOf<
      | 'thread/event'
      | 'history/changed'
      | 'jobs/changed'
      | 'service/catalog/changed'
      | 'thread/list/changed'
      | 'agent/list/changed'
      | 'agent/discovery/changed'
      | 'workspace/read/grant/changed'
      | 'browser/turn/delegation/changed'
      | 'expert/turn/changed'
    >()
    expectTypeOf<HarnessNotificationMethod>().toEqualTypeOf<
      keyof typeof notifications
    >()
    expectTypeOf<
      HarnessNotificationParams<'initialized'>
    >().toEqualTypeOf<undefined>()
    expectTypeOf<HarnessNotificationParams<'thread/event'>>().toEqualTypeOf<
      (typeof notifications)['thread/event']['params']
    >()
    expect(Object.keys(notifications)).toHaveLength(11)
  })

  test.each(Object.values(notifications))(
    '已知通知可以 JSON 往返 %#',
    (notification) => {
      const message: HarnessNotification = notification
      expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
        success: true,
        data: message,
      })
      expect('id' in message).toBe(false)
    },
  )

  test('有载荷通知可以按名称和持久事件类型继续收窄', () => {
    const notification: HarnessNotification = notifications['thread/event']
    if (notification.method !== 'thread/event')
      throw new Error('Expected event')
    const { event } = notification.params
    if (event.type !== 'item/text_delta') throw new Error('Expected text delta')
    expectTypeOf(event.payload.delta).toEqualTypeOf<string>()
    expect(event.payload.delta).toBe('A😀')
  })
})
