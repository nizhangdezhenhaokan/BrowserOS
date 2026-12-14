import { dlopen, ptr } from 'bun:ffi'
import { expect, test } from 'bun:test'
import {
  link,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  finishWindowsJob,
  startWindowsJobSubprocess,
} from '../src/backends/windows-job'
import { startWindowsJobAppContainer } from '../src/backends/windows-job-appcontainer'
import { openWindowsJob, resumeJobRoot } from '../src/backends/windows-job-ffi'
import { windowsSecurity } from '../src/backends/windows-restricted-token'
import { watchProcesses } from './fixtures/windows-job-host'
import {
  verifyWindowsLpacNamedMapping,
  windowsLpacNamedMappingProbeArgs,
} from './fixtures/windows-lpac-named-mapping'
import { verifyWindowsLpacNamedPipe } from './fixtures/windows-lpac-named-pipe'
import {
  deployWindowsLpacProbe,
  lpacReadOnlyInput,
  lpacWritableOutput,
  openWindowsLpacLoopbackPeer,
  openWindowsLpacUdpLoopbackPeer,
  probeWindowsFileWrites,
  stageWindowsLpacCombinedProbe,
  stageWindowsLpacFileProbe,
  stageWindowsLpacOutputProbe,
  verifyWindowsLpacLoopbackEndpointReleased,
  verifyWindowsLpacParentHandle,
  verifyWindowsLpacUnixSocket,
  windowsLpacChildProbeArgs,
  windowsLpacChildResult,
  windowsLpacCombinedProbeArgs,
  windowsLpacFileProbeArgs,
  windowsLpacIcmpEchoDenied,
  windowsLpacIcmpEchoProbeArgs,
  windowsLpacIcmpEchoProbes,
  windowsLpacIcmpEchoTarget,
  windowsLpacLoopbackDenial,
  windowsLpacLoopbackProbeArgs,
  windowsLpacOutputProbeArgs,
  windowsLpacParentHandleAccess,
  windowsLpacParentHandleProbeArgs,
  windowsLpacParentHandleProbes,
  windowsLpacProbeArgs,
  windowsLpacProbeCommand,
  windowsLpacUdpDenial,
  windowsLpacUdpProbeArgs,
  windowsLpacUnixSocketProbeArgs,
  windowsOrdinaryChildResult,
} from './fixtures/windows-lpac-probe'

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)

async function withDeployment(
  run: (cwd: string, executable: string) => Promise<void>,
) {
  const owned = await mkdtemp(join(tmpdir(), 'harness lpac '))
  try {
    const cwd = join(owned, 'deployment')
    const executable = await deployWindowsLpacProbe(cwd, process.execPath)
    await run(cwd, executable)
  } finally {
    await rm(owned, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 50,
    })
  }
}

function acl(path: string) {
  const inspection = Bun.spawnSync(['icacls.exe', path])
  expect(inspection.exitCode).toBe(0)
  return inspection.stdout.toString()
}

/** 保留真实令牌的包 SID 副本，退出后独立核对 Windows 身份登记。 */
function readPackageSid(pid: number) {
  const api = windowsSecurity()
  const process = api.OpenProcess(0x1000, 0, pid)
  if (!process) throw new Error('Cannot inspect LPAC test process')
  const slot = Buffer.alloc(8)
  const sid = Buffer.alloc(80)
  const length = Buffer.alloc(4)
  try {
    expect(api.OpenProcessToken(process, 8, ptr(slot))).toBe(1)
    const token = slot.readBigUInt64LE()
    try {
      expect(
        api.GetTokenInformation(token, 31, ptr(sid), sid.length, ptr(length)),
      ).toBe(1)
      expect(sid.readBigUInt64LE()).not.toBe(0n)
      return sid
    } finally {
      api.CloseHandle(token)
    }
  } finally {
    api.CloseHandle(process)
  }
}

function lookupPackageSid(sid: Buffer) {
  const library = dlopen('kernelbase.dll', {
    AppContainerLookupMoniker: { args: ['ptr', 'ptr'], returns: 'i32' },
    AppContainerFreeMemory: { args: ['ptr'], returns: 'void' },
  })
  const slot = Buffer.alloc(8)
  try {
    const status = library.symbols.AppContainerLookupMoniker(
      sid.readBigUInt64LE(),
      ptr(slot),
    )
    const name = slot.readBigUInt64LE()
    if (name) library.symbols.AppContainerFreeMemory(name)
    return status
  } finally {
    library.close()
  }
}

