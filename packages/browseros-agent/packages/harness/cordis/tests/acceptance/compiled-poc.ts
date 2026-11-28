import {
  verifyMissingDependency,
  verifyScopeDisposal,
  verifyServiceIsolation,
  verifyStartupRollback,
} from '../fixtures/probe-plugins'

// 独立进程即使卡在永不结算的清理操作，也必须以失败结束。
const timeout = setTimeout(() => {
  console.error('Cordis 编译产物验收超时')
  process.exit(1)
}, 15000)
try {
  await verifyScopeDisposal()
  await verifyServiceIsolation()
  await verifyMissingDependency()
  await verifyStartupRollback()
  console.log('Cordis POC 通过：依赖注入、作用域隔离、异步释放、失败回滚及重试')
} finally {
  clearTimeout(timeout)
}
