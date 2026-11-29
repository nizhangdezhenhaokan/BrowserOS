import { createHostLifecycle } from '../../../boot/src/lifecycle/host-lifecycle'
import { runC6Host } from './host-fixture'

// Windows Cordis 验收产物明确走插件装配。
await runC6Host('cordis', (options) =>
  createHostLifecycle({ ...options, composition: 'cordis' }),
)