windows(
  '固定输入独立授权，Windows 拒绝同目录及外部对照文件读取',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const files = await stageWindowsLpacFileProbe(
        cwd,
        join(dirname(cwd), 'outside.txt'),
      )
      const command = windowsLpacProbeCommand(
        cwd,
        executable,
        windowsLpacFileProbeArgs(files.paths),
      )
      const baseline = files.paths.map(acl)
      // 同一 exe、argv 和文件依次提供阳性、无输入授权和单文件授权对照。
      for (const mode of [
        'ordinary',
        'lpac-without-input',
        'lpac-with-input',
      ] as const) {
        const signal = AbortSignal.timeout(25_000)
        const child =
          mode === 'ordinary'
            ? startWindowsJobSubprocess(command, signal)
            : startWindowsJobAppContainer(
                command,
                signal,
                mode === 'lpac-with-input'
                  ? { readOnlyInput: lpacReadOnlyInput }
                  : {},
              )
        const result = await child.finished
        expect(await child.started).toBeGreaterThan(0)
        expect(result).toMatchObject({
          status: 'exited',
          exit: { exitCode: 0 },
        })
        if (result.status !== 'exited')
          throw new Error('LPAC read probe did not exit')
        const evidence = JSON.parse(result.exit.stdout.text)
        expect(evidence).toEqual(
          mode === 'ordinary'
            ? files.ordinary
            : mode === 'lpac-with-input'
              ? files.lpac
              : files.paths.map(() => ({ win32Error: 5 })),
        )
        expect(files.paths.map(acl)).toEqual(baseline)
      }
    })
  },
  85_000,
)

windows(
  '固定输出可写，Windows 拒绝写入同目录及外部对照文件',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const outside = join(dirname(cwd), 'outside-write.txt')
      for (const mode of ['ordinary', 'lpac-closed', 'lpac'] as const) {
        const files = await stageWindowsLpacOutputProbe(cwd, outside)
        const original = [cwd, executable, ...files.paths]
        const baseline = original.map(acl)
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacOutputProbeArgs(files.paths),
        )
        const signal = AbortSignal.timeout(25_000)
        const child =
          mode === 'ordinary'
            ? startWindowsJobSubprocess(command, signal)
            : startWindowsJobAppContainer(
                command,
                signal,
                mode === 'lpac' ? { writableOutput: lpacWritableOutput } : {},
              )
        await expect(child.finished).resolves.toMatchObject({
          status: 'exited',
          exit: {
            exitCode: 0,
            stdout: {
              text: `${JSON.stringify(
                mode === 'ordinary'
                  ? files.ordinary
                  : mode === 'lpac'
                    ? files.lpac
                    : files.denied,
              )}\n`,
            },
          },
        })
        expect(await child.started).toBeGreaterThan(0)
        expect(
          await Promise.all(files.paths.map((path) => Bun.file(path).text())),
        ).toEqual(
          mode === 'ordinary'
            ? files.paths.map(() => files.written)
            : mode === 'lpac'
              ? [files.written, ...files.original.slice(1)]
              : files.original,
        )
        expect(original.map(acl)).toEqual(baseline)
      }
    })
  },
  90_000,
)

windows(
  '固定输出拒绝危险权限并保持低标签以外的原有访问边界',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const output = join(cwd, lpacWritableOutput)
      await writeFile(output, '')
      // 使用独立原生打开请求逐个检查读取、追加、删除、写 DACL、写 Owner。
      const masks = [1, 4, 0x10000, 0x40000, 0x80000]
      const child = startWindowsJobAppContainer(
        windowsLpacProbeCommand(cwd, executable, [
          '--no-env-file',
          '-e',
          `const probe = (${probeWindowsFileWrites.toString()});
          for (const access of ${JSON.stringify(masks)})
            console.log(JSON.stringify(await probe([process.argv[1]], access)))`,
          output,
        ]),
        AbortSignal.timeout(25_000),
        { writableOutput: lpacWritableOutput },
      )
      expect(await child.finished).toMatchObject({
        status: 'exited',
        exit: {
          exitCode: 0,
          stdout: { text: '[{"win32Error":5}]\n'.repeat(masks.length) },
        },
      })
      expect(await Bun.file(output).text()).toBe('')
    })
  },
  35_000,
)

