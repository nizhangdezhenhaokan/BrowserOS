import { jobsParams } from '@browseros/harness-protocol/app/jobs'
import {
  WorkflowChoiceSchema,
  workflowParams,
} from '@browseros/harness-protocol/app/workflow'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { seedNativeJobs } from './native-jobs'

export const workflowGrants = Object.keys({ ...jobsParams, ...workflowParams })
export const seedNativeWorkflow = (
  path: string,
  principal: NativeProfileBinding,
  grants = workflowGrants,
) => seedNativeJobs(path, principal, grants, [...WorkflowChoiceSchema.options])
