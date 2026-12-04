import { write } from 'node:fs'
import { type Readable, Writable } from 'node:stream'
import type {
  HostLifecycle,
  HostRuntimeOptions,
} from '@browseros/harness-boot/lifecycle/host-runtime'
import {
  HostIpcHandshakeResultSchema,
  type HostIpcLaunchIdentity,
  HostIpcLaunchIdentitySchema,
} from '@browseros/harness-protocol/native/host-ipc'
import { createNativeStdio } from './native-stdio'

/** Bun 的标准输出流在 Windows 上同步阻塞，fd 写入交给后台 I/O。 */
function nativeStdout() {
  return new Writable({
    write(this: Writable, chunk: Buffer, _encoding, done) {
      const writeRemaining = (offset: number) => {
        write(
          1,
          chunk,
          offset,
          chunk.length - offset,
          null,
          (error, written) => {
            if (this.destroyed) done()
            else if (error) done(error)
            else if (written === 0)
              done(new Error('Native stdout made no progress'))
            else if (offset + written === chunk.length) done()
            else writeRemaining(offset + written)
          },
        )
      }
      writeRemaining(0)
    },
  })
}

/** 启动和 EOF 收尾沿用 Boot，协议 I/O 仅持有本次启动的身份。 */
export async function runNativeHost({
  identity,
  bootstrap,
  createHost,
  input = process.stdin,
  output,
  onReady,
  writeTimeoutMs,
}: {
  identity: HostIpcLaunchIdentity
  bootstrap: HostRuntimeOptions['bootstrap']
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>
  input?: Readable
  output?: Writable
  onReady?: () => void
  writeTimeoutMs?: number
}): Promise<void> {
  const transport = createNativeStdio(
    {
      ...HostIpcLaunchIdentitySchema.parse(identity),
      hostEpoch: HostIpcHandshakeResultSchema.shape.hostEpoch.parse(
        bootstrap.hostEpoch,
      ),
    },
    input,
    output ?? nativeStdout(),
    writeTimeoutMs,
  )
  const host = await createHost({
    bootstrap,
    controlPlane: transport.controlPlane,
    startupRollbackTimeoutMs: 5_000,
  })
  let failure: { cause: unknown } | undefined
  try {
    await host.start()
    onReady?.()
    await transport.run()
  } catch (cause) {
    failure = { cause }
  }
  const result = await host.shutdown({
    signal: AbortSignal.timeout(5_000),
    deadlineAt: bootstrap.core.clock.now() + 5_000,
  })
  if (result.status !== 'stopped')
    throw new Error(
      `Native Host shutdown incomplete: ${result.reason}`,
      failure,
    )
  if (failure) throw failure.cause
}