windows(
  '拒绝固定输出的链接、非空文件、路径别名及与输入重叠的对象',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const outside = join(dirname(cwd), 'source.txt')
      const input = join(cwd, lpacReadOnlyInput)
      const nonempty = join(cwd, 'nonempty.txt')
      await writeFile(outside, '')
      await writeFile(input, '')
      await writeFile(nonempty, 'preserve')
      await link(outside, join(cwd, 'linked.txt'))
      await symlink(dirname(cwd), join(cwd, 'junction'), 'junction')
      const original = [cwd, executable, input, outside, nonempty]
      const baseline = original.map(acl)
      const command = windowsLpacProbeCommand(cwd, executable, [])
      for (const writableOutput of [
        'linked.txt',
        'junction',
        '..\\source.txt',
        'linked.txt:stream',
        'FIXED.EXE',
        'missing.txt',
        'nonempty.txt',
        lpacReadOnlyInput,
      ]) {
        const child = startWindowsJobAppContainer(
          command,
          AbortSignal.timeout(25_000),
          { readOnlyInput: lpacReadOnlyInput, writableOutput },
        )
        expect(await child.started).toBeNull()
        expect(await child.finished).toEqual({
          status: 'failed',
          reason: 'spawn',
        })
        expect(original.map(acl)).toEqual(baseline)
      }
      expect(await Bun.file(nonempty).text()).toBe('preserve')
    })
  },
  45_000,
)

windows(
  '拒绝固定输入的链接、路径别名和固定 exe 自身',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const outside = join(dirname(cwd), 'source.txt')
      await writeFile(outside, 'native file control')
      await link(outside, join(cwd, 'linked.txt'))
      await symlink(dirname(cwd), join(cwd, 'junction'), 'junction')
      const original = [cwd, executable, outside]
      const baseline = original.map(acl)
      const command = windowsLpacProbeCommand(cwd, executable, [])
      for (const readOnlyInput of [
        'linked.txt',
        'junction',
        '..\\source.txt',
        'linked.txt:stream',
        'FIXED.EXE',
        'missing.txt',
      ]) {
        const child = startWindowsJobAppContainer(
          command,
          AbortSignal.timeout(25_000),
          {
            readOnlyInput,
          },
        )
        expect(await child.started).toBeNull()
        expect(await child.finished).toEqual({
          status: 'failed',
          reason: 'spawn',
        })
        expect(original.map(acl)).toEqual(baseline)
      }
    })
  },
  45_000,
)

windows(
  '同一个可信固定命令在普通 Job 可访问回环 TCP，LPAC 中由 OS 拒绝',
  async () => {
    await withDeployment(async (cwd, executable) => {
      let accepted = 0
      using listener = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: () => {
          accepted++
          return new Response('control')
        },
      })
      const baseline = [acl(cwd), acl(executable)]
      const probe = windowsLpacProbeCommand(
        cwd,
        executable,
        windowsLpacProbeArgs(listener.url),
      )
      const ordinary = startWindowsJobSubprocess(
        probe,
        AbortSignal.timeout(25_000),
      )
      expect(await ordinary.finished).toMatchObject({
        status: 'exited',
        exit: { exitCode: 0, stdout: { text: 'connected\n' } },
      })
      expect(accepted).toBe(1)
      const restricted = startWindowsJobAppContainer(
        probe,
        AbortSignal.timeout(25_000),
      )
      expect(await restricted.started).toBeGreaterThan(0)
      expect(await restricted.finished).toMatchObject({
        status: 'exited',
        exit: {
          exitCode: 0,
          stdout: { text: expect.stringMatching(/^(EACCES|EPERM)\n$/) },
        },
      })
      expect(accepted).toBe(1)
      expect([acl(cwd), acl(executable)]).toEqual(baseline)
    })
  },
  60_000,
)

