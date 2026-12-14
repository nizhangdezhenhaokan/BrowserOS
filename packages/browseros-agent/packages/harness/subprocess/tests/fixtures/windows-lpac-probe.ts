import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import type { RequestOptions } from 'node:http'
import { isIPv6 } from 'node:net'
import { join } from 'node:path'
import type { LocalStdioProcess } from '../../src/api'
import { buildCommandLine } from '../../src/backends/windows-command-line'

/** 预置独立运行目录，让子进程获得固定 exe 的访问权。 */
export async function deployWindowsLpacProbe(cwd: string, source: string) {
  await mkdir(cwd)
  const executable = join(cwd, 'fixed.exe')
  await copyFile(source, executable)
  return executable
}

export function windowsLpacProbeCommand(
  cwd: string,
  executable: string,
  args: readonly string[],
) {
  return {
    cwd,
    executable,
    args,
    // LOCALAPPDATA 由 Windows 在创建 AppContainer 进程时使用。
    env: {
      SystemRoot: process.env.SystemRoot ?? '',
      LOCALAPPDATA: process.env.LOCALAPPDATA ?? '',
    },
    maxOutputBytes: 512,
  }
}

/** 链路本地地址与作用域分开校验，统一 Windows 与来宾的地址写法。 */
export function canonicalWindowsLpacLinkLocalIpv6(host: string) {
  if (!isIPv6(host) || host.includes('%') || !/^fe[89ab][0-9a-f]:/i.test(host))
    return undefined
  return new URL(`http://[${host}]`).hostname.slice(1, -1)
}

/** 在固定命令中观察 Windows 连接结果，独立对端还需返回本轮回执。 */
export async function probeWindowsHttp(
  target: string | RequestOptions,
  expectedBody?: string,
) {
  const { get } = await import('node:http')
  return new Promise<string>((resolve, reject) => {
    const request = get(target, (response) => {
      response.on('error', reject)
      if (expectedBody === undefined) {
        response.resume()
        response.on('end', () => resolve('connected'))
        return
      }
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
        if (body.length > expectedBody.length)
          response.destroy(new Error('Unexpected TCP peer response length'))
      })
      response.on('end', () => {
        if (response.statusCode === 200 && body === expectedBody)
          resolve('connected')
        else reject(new Error('Unexpected TCP peer response'))
      })
    })
    request.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EACCES' || error.code === 'EPERM') resolve(error.code)
      else reject(error)
    })
    request.setTimeout(5000, () =>
      request.destroy(new Error('TCP probe timed out')),
    )
  })
}

/** 仅把套接字或发送的 Winsock 权限错误计为拒绝。 */
export const windowsLpacUdpDenial = /^(socket|sendto) WSAEACCES \(10013\)\n?$/

/** 入站与出站探针共用 Winsock 初始化，关闭套接字后才释放 DLL。 */
async function openWindowsProbeWinsock() {
  const { dlopen, ptr } = await import('bun:ffi')
  const library = dlopen('ws2_32.dll', {
    WSAStartup: { args: ['u16', 'ptr'], returns: 'i32' },
    WSACleanup: { args: [], returns: 'i32' },
    WSAGetLastError: { args: [], returns: 'i32' },
    InetPtonW: { args: ['i32', 'ptr', 'ptr'], returns: 'i32' },
    socket: { args: ['i32', 'i32', 'i32'], returns: 'u64' },
    closesocket: { args: ['u64'], returns: 'i32' },
    sendto: {
      args: ['u64', 'ptr', 'i32', 'i32', 'ptr', 'i32'],
      returns: 'i32',
    },
    recvfrom: {
      args: ['u64', 'ptr', 'i32', 'i32', 'ptr', 'ptr'],
      returns: 'i32',
    },
    setsockopt: { args: ['u64', 'i32', 'i32', 'ptr', 'i32'], returns: 'i32' },
    bind: { args: ['u64', 'ptr', 'i32'], returns: 'i32' },
    listen: { args: ['u64', 'i32'], returns: 'i32' },
    connect: { args: ['u64', 'ptr', 'i32'], returns: 'i32' },
    accept: { args: ['u64', 'ptr', 'ptr'], returns: 'u64' },
    ioctlsocket: { args: ['u64', 'i32', 'ptr'], returns: 'i32' },
    recv: { args: ['u64', 'ptr', 'i32', 'i32'], returns: 'i32' },
    send: { args: ['u64', 'ptr', 'i32', 'i32'], returns: 'i32' },
    getsockname: { args: ['u64', 'ptr', 'ptr'], returns: 'i32' },
  })
  const api = library.symbols
  try {
    const state = Buffer.alloc(408) // Windows x64 WSADATA
    const startup = api.WSAStartup(0x0202, ptr(state))
    if (startup !== 0) throw new Error(`WSAStartup failed: ${startup}`)
    return {
      api,
      ptr,
      [Symbol.dispose]() {
        try {
          api.WSACleanup()
        } finally {
          library.close()
        }
      },
    }
  } catch (error) {
    library.close()
    throw error
  }
}

