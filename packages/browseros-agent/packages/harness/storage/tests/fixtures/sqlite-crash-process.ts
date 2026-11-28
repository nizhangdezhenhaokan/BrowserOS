/** 收到完整的边界标记才终止旧进程，错误中保留子进程诊断。 */
export async function killSqliteHostAt(
  childScript: string,
  boundary: string,
  path: string,
  ...args: string[]
) {
  const child = Bun.spawn(
    [process.execPath, childScript, boundary, path, ...args],
    {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  const stderr = new Response(child.stderr).text()
  const stdout = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, 12_000)
  try {
    let marker = ''
    while (!marker.includes('\n')) {
      const chunk = await stdout.read()
      if (chunk.done) throw new Error('旧 Host 提前退出')
      marker += chunk.value
    }
    if (
      timedOut ||
      marker !== `${boundary}\n` ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      throw new Error(`旧 Host 未在指定事务边界等待：${JSON.stringify(marker)}`)
    child.kill('SIGKILL')
    await child.exited
    if (child.signalCode !== 'SIGKILL')
      throw new Error('旧 Host 未按指定信号退出')
  } catch (cause) {
    child.kill('SIGKILL')
    await child.exited
    throw new Error(`旧 Host 未完成崩溃测试握手：${await stderr}`, { cause })
  } finally {
    clearTimeout(timer)
    await stdout.cancel()
    await stderr
  }
}