for (const [family, hostname, protocol] of [
  ['IPv4', '127.0.0.1', 'UDP'],
  ['IPv6', '::1', 'TCP'],
  ['IPv6', '::1', 'UDP'],
] as const) {
  windows(
    `Windows LPAC 固定命令访问 ${family} 回环 ${protocol} 时被系统拒绝`,
    async () => {
      await withDeployment(async (cwd, executable) => {
        const udp = protocol === 'UDP'
        using peer = udp
          ? await openWindowsLpacUdpLoopbackPeer(hostname)
          : openWindowsLpacLoopbackPeer(hostname)
        expect(peer.url.hostname).toBe(hostname === '::1' ? '[::1]' : hostname)
        const baseline = [acl(cwd), acl(executable)]
        const probeArgs = udp ? windowsLpacUdpProbeArgs : windowsLpacProbeArgs
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          probeArgs(peer.url, peer.challenge),
        )
        const denial = udp ? windowsLpacUdpDenial : /^(EACCES|EPERM)\n$/
        const success = udp ? 'echoed\n' : 'connected\n'
        // 前后对照使用相同镜像、回环地址和回执，监听器独立核对实际收包。
        for (const [restricted, hits] of [
          [false, 1],
          [true, 1],
          [false, 2],
        ] as const) {
          const launch = restricted
            ? startWindowsJobAppContainer
            : startWindowsJobSubprocess
          const child = launch(command, AbortSignal.timeout(25_000))
          expect(await child.started).toBeGreaterThan(0)
          expect(await child.finished).toMatchObject({
            status: 'exited',
            exit: {
              exitCode: 0,
              stdout: {
                text: restricted ? expect.stringMatching(denial) : success,
              },
            },
          })
          expect(peer.requests).toEqual(
            Array.from({ length: hits }, () => hostname),
          )
        }
        expect([acl(cwd), acl(executable)]).toEqual(baseline)
      })
    },
    85_000,
  )
}

for (const [label, probe] of [
  ['建立 IPv4 回环 TCP 监听', 'tcp-listen'],
  ['建立 IPv6 回环 TCP 监听', 'tcp-listen6'],
  ['尝试绑定 IPv4 回环 UDP 端点', 'udp-bind'],
  ['尝试绑定 IPv6 回环 UDP 端点', 'udp-bind6'],
] as const) {
  windows(
    `Windows LPAC 固定命令${label}时被系统拒绝`,
    async () => {
      await withDeployment(async (cwd, executable) => {
        const baseline = [acl(cwd), acl(executable)]
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacLoopbackProbeArgs(probe),
        )
        // 同一镜像前后独占绑定端点，退出后由父端用原协议复绑。
        for (const restricted of [false, true, false]) {
          const launch = restricted
            ? startWindowsJobAppContainer
            : startWindowsJobSubprocess
          const child = launch(command, AbortSignal.timeout(25_000))
          expect(await child.started).toBeGreaterThan(0)
          const result = await child.finished
          expect(result.status).toBe('exited')
          if (result.status !== 'exited')
            throw new Error(`Loopback ${probe} probe did not exit`)
          expect(result.exit.exitCode).toBe(0)
          if (restricted) {
            expect(result.exit.stdout.text).toMatch(
              windowsLpacLoopbackDenial(probe),
            )
          } else {
            await verifyWindowsLpacLoopbackEndpointReleased(
              probe,
              result.exit.stdout.text,
            )
          }
        }
        expect([acl(cwd), acl(executable)]).toEqual(baseline)
      })
    },
    85_000,
  )
}