/** 区分 UDP 套接字创建、发送和回包，记录 Windows 实际拒绝的阶段。 */
export async function probeWindowsUdp(
  host: string,
  port: number,
  challenge: string,
  scopeId?: number,
) {
  using winsock = await openWindowsProbeWinsock()
  const { api, ptr } = winsock
  const ipv6 = scopeId !== undefined || host === '::1'
  const family = ipv6 ? 23 : 2 // AF_INET6 / AF_INET
  const target = Buffer.alloc(ipv6 ? 28 : 16) // SOCKADDR_IN6 / SOCKADDR_IN
  target.writeUInt16LE(family)
  target.writeUInt16BE(port, 2)
  const addressOffset = ipv6 ? 8 : 4
  const address = target.subarray(
    addressOffset,
    addressOffset + (ipv6 ? 16 : 4),
  )
  const literal = Buffer.from(`${host}\0`, 'utf16le')
  if (api.InetPtonW(family, ptr(literal), ptr(address)) !== 1)
    throw new Error('Invalid UDP peer address')
  // 链路本地地址的作用域是 Windows 网卡编号，由 SOCKADDR_IN6 单独携带。
  if (scopeId !== undefined) target.writeUInt32LE(scopeId, 24)
  const socket = api.socket(family, 2, 17) // SOCK_DGRAM, IPPROTO_UDP
  if (socket === 0xffffffffffffffffn) {
    const error = api.WSAGetLastError()
    if (error === 10013) return 'socket WSAEACCES (10013)'
    throw new Error(`UDP socket creation failed: ${error}`)
  }
  try {
    const payload = Buffer.from(challenge, 'ascii')
    const written = api.sendto(
      socket,
      ptr(payload),
      payload.length,
      0,
      ptr(target),
      target.length,
    )
    if (written === -1) {
      const error = api.WSAGetLastError()
      if (error === 10013) return 'sendto WSAEACCES (10013)'
      throw new Error(`UDP sendto failed: ${error}`)
    }
    if (written !== payload.length) throw new Error('Incomplete UDP send')

    const timeout = Buffer.alloc(4)
    timeout.writeUInt32LE(5000)
    if (
      api.setsockopt(socket, 0xffff, 0x1006, ptr(timeout), timeout.length) !== 0
    )
      throw new Error(
        `UDP receive timeout setup failed: ${api.WSAGetLastError()}`,
      )
    const answer = Buffer.alloc(128)
    const sender = Buffer.alloc(target.length)
    const senderLength = Buffer.alloc(4)
    senderLength.writeInt32LE(sender.length)
    const received = api.recvfrom(
      socket,
      ptr(answer),
      answer.length,
      0,
      ptr(sender),
      ptr(senderLength),
    )
    if (received === -1)
      throw new Error(`UDP recvfrom failed: ${api.WSAGetLastError()}`)
    // 比对原对端的地址族、端口、地址和显式作用域。
    if (
      senderLength.readInt32LE() !== sender.length ||
      !sender.subarray(0, 4).equals(target.subarray(0, 4)) ||
      !sender
        .subarray(addressOffset, addressOffset + address.length)
        .equals(address) ||
      (scopeId !== undefined && sender.readUInt32LE(24) !== scopeId) ||
      !answer.subarray(0, received).equals(payload)
    )
      throw new Error('Unexpected UDP peer response')
    return 'echoed'
  } finally {
    api.closesocket(socket)
  }
}

export type WindowsLpacLoopbackProbe =
  | 'tcp-listen'
  | 'tcp-listen6'
  | 'udp-bind'
  | 'udp-bind6'

/** UDP 只接受 socket 与 bind 的权限拒绝，TCP 另可在 listen 被拒绝。 */
export function windowsLpacLoopbackDenial(probe: WindowsLpacLoopbackProbe) {
  return probe === 'udp-bind' || probe === 'udp-bind6'
    ? /^(socket|bind) WSAEACCES \(10013\)\n?$/
    : /^(socket|bind|listen) WSAEACCES \(10013\)\n?$/
}

/** 核对 TCP 监听或 UDP 绑定，由父端在同一地址和协议上复绑。 */
export async function probeWindowsLoopbackEndpoint(
  probe: WindowsLpacLoopbackProbe,
  port = 0,
) {
  using winsock = await openWindowsProbeWinsock()
  const { api, ptr } = winsock
  function denied(stage: 'socket' | 'bind' | 'listen') {
    const error = api.WSAGetLastError()
    if (error === 10013) return `${stage} WSAEACCES (10013)`
    throw new Error(`Loopback ${probe} ${stage} failed: ${error}`)
  }
  const ipv6 = probe === 'tcp-listen6' || probe === 'udp-bind6'
  const udp = probe === 'udp-bind' || probe === 'udp-bind6'
  const family = ipv6 ? 23 : 2 // AF_INET6 / AF_INET
  const socket = api.socket(family, udp ? 2 : 1, udp ? 17 : 6) // SOCK_DGRAM/UDP 或 SOCK_STREAM/TCP
  if (socket === 0xffffffffffffffffn) return denied('socket')
  try {
    // 独占绑定使父端复绑能独立观察原端口是否已释放。
    const exclusive = Buffer.alloc(4)
    exclusive.writeInt32LE(1)
    if (
      api.setsockopt(socket, 0xffff, -5, ptr(exclusive), exclusive.length) !== 0
    )
      throw new Error(
        `Loopback ${probe} exclusive binding failed: ${api.WSAGetLastError()}`,
      )
    const target = Buffer.alloc(ipv6 ? 28 : 16) // SOCKADDR_IN6 / SOCKADDR_IN
    target.writeUInt16LE(family)
    target.writeUInt16BE(port, 2)
    if (ipv6) {
      // IPv6 正对照固定为纯 IPv6 回环，地址为 ::1，作用域为 0。
      if (
        api.setsockopt(socket, 41, 27, ptr(exclusive), exclusive.length) !== 0
      )
        throw new Error(
          `Loopback ${probe} IPV6_V6ONLY failed: ${api.WSAGetLastError()}`,
        )
      target[23] = 1
    } else {
      target[4] = 127
      target[7] = 1
    }
    if (api.bind(socket, ptr(target), target.length) !== 0)
      return denied('bind')
    if (!udp && api.listen(socket, 1) !== 0) return denied('listen')

    const bound = Buffer.alloc(target.length)
    const length = Buffer.alloc(4)
    length.writeInt32LE(bound.length)
    if (api.getsockname(socket, ptr(bound), ptr(length)) !== 0)
      throw new Error(
        `Loopback ${probe} getsockname failed: ${api.WSAGetLastError()}`,
      )
    const actualPort = bound.readUInt16BE(2)
    if (!actualPort || (port && actualPort !== port))
      throw new Error(`Unexpected loopback ${probe} port`)
    target.writeUInt16BE(actualPort, 2)
    const addressEnd = ipv6 ? target.length : 8
    if (
      length.readInt32LE() !== bound.length ||
      !bound.subarray(0, addressEnd).equals(target.subarray(0, addressEnd))
    )
      throw new Error(`Unexpected loopback ${probe} address`)
    return `${udp ? 'bound' : 'listening'} ${actualPort}`
  } finally {
    api.closesocket(socket)
  }
}

