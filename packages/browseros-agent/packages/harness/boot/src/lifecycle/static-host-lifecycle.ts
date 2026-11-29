import { createCoreBootstrap } from '../core-bootstrap'
import { createHostRuntime, type HostRuntimeOptions } from './host-runtime'

/** 固定静态 Boot 的运行时入口，独立产品和 C6 可以直接编译此入口。 */
export function createStaticHostLifecycle(options: HostRuntimeOptions) {
  return createHostRuntime(options, createCoreBootstrap)
}