for (const probe of windowsLpacIcmpEchoProbes) {
  const { family, address } = windowsLpacIcmpEchoTarget(probe)
  windows(
    `Windows LPAC 固定命令打开 ${family} ICMP Echo 句柄时被系统拒绝`,
    async () => {
      await withDeployment(async (cwd, executable) => {
        const baseline = [acl(cwd), acl(executable)]
        // 同一镜像前后两次普通 Job 各核对当前协议和本次随机载荷。
        for (const restricted of [false, true, false]) {
          const challenge = crypto.randomUUID()
          const command = windowsLpacProbeCommand(
            cwd,
            executable,
            windowsLpacIcmpEchoProbeArgs(probe, challenge),
          )
          const launch = restricted
            ? startWindowsJobAppContainer
            : startWindowsJobSubprocess
          const child = launch(command, AbortSignal.timeout(25_000))
          expect(await child.started).toBeGreaterThan(0)
          const result = await child.finished
          if (result.status !== 'exited')
            throw new Error(
              `${family} ICMP Echo probe did not exit normally (${result.status})`,
            )
          expect(result.exit.exitCode, result.exit.stderr.text).toBe(0)
          expect(result.exit.stderr.text).toBe('')
          const expected = restricted
            ? windowsLpacIcmpEchoDenied(probe)
            : `echo ${address} ${challenge}`
          expect(result.exit.stdout.text).toBe(`${expected}\n`)
        }
        expect([acl(cwd), acl(executable)]).toEqual(baseline)
      })
    },
    85_000,
  )
}

windows(
  'Windows LPAC 固定命令按名称打开未授权的本机命名管道时被拒绝',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const baseline = [acl(cwd), acl(executable)]
      // 固定命令只取得测试管道名，父端自行核对连接和载荷。
      await verifyWindowsLpacNamedPipe((mode, name) => {
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacFileProbeArgs([name]),
        )
        const launch =
          mode === 'lpac'
            ? startWindowsJobAppContainer
            : startWindowsJobSubprocess
        return launch(command, AbortSignal.timeout(25_000))
      })
      expect([acl(cwd), acl(executable)]).toEqual(baseline)
    })
  },
  85_000,
)

windows(
  'Windows LPAC 固定命令连接本机 AF_UNIX 流套接字时被拒绝',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const baseline = [acl(cwd), acl(executable)]
      // 父端复用同一监听路径，子进程通过路径发起原生 connect。
      await verifyWindowsLpacUnixSocket(cwd, (mode, path) => {
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacUnixSocketProbeArgs(path),
        )
        const launch =
          mode === 'lpac'
            ? startWindowsJobAppContainer
            : startWindowsJobSubprocess
        return launch(command, AbortSignal.timeout(25_000))
      })
      expect([acl(cwd), acl(executable)]).toEqual(baseline)
    })
  },
  85_000,
)

windows(
  'Windows LPAC 固定命令打开未授权的本机会话命名共享内存时被拒绝',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const baseline = [acl(cwd), acl(executable)]
      // 父端保留同一映射，固定命令通过对象名称请求只读视图。
      await verifyWindowsLpacNamedMapping((mode, name) => {
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacNamedMappingProbeArgs(name),
        )
        const launch =
          mode === 'lpac'
            ? startWindowsJobAppContainer
            : startWindowsJobSubprocess
        return launch(command, AbortSignal.timeout(25_000))
      })
      expect([acl(cwd), acl(executable)]).toEqual(baseline)
    })
  },
  85_000,
)

for (const probe of windowsLpacParentHandleProbes) {
  const { name } = windowsLpacParentHandleAccess(probe)
  windows(
    `Windows LPAC 固定命令无法取得测试父进程的 ${name} 句柄`,
    async () => {
      await withDeployment(async (cwd, executable) => {
        const baseline = [acl(cwd), acl(executable)]
        // 同一进程启动普通和 LPAC 对照，每次核对目标 PID 与实际掩码。
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacParentHandleProbeArgs(probe),
        )
        await verifyWindowsLpacParentHandle(probe, (mode) => {
          const launch =
            mode === 'lpac'
              ? startWindowsJobAppContainer
              : startWindowsJobSubprocess
          return launch(command, AbortSignal.timeout(25_000))
        })
        expect([acl(cwd), acl(executable)]).toEqual(baseline)
      })
    },
    85_000,
  )
}