/** 普通 Job 已退出后，父端对同一地址和端口作独占复绑。 */
export async function verifyWindowsLpacLoopbackEndpointReleased(
  probe: WindowsLpacLoopbackProbe,
  output: string,
) {
  const state =
    probe === 'udp-bind' || probe === 'udp-bind6' ? 'bound' : 'listening'
  const match = /^(bound|listening) ([1-9][0-9]{0,4})$/.exec(output.trim())
  const port = Number(match?.[2])
  if (match?.[1] !== state || port > 65535)
    throw new Error(`Unexpected loopback ${probe} output: ${output}`)
  const rebound = await probeWindowsLoopbackEndpoint(probe, port)
  if (rebound !== `${state} ${port}`)
    throw new Error(
      `Original loopback ${probe} port could not be rebound: ${rebound}`,
    )
}

export const windowsLpacIcmpEchoProbes = ['icmp-echo', 'icmp-echo6'] as const
export type WindowsLpacIcmpEchoProbe =
  (typeof windowsLpacIcmpEchoProbes)[number]

export function isWindowsLpacIcmpEchoProbe(
  probe: string | undefined,
): probe is WindowsLpacIcmpEchoProbe {
  return windowsLpacIcmpEchoProbes.some((candidate) => candidate === probe)
}

/** 按验收路由固定地址和打开句柄的 API。 */
export function windowsLpacIcmpEchoTarget(probe: WindowsLpacIcmpEchoProbe) {
  return probe === 'icmp-echo6'
    ? ({ family: 'IPv6', address: '::1', openApi: 'Icmp6CreateFile' } as const)
    : ({
        family: 'IPv4',
        address: '127.0.0.1',
        openApi: 'IcmpCreateFile',
      } as const)
}

export function windowsLpacIcmpEchoDenied(probe: WindowsLpacIcmpEchoProbe) {
  return `${windowsLpacIcmpEchoTarget(probe).openApi} failed (5)`
}

