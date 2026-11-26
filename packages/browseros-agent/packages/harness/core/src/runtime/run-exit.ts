/** 用原生 Promise 观察活动退出或句柄释放，保留跨 realm 支持。 */
export function awaitRunExit(read: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    Promise.prototype.then.call(read(), () => resolve(), reject)
  })
}

/** 保留原清理证据，调用方不能将收尾未确认当作普通业务失败。 */
export class UnconfirmedRunExitError extends AggregateError {
  constructor(causes: readonly unknown[]) {
    super(causes, '执行活动的退出或资源释放尚未确认')
  }
}
