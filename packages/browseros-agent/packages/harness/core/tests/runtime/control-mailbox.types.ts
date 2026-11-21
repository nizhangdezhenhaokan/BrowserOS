/** 仅编译的调度消费者，不作为运行时测试执行。 */
import type {
  ControlMailbox,
  ControlMailboxSnapshot,
  createControlMailbox,
} from '@browseros/harness-core/runtime/control-mailbox'

type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type Coverage = [
  Assert<Same<ReturnType<typeof createControlMailbox>, ControlMailbox>>,
  Assert<Same<ReturnType<ControlMailbox['idle']>, Promise<void>>>,
  Assert<Same<ReturnType<ControlMailbox['inspect']>, ControlMailboxSnapshot>>,
  Assert<Same<keyof ControlMailbox, 'submit' | 'idle' | 'close' | 'inspect'>>,
]
/** 不暴露仓储/执行或取消权；接纳后的任务只有原返回 Promise 和 owner 负责监督。 */
export function consume(box: ControlMailbox) {
  const count: Promise<number> = box.submit(async () => 1)
  void count
  // @ts-expect-error 不接受同步业务返回值，短操作必须明确交回完成 Promise。
  box.submit(() => 1)
  // @ts-expect-error 不把连接 signal 变成已接纳事务的取消权。
  box.submit(async () => 1, { signal: new AbortController().signal })
  // @ts-expect-error 没有原始仓储入口。
  box.persistence
  // @ts-expect-error 不能通过邮箱派发 Driver。
  box.execute()
  // @ts-expect-error 状态快照只读。
  box.inspect().pending = 0
  // @ts-expect-error 原方法只读。
  box.close = () => {}
}