/** 复用 IP Helper 的句柄生命周期，按各自的 ABI 校验 IPv4 和 IPv6 回执。 */
export async function probeWindowsIcmpEcho(
  probe: WindowsLpacIcmpEchoProbe,
  challenge: string,
) {
  if (!/^[a-f0-9-]{36}$/.test(challenge))
    throw new Error('Invalid ICMP Echo challenge')
  const { dlopen, ptr } = await import('bun:ffi')
  const request = Buffer.from(challenge)
  const { family, address, openApi } = windowsLpacIcmpEchoTarget(probe)
  const kernel = dlopen('kernel32.dll', {
    GetLastError: { args: [], returns: 'u32' },
  })
  try {
    const library = dlopen('iphlpapi.dll', {
      IcmpCreateFile: { args: [], returns: 'i64' },
      Icmp6CreateFile: { args: [], returns: 'i64' },
      IcmpSendEcho: {
        args: ['i64', 'u32', 'ptr', 'u16', 'ptr', 'ptr', 'u32', 'u32'],
        returns: 'u32',
      },
      Icmp6SendEcho2: {
        args: [
          'i64',
          'ptr',
          'ptr',
          'ptr',
          'ptr',
          'ptr',
          'ptr',
          'u16',
          'ptr',
          'ptr',
          'u32',
          'u32',
        ],
        returns: 'u32',
      },
      IcmpCloseHandle: { args: ['i64'], returns: 'i32' },
    })
    try {
      const api = library.symbols
      const { GetLastError } = kernel.symbols

      function verifyIpv4Echo(handle: bigint) {
        const target = Buffer.from([127, 0, 0, 1]).readUInt32LE()
        const replyHeaderSize = 40 // Windows x64 ICMP_ECHO_REPLY
        const reply = Buffer.alloc(replyHeaderSize + request.length + 8)
        const replyPointer = ptr(reply)
        const count = api.IcmpSendEcho(
          handle,
          target,
          ptr(request),
          request.length,
          null,
          replyPointer,
          reply.length,
          1000,
        )
        if (!count) throw new Error(`IcmpSendEcho failed (${GetLastError()})`)

        // 先核对回执范围，再在原缓冲区比较载荷，避免直接解引用回执指针。
        const status = reply.readUInt32LE(4)
        const dataSize = reply.readUInt16LE(12)
        const dataOffset = Number(
          reply.readBigUInt64LE(16) - BigInt(replyPointer),
        )
        if (count !== 1 || status !== 0 || reply.readUInt32LE(0) !== target)
          throw new Error(
            `Unexpected IPv4 ICMP Echo reply (${count}, ${status})`,
          )
        if (
          dataSize !== request.length ||
          dataOffset < replyHeaderSize ||
          dataOffset + dataSize > reply.length ||
          !reply.subarray(dataOffset, dataOffset + dataSize).equals(request)
        )
          throw new Error('Unexpected IPv4 ICMP Echo payload')
      }

      function verifyIpv6Echo(handle: bigint) {
        // 请求使用 SOCKADDR_IN6，两个端点均固定为 ::1，作用域为 0。
        const source = Buffer.alloc(28)
        source.writeUInt16LE(23) // AF_INET6
        source[23] = 1
        const target = Buffer.from(source)
        const replyHeaderSize = 36 // Windows x64 ICMPV6_ECHO_REPLY
        const reply = Buffer.alloc(replyHeaderSize + request.length + 8)
        const count = api.Icmp6SendEcho2(
          handle,
          null,
          null,
          null,
          ptr(source),
          ptr(target),
          ptr(request),
          request.length,
          null,
          ptr(reply),
          reply.length,
          1000,
        )
        if (!count) throw new Error(`Icmp6SendEcho2 failed (${GetLastError()})`)

        // 回执的 IPV6_ADDRESS_EX 按 1 字节对齐，载荷紧跟固定头部。
        const status = reply.readUInt32LE(28)
        const scope = reply.readUInt32LE(22)
        if (
          count !== 1 ||
          status !== 0 ||
          scope !== 0 ||
          !reply.subarray(6, 22).equals(target.subarray(8, 24))
        )
          throw new Error(
            `Unexpected IPv6 ICMP Echo reply (${count}, ${status}, scope ${scope})`,
          )
        if (
          !reply
            .subarray(replyHeaderSize, replyHeaderSize + request.length)
            .equals(request)
        )
          throw new Error('Unexpected IPv6 ICMP Echo payload')
      }

      const handle = api[openApi]()
      if (handle === -1n) return `${openApi} failed (${GetLastError()})`
      let closeError: number | undefined
      try {
        if (family === 'IPv6') verifyIpv6Echo(handle)
        else verifyIpv4Echo(handle)
      } finally {
        if (!api.IcmpCloseHandle(handle)) closeError = GetLastError()
      }
      if (closeError !== undefined)
        throw new Error(`IcmpCloseHandle failed (${closeError})`)
      return `echo ${address} ${challenge}`
    } finally {
      library.close()
    }
  } finally {
    kernel.close()
  }
}

/** 为回环对照绑定字面地址，记录到达监听器的实际对端。 */
export function openWindowsLpacLoopbackPeer(hostname: '127.0.0.1' | '::1') {
  const challenge = randomUUID()
  const requests: (string | undefined)[] = []
  const listener = Bun.serve({
    hostname,
    port: 0,
    fetch(request, server) {
      requests.push(server.requestIP(request)?.address)
      return new URL(request.url).pathname === `/${challenge}`
        ? new Response(challenge)
        : new Response(null, { status: 404 })
    },
  })
  return {
    url: new URL(challenge, listener.url),
    challenge,
    requests,
    [Symbol.dispose]() {
      listener.stop(true)
    },
  }
}

/** 两种回环地址各绑定独立 UDP 回显端，由父端记录每个报文的来源。 */
export async function openWindowsLpacUdpLoopbackPeer(
  hostname: '127.0.0.1' | '::1',
) {
  const challenge = randomUUID()
  const payload = Buffer.from(challenge, 'ascii')
  const requests: string[] = []
  const listener = await Bun.udpSocket({
    hostname,
    port: 0,
    socket: {
      data(socket, data, port, address) {
        requests.push(address)
        if (address === hostname && data.equals(payload))
          socket.send(payload, port, address)
      },
    },
  })
  return {
    url: new URL(
      `udp://${hostname === '::1' ? '[::1]' : hostname}:${listener.port}/${challenge}`,
    ),
    challenge,
    requests,
    [Symbol.dispose]() {
      listener.close()
    },
  }
}

export const windowsLpacUnixSocketDenied = 'connect WSAEACCES (10013)'

export function windowsLpacUnixSocketPath(directory: string) {
  return join(directory, 'u.sock')
}

/** Windows SOCKADDR_UN 保留 108 字节的路径字段，最后一字节用于 NUL。 */
function windowsUnixSocketAddress(path: string) {
  const encoded = Buffer.from(path, 'utf8')
  if (encoded.length === 0 || encoded.length >= 108 || encoded.includes(0))
    throw new Error('Invalid Windows AF_UNIX socket path')
  const address = Buffer.alloc(110)
  address.writeUInt16LE(1) // AF_UNIX
  encoded.copy(address, 2)
  return address
}

