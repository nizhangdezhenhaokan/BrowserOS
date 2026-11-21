/** 只编译的窄门面消费者，不执行此文件。 */
import {
  type CoreRuntimeFacade,
  createRuntimeFacade,
  type RuntimeFacadeDependencies,
} from '@browseros/harness-core/runtime/runtime-facade'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'

type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type Coverage = [
  Assert<Same<CoreRuntimeFacade['readHistory'], RuntimeFacade['readHistory']>>,
  Assert<Same<CoreRuntimeFacade['startTurn'], RuntimeFacade['startTurn']>>,
  Assert<
    Same<
      keyof CoreRuntimeFacade,
      | 'createThread'
      | 'readThread'
      | 'listThreads'
      | 'startTurn'
      | 'readTurn'
      | 'interruptTurn'
      | 'readHistory'
    >
  >,
  Assert<
    Same<
      keyof RuntimeFacadeDependencies,
      'threads' | 'turns' | 'history' | 'maxCalls' | 'onUnconfirmedThread'
    >
  >,
]
/** 控制面仅由装配 owner 持有；不宣称已经实现完整 RuntimeFacade。 */
export function consume(input: RuntimeFacadeDependencies) {
  const runtime = createRuntimeFacade(input)
  // @ts-expect-error 调用面不拥有开放入口的资格。
  runtime.facade.open()
  // @ts-expect-error 调用面没有停止权。
  runtime.facade.stop()
  // @ts-expect-error 原子事件流尚未实现。
  runtime.facade.openThreadEvents()
  // @ts-expect-error 不用空方法补齐完整门面。
  const full: RuntimeFacade = runtime.facade
  void full
  // @ts-expect-error 默认放行/空历史服务不可省略。
  createRuntimeFacade({
    threads: input.threads,
    turns: input.turns,
    maxCalls: 1,
    onUnconfirmedThread: () => {},
  })
  // @ts-expect-error 返回方法不可替换。
  runtime.facade.readHistory = async () => {
    throw new Error('不可替换')
  }
  // @ts-expect-error 未决定位只读。
  runtime.owner.pendingThreadCreations().pop()
}
