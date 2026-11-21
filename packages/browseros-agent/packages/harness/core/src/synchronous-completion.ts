/** Controller 与 Core owner 共用同步移交检查；调用方保留违约返回值和未确认状态。 */
export function requireSynchronousCompletion(
  value: unknown,
  retain: (value: unknown) => void,
): void {
  if (value === undefined) return
  retain(value)
  try {
    // 仅观察真实 Promise，不执行任意 thenable；晚到结果不能撤销同步移交违约。
    Promise.prototype.then.call(
      value,
      () => {},
      () => {},
    )
  } catch {
    /* 非 Promise 同样违反同步完成约定。 */
  }
  throw new Error('停止与释放必须同步完成')
}