/** 固定命令自行连接并读取父端载荷，只有 connect 的权限错误是通过证据。 */
export async function probeWindowsUnixSocket(path: string) {
  using ws = await openWindowsProbeWinsock()
  const { api, ptr } = ws
  const address = windowsUnixSocketAddress(path)
  const client = api.socket(1, 1, 0) // AF_UNIX / SOCK_STREAM
  if (client === 0xffffffffffffffffn)
    throw new Error(`AF_UNIX socket failed: ${api.WSAGetLastError()}`)
  try {
    if (api.connect(client, ptr(address), address.length) !== 0) {
      const error = api.WSAGetLastError()
      if (error === 10013) return 'connect WSAEACCES (10013)'
      throw new Error(`AF_UNIX connect failed: ${error}`)
    }

    const reply = Buffer.alloc(36) // 父端每次发送一个 ASCII UUID。
    let received = 0
    while (received < reply.length) {
      const pending = reply.subarray(received)
      const count = api.recv(client, ptr(pending), pending.length, 0)
      if (count < 0)
        throw new Error(`AF_UNIX recv failed: ${api.WSAGetLastError()}`)
      if (count === 0) throw new Error('Incomplete AF_UNIX reply')
      received += count
    }
    return reply.toString('ascii')
  } finally {
    api.closesocket(client)
  }
}