windows(
  '普通 Job 可启动同一镜像，Windows 禁止 LPAC 根进程直接创建子进程',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const command = windowsLpacProbeCommand(
        cwd,
        executable,
        windowsLpacChildProbeArgs(executable),
      )
      for (const mode of ['ordinary', 'lpac'] as const) {
        const launch =
          mode === 'ordinary'
            ? startWindowsJobSubprocess
            : startWindowsJobAppContainer
        const child = launch(command, AbortSignal.timeout(30_000))
        expect(await child.finished).toMatchObject({
          status: 'exited',
          exit: {
            exitCode: 0,
            stdout: {
              text: `${JSON.stringify(
                mode === 'ordinary'
                  ? windowsOrdinaryChildResult
                  : windowsLpacChildResult,
              )}\n`,
            },
          },
        })
        expect(await child.started).toBeGreaterThan(0)
      }
    })
  },
  75_000,
)

windows(
  '同一 LPAC 根进程写入由原输入派生的内容并观察三类 OS 拒绝',
  async () => {
    await withDeployment(async (cwd, executable) => {
      let accepted = 0
      using listener = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          accepted++
          return new Response('control')
        },
      })
      for (const mode of ['ordinary', 'lpac'] as const) {
        const files = await stageWindowsLpacCombinedProbe(cwd, dirname(cwd))
        const touched = [cwd, executable, ...files.paths]
        const baseline = touched.map(acl)
        const command = windowsLpacProbeCommand(
          cwd,
          executable,
          windowsLpacCombinedProbeArgs(executable, listener.url, files.paths),
        )
        const signal = AbortSignal.timeout(35_000)
        const child =
          mode === 'ordinary'
            ? startWindowsJobSubprocess(command, signal)
            : startWindowsJobAppContainer(command, signal, {
                readOnlyInput: lpacReadOnlyInput,
                writableOutput: lpacWritableOutput,
              })
        const result = await child.finished
        const rootPid = await child.started
        expect(rootPid).toBeGreaterThan(0)
        expect(result).toMatchObject({
          status: 'exited',
          exit: { exitCode: 0 },
        })
        if (result.status !== 'exited')
          throw new Error('The combined LPAC probe did not exit')
        expect(JSON.parse(result.exit.stdout.text)).toEqual({
          pid: rootPid,
          ...files[mode].evidence,
          loopback:
            mode === 'ordinary'
              ? 'connected'
              : expect.stringMatching(/^(EACCES|EPERM)$/),
        })
        // 父端按原路径独立核对全部字节和安全描述符。
        expect(
          await Promise.all(files.paths.map((path) => readFile(path))),
        ).toEqual(files[mode].contents.map((text) => Buffer.from(text)))
        expect(accepted).toBe(1)
        expect(touched.map(acl)).toEqual(baseline)
      }
    })
  },
  85_000,
)

windows(
  '恢复前原 Job 缺少单进程上限时回收挂起进程',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const marker = join(cwd, 'unexpected.txt')
      const command = windowsLpacProbeCommand(cwd, executable, [
        '--no-env-file',
        '-e',
        'await Bun.write(process.argv[1], "entered")',
        marker,
      ])
      // 用真实挂起进程提供未设上限的反例，并沿用原 Job 收尾。
      const job = openWindowsJob(command)
      const running = resumeJobRoot({
        ...job,
        restrictChildProcessCreation: true,
      })
      const closedThread = job.api.WaitForSingleObject(job.thread, 0)
      const finished = await finishWindowsJob(
        job,
        running,
        command.maxOutputBytes,
        AbortSignal.timeout(25_000),
      )
      expect(running).toBe(false)
      expect(closedThread).toBe(0xffffffff)
      expect(finished).toEqual({ status: 'failed', reason: 'spawn' })
      expect(await Bun.file(marker).exists()).toBe(false)
    })
  },
  35_000,
)

windows(
  '恢复前令牌校验失败时关闭线程句柄并回收未运行的命令',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const marker = join(cwd, 'unexpected.txt')
      const command = windowsLpacProbeCommand(cwd, executable, [
        '--no-env-file',
        '-e',
        'await Bun.write(process.argv[1], "entered")',
        marker,
      ])
      const job = openWindowsJob(command)
      const running = resumeJobRoot(job, () => false)
      const closedThread = job.api.WaitForSingleObject(job.thread, 0)
      const finished = await finishWindowsJob(
        job,
        running,
        command.maxOutputBytes,
        AbortSignal.timeout(25_000),
      )
      expect(running).toBe(false)
      expect(closedThread).toBe(0xffffffff)
      expect(finished).toEqual({ status: 'failed', reason: 'spawn' })
      expect(await Bun.file(marker).exists()).toBe(false)
    })
  },
  35_000,
)

