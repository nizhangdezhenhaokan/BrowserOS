import {
  createPluginBootstrap,
  type PluginBootstrapExtensions,
} from '../plugin-bootstrap'
import {
  createHostRuntime,
  type HostLifecycle,
  type HostRuntimeOptions,
} from './host-runtime'
import { createStaticHostLifecycle } from './static-host-lifecycle'

export type {
  HostControlPlane,
  HostControlPlaneContext,
  HostControlPlaneServices,
  HostLifecycle,
  HostPhase,
  HostShutdownResult,
} from './host-runtime'

export type HostLifecycleOptions = HostRuntimeOptions &
  (
    | { readonly composition?: 'static'; readonly plugins?: never }
    | {
        readonly composition: 'cordis'
        readonly plugins?: PluginBootstrapExtensions
      }
  )

/** 保留既有组合入口，编译期只需要静态装配的消费者可直接使用独立入口。 */
export async function createHostLifecycle(
  options: HostLifecycleOptions,
): Promise<HostLifecycle> {
  const composition = options.composition
  if (composition === undefined || composition === 'static')
    return createStaticHostLifecycle(options)
  return createHostRuntime(options, (bootstrap) => {
    if (composition !== 'cordis') throw new Error('未知 Host 装配方式')
    return createPluginBootstrap(bootstrap, options.plugins)
  })
}
