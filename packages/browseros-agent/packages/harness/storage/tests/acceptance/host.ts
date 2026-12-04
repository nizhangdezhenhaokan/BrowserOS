import { createStaticHostLifecycle } from '../../../boot/src/lifecycle/static-host-lifecycle'
import { runCompiledGoal } from './compiled-goal'
import { runCompiledInteraction } from './compiled-interaction'
import { runCompiledNativeIpc } from './compiled-native-ipc'
import { runCompiledPlan } from './compiled-plan'
import { runC6Host } from './host-fixture'

// Windows 静态验收产物在编译时固定装配。
if (process.argv[2] === '--goal')
  await runCompiledGoal(createStaticHostLifecycle)
else if (process.argv[2] === '--plan')
  await runCompiledPlan(createStaticHostLifecycle)
else if (process.argv[2] === '--interaction')
  await runCompiledInteraction(createStaticHostLifecycle)
else if (process.argv[2] === '--native-stdio')
  await runCompiledNativeIpc(createStaticHostLifecycle)
else await runC6Host('static', createStaticHostLifecycle)
