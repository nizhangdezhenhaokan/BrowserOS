import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { jobsParams } from '@browseros/harness-protocol/app/jobs'
import type { WorkflowChoice } from '@browseros/harness-protocol/app/workflow'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { startChatProvider } from './native-chat-provider'

export async function seedNativeJobs(
  path: string,
  principal: NativeProfileBinding,
  grants = Object.keys(jobsParams),
  workflows: WorkflowChoice[] = [],
) {
  const config = join(dirname(path), 'background-jobs.json')
  const update = async (revision: string) =>
    writeFile(
      config,
      JSON.stringify({
        ...principal,
        revision,
        grants,
        ...(workflows.length && { workflows }),
      }),
    )
  await update('background-v1')
  const model = await startChatProvider(path, principal, false, true)
  return {
    model,
    update,
    config,
    environment: { ...model.environment, HARNESS_NATIVE_JOBS_CONFIG: config },
    [Symbol.dispose]() {
      model[Symbol.dispose]()
    },
  }
}