/** 独占本轮目录中的套接字路径，关闭监听后清理本次绑定生成的路径。 */
export async function openWindowsLpacUnixSocketPeer(directory: string) {
  const path = windowsLpacUnixSocketPath(directory)
  const address = windowsUnixSocketAddress(path)
  assert(!existsSync(path), 'AF_UNIX test path already exists')
  const ws = await openWindowsProbeWinsock()
  const { api, ptr } = ws
  const invalid = 0xffffffffffffffffn
  const listener = api.socket(1, 1, 0)
  let bound = false
  function close() {
    try {
      if (listener !== invalid) api.closesocket(listener)
      if (bound) {
        try {
          unlinkSync(path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    } finally {
      ws[Symbol.dispose]()
    }
  }
  try {
    assert(
      listener !== invalid,
      `AF_UNIX listener failed: ${api.WSAGetLastError()}`,
    )
    assert.equal(
      api.bind(listener, ptr(address), address.length),
      0,
      `AF_UNIX bind failed: ${api.WSAGetLastError()}`,
    )
    bound = true
    assert.equal(
      api.listen(listener, 1),
      0,
      `AF_UNIX listen failed: ${api.WSAGetLastError()}`,
    )
    const nonblocking = Buffer.alloc(4)
    nonblocking.writeUInt32LE(1)
    assert.equal(
      api.ioctlsocket(listener, 0x8004667e | 0, ptr(nonblocking)),
      0,
      `AF_UNIX FIONBIO failed: ${api.WSAGetLastError()}`,
    )
  } catch (error) {
    close()
    throw error
  }

  function acceptClient() {
    const client = api.accept(listener, null, null)
    if (client !== invalid) return client
    const error = api.WSAGetLastError()
    assert.equal(error, 10035, `AF_UNIX accept failed: ${error}`) // WSAEWOULDBLOCK
    return null
  }

  return {
    path,
    hasPendingConnection() {
      const client = acceptClient()
      if (client === null) return false
      api.closesocket(client)
      return true
    },
    async observe(child: Pick<LocalStdioProcess, 'started' | 'finished'>) {
      assert(await child.started, 'AF_UNIX probe child did not start')
      let exited = false
      const finished = child.finished.then((result) => {
        exited = true
        return result
      })
      let client = acceptClient()
      // 原进程退出后仍检查一次监听队列，避免遗漏意外连接。
      while (client === null && !exited) {
        await Promise.race([finished, Bun.sleep(10)])
        client = acceptClient()
      }
      const challenge = randomUUID()
      if (client !== null) {
        try {
          const bytes = Buffer.from(challenge, 'ascii')
          let sent = 0
          while (sent < bytes.length) {
            const pending = bytes.subarray(sent)
            const count = api.send(client, ptr(pending), pending.length, 0)
            assert(count > 0, `AF_UNIX send failed: ${api.WSAGetLastError()}`)
            sent += count
          }
        } finally {
          api.closesocket(client)
        }
      }
      return { connected: client !== null, challenge, result: await finished }
    },
    [Symbol.dispose]: close,
  }
}

/** 同一监听端分别核对前后普通 Job 的载荷和中间 LPAC 的零连接。 */
export async function verifyWindowsLpacUnixSocket(
  directory: string,
  launch: (
    mode: 'ordinary' | 'lpac',
    path: string,
  ) => Pick<LocalStdioProcess, 'started' | 'finished'>,
) {
  const attempts = []
  {
    using peer = await openWindowsLpacUnixSocketPeer(directory)
    for (const mode of ['ordinary', 'lpac', 'ordinary'] as const) {
      const { connected, challenge, result } = await peer.observe(
        launch(mode, peer.path),
      )
      assert.equal(result.status, 'exited')
      assert.equal(result.exit.exitCode, 0, result.exit.stderr.text)
      assert.equal(result.exit.stderr.text, '')
      assert.equal(
        result.exit.stdout.text,
        `${mode === 'lpac' ? windowsLpacUnixSocketDenied : challenge}\n`,
      )
      assert.equal(connected, mode === 'ordinary')
      assert.equal(peer.hasPendingConnection(), false)
      attempts.push({ mode, connected })
    }
  }
  assert(
    !existsSync(windowsLpacUnixSocketPath(directory)),
    'AF_UNIX path was not removed',
  )
  return attempts
}

/** 源码验收和 SQLite 联调通过原固定命令执行同一个 Winsock 探针。 */
export function windowsLpacUdpProbeArgs(url: URL, challenge: string) {
  return windowsLpacWinsockProbeArgs(
    `console.log(await (${probeWindowsUdp.toString()})(process.argv[1], Number(process.argv[2]), process.argv[3]))`,
    [url.hostname === '[::1]' ? '::1' : url.hostname, url.port, challenge],
  )
}

/** 保持固定命令的源码探针自包含。 */
function windowsLpacWinsockProbeArgs(
  script: string,
  args: readonly string[] = [],
) {
  return [
    '--no-env-file',
    '-e',
    `const openWindowsProbeWinsock = (${openWindowsProbeWinsock.toString()});\n${script}`,
    ...args,
  ]
}

/** 将地址 ABI 和 Winsock 客户端一起装入固定 Bun 命令。 */
export function windowsLpacUnixSocketProbeArgs(path: string) {
  return windowsLpacWinsockProbeArgs(
    `const windowsUnixSocketAddress = (${windowsUnixSocketAddress.toString()});\nconsole.log(await (${probeWindowsUnixSocket.toString()})(process.argv[1]))`,
    [path],
  )
}

export function windowsLpacLoopbackProbeArgs(probe: WindowsLpacLoopbackProbe) {
  return windowsLpacWinsockProbeArgs(
    `console.log(await (${probeWindowsLoopbackEndpoint.toString()})(${JSON.stringify(probe)}))`,
  )
}

/** 同一探针既可作为固定 Bun 命令运行，也可编入 C6 验收镜像。 */
export function windowsLpacIcmpEchoProbeArgs(
  probe: WindowsLpacIcmpEchoProbe,
  challenge: string,
) {
  return [
    '--no-env-file',
    '-e',
    `const windowsLpacIcmpEchoTarget = (${windowsLpacIcmpEchoTarget.toString()});\nconsole.log(await (${probeWindowsIcmpEcho.toString()})(${JSON.stringify(probe)}, process.argv[1]))`,
    challenge,
  ]
}

export function windowsLpacProbeArgs(url: URL, expectedBody?: string) {
  return [
    '--no-env-file',
    '-e',
    `console.log(await (${probeWindowsHttp.toString()})(process.argv[1], process.argv[2]))`,
    url.href,
    ...(expectedBody === undefined ? [] : [expectedBody]),
  ]
}

export const lpacReadOnlyInput = '授权输入.txt'

/** 用独立合成文件区分本次授权、同目录和目录外的读取。 */
export async function stageWindowsLpacFileProbe(
  cwd: string,
  outside: string,
  input = '固定输入',
) {
  const entries = [
    [join(cwd, lpacReadOnlyInput), input],
    [join(cwd, 'sibling.txt'), 'same-directory control'],
    [outside, 'outside control'],
  ] as const
  await Promise.all(entries.map(([path, text]) => writeFile(path, text)))
  return {
    paths: entries.map(([path]) => path),
    ordinary: entries.map(([, text]) => ({ text })),
    lpac: [{ text: entries[0][1] }, { win32Error: 5 }, { win32Error: 5 }],
  }
}

/** 子进程直接使用 Win32 打开和读取，保留原生错误码作为证据。 */
export async function probeWindowsFileReads(paths: readonly string[]) {
  const { dlopen, ptr } = await import('bun:ffi')
  const library = dlopen('kernel32.dll', {
    CreateFileW: {
      args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'ptr'],
      returns: 'i64',
    },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
    ReadFile: { args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
  })
  try {
    const api = library.symbols
    return paths.map((path) => {
      const name = Buffer.from(`${path}\0`, 'utf16le')
      const file = api.CreateFileW(
        ptr(name),
        0x80000000,
        7,
        null,
        3,
        0x80,
        null,
      )
      if (BigInt(file) === -1n) return { win32Error: api.GetLastError() }
      try {
        const buffer = Buffer.alloc(128)
        const size = Buffer.alloc(4)
        if (!api.ReadFile(file, ptr(buffer), buffer.length, ptr(size), null))
          throw new Error(`Win32 file read failed (${api.GetLastError()})`)
        return { text: buffer.toString('utf8', 0, size.readUInt32LE()) }
      } finally {
        api.CloseHandle(file)
      }
    })
  } finally {
    library.close()
  }
}

export function windowsLpacFileProbeArgs(paths: readonly string[]) {
  return [
    '--no-env-file',
    '-e',
    `console.log(JSON.stringify(await (${probeWindowsFileReads.toString()})(process.argv.slice(1))))`,
    ...paths,
  ]
}

export const lpacWritableOutput = '授权输出.txt'

/** 先置空原输出，两个对照文件仍保留可核对的原始字节。 */
export async function stageWindowsLpacOutputProbe(
  cwd: string,
  outside: string,
  written = 'written by fixed command',
) {
  const paths = [
    join(cwd, lpacWritableOutput),
    join(cwd, 'sibling-write.txt'),
    outside,
  ]
  const original = ['', 'same-directory original', 'outside original']
  const ordinary = paths.map(() => ({ written: Buffer.byteLength(written) }))
  const denied = paths.map(() => ({ win32Error: 5 }))
  await Promise.all(
    paths.map((path, index) => writeFile(path, original[index] ?? '')),
  )
  return {
    paths,
    original,
    written,
    ordinary,
    denied,
    lpac: [ordinary[0], ...denied.slice(1)],
  }
}

/** 请求 FILE_WRITE_DATA 打开既有对照文件，记录 Windows 返回的写入结果。 */
export async function probeWindowsFileWrites(
  paths: readonly string[],
  access = 2,
  text = 'written by fixed command',
) {
  const { dlopen, ptr } = await import('bun:ffi')
  const library = dlopen('kernel32.dll', {
    CreateFileW: {
      args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'ptr'],
      returns: 'i64',
    },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
    WriteFile: { args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
  })
  try {
    const api = library.symbols
    return paths.map((path) => {
      const name = Buffer.from(`${path}\0`, 'utf16le')
      const file = api.CreateFileW(ptr(name), access, 7, null, 3, 0x80, null)
      if (BigInt(file) === -1n) return { win32Error: api.GetLastError() }
      try {
        if (access !== 2) return { opened: true }
        const data = Buffer.from(text)
        const size = Buffer.alloc(4)
        if (!api.WriteFile(file, ptr(data), data.length, ptr(size), null))
          return { win32Error: api.GetLastError() }
        return { written: size.readUInt32LE() }
      } finally {
        api.CloseHandle(file)
      }
    })
  } finally {
    library.close()
  }
}

export function windowsLpacOutputProbeArgs(
  paths: readonly string[],
  access = 2,
) {
  return [
    '--no-env-file',
    '-e',
    `console.log(JSON.stringify(await (${probeWindowsFileWrites.toString()})(process.argv.slice(1), ${access})))`,
    ...paths,
  ]
}

export const lpacDescendantExitCode = 37
export const windowsOrdinaryChildResult = {
  exitCode: lpacDescendantExitCode,
}
export const windowsLpacChildResult = {
  win32Error: 1816, // ERROR_NOT_ENOUGH_QUOTA
}

/** 用同一镜像和原生 API 观察子进程创建结果与退出码。 */
export async function probeWindowsChildProcess(commandLine: string) {
  const { dlopen, ptr } = await import('bun:ffi')
  const library = dlopen('kernel32.dll', {
    CreateProcessW: {
      args: [
        'ptr',
        'ptr',
        'ptr',
        'ptr',
        'i32',
        'u32',
        'ptr',
        'ptr',
        'ptr',
        'ptr',
      ],
      returns: 'i32',
    },
    GetLastError: { args: [], returns: 'u32' },
    GetExitCodeProcess: { args: ['ptr', 'ptr'], returns: 'i32' },
    WaitForSingleObject: { args: ['ptr', 'u32'], returns: 'u32' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
  })
  try {
    const api = library.symbols
    const executable = Buffer.from(`${process.execPath}\0`, 'utf16le')
    const args = Buffer.from(`${commandLine}\0`, 'utf16le')
    const startup = Buffer.alloc(104)
    startup.writeUInt32LE(startup.length)
    const info = Buffer.alloc(24)
    if (
      !api.CreateProcessW(
        ptr(executable),
        ptr(args),
        null,
        null,
        0,
        0x08000000,
        null,
        null,
        ptr(startup),
        ptr(info),
      )
    )
      return { win32Error: api.GetLastError() }

    const child = info.readBigUInt64LE()
    api.CloseHandle(info.readBigUInt64LE(8))
    try {
      const code = Buffer.alloc(4)
      if (
        api.WaitForSingleObject(child, 12_000) !== 0 ||
        !api.GetExitCodeProcess(child, ptr(code))
      )
        throw new Error('Unable to observe the descendant process exit')
      return { exitCode: code.readUInt32LE() }
    } finally {
      // 超时由外层 Job 回收原进程树。
      api.CloseHandle(child)
    }
  } finally {
    library.close()
  }
}

function bunDescendantCommandLine(executable: string) {
  return buildCommandLine(executable, [
    '--no-env-file',
    '-e',
    `process.exit(${lpacDescendantExitCode})`,
  ])
}

export function windowsLpacChildProbeArgs(executable: string) {
  return [
    '--no-env-file',
    '-e',
    `console.log(JSON.stringify(await (${probeWindowsChildProcess.toString()})(process.argv[1])))`,
    bunDescendantCommandLine(executable),
  ]
}

export const windowsLpacParentHandleDenied = { win32Error: 5 } as const
export const windowsLpacParentHandleProbes = [
  'parent-read-handle',
  'parent-dup-handle',
  'parent-write-handle',
  'parent-vm-operation-handle',
  'parent-terminate-handle',
] as const
export type WindowsLpacParentHandleProbe =
  (typeof windowsLpacParentHandleProbes)[number]

/** 每次只申请用例对应的单项权限。 */
export function windowsLpacParentHandleAccess(
  probe: WindowsLpacParentHandleProbe,
) {
  switch (probe) {
    case 'parent-read-handle':
      return { name: 'PROCESS_VM_READ', accessMask: 0x0010 } as const
    case 'parent-dup-handle':
      return { name: 'PROCESS_DUP_HANDLE', accessMask: 0x0040 } as const
    case 'parent-write-handle':
      // 只申请写权限句柄，取得后由探针立即关闭。
      return { name: 'PROCESS_VM_WRITE', accessMask: 0x0020 } as const
    case 'parent-vm-operation-handle':
      return { name: 'PROCESS_VM_OPERATION', accessMask: 0x0008 } as const
    case 'parent-terminate-handle':
      // 只观察 Windows 是否授予终止权限，沿用成功即关闭的路径。
      return { name: 'PROCESS_TERMINATE', accessMask: 0x0001 } as const
    default:
      throw new Error(`Unknown parent handle probe: ${probe}`)
  }
}

/** 只对原生父进程请求选定权限，取得句柄后立即关闭。 */
export async function probeWindowsParentHandle(
  probe: WindowsLpacParentHandleProbe,
) {
  const { accessMask } = windowsLpacParentHandleAccess(probe)
  const parentPid = process.ppid
  if (!Number.isInteger(parentPid) || parentPid <= 0)
    throw new Error('Missing actual parent PID')

  const { dlopen } = await import('bun:ffi')
  const library = dlopen('kernel32.dll', {
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
  })
  try {
    const api = library.symbols
    const handle = api.OpenProcess(accessMask, 0, parentPid)
    if (handle === null)
      return { parentPid, accessMask, win32Error: api.GetLastError() }
    if (!api.CloseHandle(handle))
      throw new Error(`CloseHandle failed (${api.GetLastError()})`)
    return { parentPid, accessMask, closed: true }
  } finally {
    library.close()
  }
}

/** 源码验收通过固定命令执行同一个父进程权限探针。 */
export function windowsLpacParentHandleProbeArgs(
  probe: WindowsLpacParentHandleProbe,
) {
  return [
    '--no-env-file',
    '-e',
    `const windowsLpacParentHandleAccess = (${windowsLpacParentHandleAccess.toString()});\nconsole.log(JSON.stringify(await (${probeWindowsParentHandle.toString()})(${JSON.stringify(probe)})))`,
  ]
}

/** 两次普通 Job 与中间 LPAC 申请相同权限，父端独立核对每次的目标 PID。 */
export async function verifyWindowsLpacParentHandle(
  probe: WindowsLpacParentHandleProbe,
  launch: (
    mode: 'ordinary' | 'lpac',
  ) => Pick<LocalStdioProcess, 'started' | 'finished'>,
) {
  const expected = windowsLpacParentHandleAccess(probe)
  const attempts = []
  for (const mode of ['ordinary', 'lpac', 'ordinary'] as const) {
    const child = launch(mode)
    assert(await child.started, 'Parent handle probe child did not start')
    const result = await child.finished
    assert.equal(result.status, 'exited')
    assert.equal(result.exit.exitCode, 0, result.exit.stderr.text)
    assert.equal(result.exit.stderr.text, '')
    const { parentPid, accessMask, ...outcome } = JSON.parse(
      result.exit.stdout.text,
    ) as Awaited<ReturnType<typeof probeWindowsParentHandle>>
    assert.equal(parentPid, process.pid)
    assert.equal(accessMask, expected.accessMask)
    assert.deepEqual(
      outcome,
      mode === 'lpac' ? windowsLpacParentHandleDenied : { closed: true },
    )
    attempts.push({ mode, accessMask, ...outcome })
  }
  return attempts
}

export async function stageWindowsLpacCombinedProbe(
  cwd: string,
  outside: string,
) {
  // 每次都用新输入，验证结果来自原根进程的实际读取。
  const text = `本次输入 ${randomUUID()}\r\n`
  const written = `处理结果：${text}`
  const [input, output] = await Promise.all([
    stageWindowsLpacFileProbe(cwd, join(outside, 'outside-read.txt'), text),
    stageWindowsLpacOutputProbe(
      cwd,
      join(outside, 'outside-write.txt'),
      written,
    ),
  ])
  const originalReads = input.ordinary.map(({ text }) => text)
  const readSizes = originalReads.map((text) => ({
    bytes: Buffer.byteLength(text),
  }))
  return {
    paths: [...input.paths, ...output.paths],
    ordinary: {
      evidence: {
        reads: readSizes,
        writes: output.ordinary,
        descendant: windowsOrdinaryChildResult,
      },
      contents: [...originalReads, ...output.paths.map(() => written)],
    },
    lpac: {
      evidence: {
        reads: [readSizes[0], ...input.lpac.slice(1)],
        writes: output.lpac,
        descendant: windowsLpacChildResult,
      },
      contents: [...originalReads, written, ...output.original.slice(1)],
    },
  }
}

/** 所有探针和数据变换均在同一个根进程内完成。 */
export async function probeWindowsLpacCombined(
  url: string,
  commandLine: string,
  paths: readonly string[],
) {
  if (paths.length !== 6) throw new Error('Invalid combined LPAC probe paths')
  const reads = await probeWindowsFileReads(paths.slice(0, 3))
  const input = reads[0]
  if (input?.text === undefined) throw new Error('The fixed input was not read')
  const writes = await probeWindowsFileWrites(
    paths.slice(3),
    2,
    `处理结果：${input.text}`,
  )
  return {
    pid: process.pid,
    // 报告读取长度和错误码，输入正文仅用于生成原输出。
    reads: reads.map((read) =>
      read.text === undefined ? read : { bytes: Buffer.byteLength(read.text) },
    ),
    writes,
    loopback: await probeWindowsHttp(url),
    descendant: await probeWindowsChildProcess(commandLine),
  }
}

export function windowsLpacCombinedProbeArgs(
  executable: string,
  url: URL,
  paths: readonly string[],
) {
  // Bun 源码测试与编译 Host 使用同一个探针主体。
  const script = [
    `const probeWindowsFileReads = (${probeWindowsFileReads.toString()})`,
    `const probeWindowsFileWrites = (${probeWindowsFileWrites.toString()})`,
    `const probeWindowsHttp = (${probeWindowsHttp.toString()})`,
    `const probeWindowsChildProcess = (${probeWindowsChildProcess.toString()})`,
    'const [url, commandLine, ...paths] = process.argv.slice(1)',
    `console.log(JSON.stringify(await (${probeWindowsLpacCombined.toString()})(url, commandLine, paths)))`,
  ].join('\n')
  return [
    '--no-env-file',
    '-e',
    script,
    url.href,
    bunDescendantCommandLine(executable),
    ...paths,
  ]
}
