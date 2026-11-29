import { createStaticHostLifecycle } from '../../../boot/src/lifecycle/static-host-lifecycle'
import { runC6Host } from './host-fixture'

// Windows 静态验收产物在编译时固定装配。
await runC6Host('static', createStaticHostLifecycle)