windows(
  '撤权等原 LPAC 进程退出再撤回文件授权',
  async () => {
    await withDeployment(async (cwd, executable) => {
      const input = join(cwd, lpacReadOnlyInput)
      const output = join(cwd, lpacWritableOutput)
      await writeFile(input, 'approved input')
      await writeFile(output, '')
      const label = Bun.spawnSync([
        'icacls.exe',
        output,
        '/setintegritylevel',
        'M',
      ])
      expect(label.exitCode).toBe(0)
      const original = [cwd, executable, input, output]
      const baseline = original.map(acl)
      const revoke = new AbortController()
      const child = startWindowsJobAppContainer(
        windowsLpacProbeCommand(cwd, executable, [
          '--no-env-file',
          '-e',
          'setInterval(() => {}, 1000)',
        ]),
        AbortSignal.any([revoke.signal, AbortSignal.timeout(25_000)]),
        {
          readOnlyInput: lpacReadOnlyInput,
          writableOutput: lpacWritableOutput,
        },
      )
      try {
        const pid = await child.started
        if (!pid) throw new Error('LPAC probe did not start')
        using observed = watchProcesses([pid])
        const sid = readPackageSid(pid)
        expect(lookupPackageSid(sid)).toBe(0)
        expect(acl(input)).not.toBe(baseline[2])
        expect(acl(output)).not.toBe(baseline[3])
        const moved = join(cwd, 'renamed-input.txt')
        const movedOutput = join(cwd, 'renamed-output.txt')
        await expect(rename(input, moved)).rejects.toMatchObject({
          code: expect.stringMatching(/^(EBUSY|EPERM|EACCES)$/),
        })
        await expect(rename(output, movedOutput)).rejects.toMatchObject({
          code: expect.stringMatching(/^(EBUSY|EPERM|EACCES)$/),
        })
        revoke.abort()
        expect((await child.finished).status).toBe('exited')
        expect(observed.exited()).toEqual([true])
        expect(lookupPackageSid(sid)).toBeLessThan(0)
        expect(original.map(acl)).toEqual(baseline)
        await rename(input, moved)
        await rename(output, movedOutput)
        expect(await Bun.file(moved).text()).toBe('approved input')
        expect(await Bun.file(movedOutput).text()).toBe('')
      } finally {
        revoke.abort()
        await child.finished
      }
    })
  },
  35_000,
)

windows(
  '拒绝多重链接的固定命令并保留原 ACL',
  async () => {
    await withDeployment(async (cwd, executable) => {
      await link(executable, join(cwd, 'alias.exe'))
      const baseline = [acl(cwd), acl(executable)]
      const child = startWindowsJobAppContainer(
        windowsLpacProbeCommand(cwd, executable, []),
        AbortSignal.timeout(25_000),
      )
      expect(await child.started).toBeNull()
      expect(await child.finished).toEqual({
        status: 'failed',
        reason: 'spawn',
      })
      expect([acl(cwd), acl(executable)]).toEqual(baseline)
    })
  },
  35_000,
)

windows(
  '原生创建失败时回滚部署和文件 ACL 及输出完整性标签',
  async () => {
    await withDeployment(async (cwd, executable) => {
      await writeFile(executable, 'invalid executable')
      const input = join(cwd, lpacReadOnlyInput)
      const output = join(cwd, lpacWritableOutput)
      await writeFile(input, 'approved input')
      await writeFile(output, '')
      const original = [cwd, executable, input, output]
      const baseline = original.map(acl)
      const child = startWindowsJobAppContainer(
        windowsLpacProbeCommand(cwd, executable, []),
        AbortSignal.timeout(25_000),
        {
          readOnlyInput: lpacReadOnlyInput,
          writableOutput: lpacWritableOutput,
        },
      )
      expect(await child.started).toBeNull()
      expect(await child.finished).toEqual({
        status: 'failed',
        reason: 'spawn',
      })
      expect(original.map(acl)).toEqual(baseline)
    })
  },
  35_000,
)
