/** 用原生 Promise 观察活动退出或句柄释放，保留跨 realm 支持。 */
export function awaitRunExit(read: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    Promise.prototype.then.call(read(), () => resolve(), reject)
  })
}
