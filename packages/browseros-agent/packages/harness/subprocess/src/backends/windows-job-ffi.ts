import { dlopen, type Pointer, ptr } from 'bun:ffi'
import { randomUUID } from 'node:crypto'
import type { LocalCommand } from '../api'
import { buildCommandLine } from './windows-command-line'

const HANDLE_FLAG_INHERIT = 1
const JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x8
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
const JOB_OBJECT_BASIC_PROCESS_ID_LIST = 3
const ERROR_MORE_DATA = 234
const PIPE_CLOSED_ERRORS = new Set([109, 232, 233])
const STARTF_USESTDHANDLES = 0x100
const CREATE_NO_WINDOW = 0x08000000
const EXTENDED_STARTUPINFO_PRESENT = 0x80000
const CREATE_UNICODE_ENVIRONMENT = 0x400
const CREATE_SUSPENDED = 0x4
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x20002
const PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x20009
const PROC_THREAD_ATTRIBUTE_JOB_LIST = 0x2000d
const PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY = 0x2000f
const PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT = 1
const PROCESS_STOP_ACCESS = 0x100000 | 0x1000 | 0x1
const WAIT_TIMEOUT = 258
const INVALID_DWORD = 0xffffffff
const FILE_FLAG_OVERLAPPED = 0x40000000
const FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000
const PIPE_ACCESS_OUTBOUND = 2
const PIPE_REJECT_REMOTE_CLIENTS = 8
const GENERIC_READ = 0x80000000
const OPEN_EXISTING = 3
const pipeBufferBytes = 4096

// Windows x64 SDK 布局。尺寸与偏移在上游 ABI 探针基础上核对。
const startupInfoEx = {
  size: 112,
  flags: 60,
  stdin: 80,
  stdout: 88,
  stderr: 96,
  attributes: 104,
}
const processInfo = { size: 24, process: 0, thread: 8, pid: 16 }
const jobLimit = { size: 144, flags: 16, activeProcessLimit: 40 }
const pointerSize = 8
const pidListHeader = 8
export type WindowsHandle = Pointer | bigint

/** 按需载入 Windows API，普通本地后端无需开启此装配。 */
function loadWindowsApi() {
  return dlopen('kernel32.dll', {
    GetLastError: { args: [], returns: 'u32' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    CreateJobObjectW: { args: ['ptr', 'ptr'], returns: 'ptr' },
    SetInformationJobObject: {
      args: ['ptr', 'i32', 'ptr', 'u32'],
      returns: 'i32',
    },
    QueryInformationJobObject: {
      args: ['ptr', 'i32', 'ptr', 'u32', 'ptr'],
      returns: 'i32',
    },
    CreatePipe: { args: ['ptr', 'ptr', 'ptr', 'u32'], returns: 'i32' },
    CreateNamedPipeW: {
      args: ['ptr', 'u32', 'u32', 'u32', 'u32', 'u32', 'u32', 'ptr'],
      returns: 'i64',
    },
    CreateFileW: {
      args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'ptr'],
      returns: 'i64',
    },
    GetNamedPipeClientProcessId: { args: ['ptr', 'ptr'], returns: 'i32' },
    SetHandleInformation: { args: ['ptr', 'u32', 'u32'], returns: 'i32' },
    InitializeProcThreadAttributeList: {
      args: ['ptr', 'u32', 'u32', 'ptr'],
      returns: 'i32',
    },
    UpdateProcThreadAttribute: {
      args: ['ptr', 'u32', 'u64', 'ptr', 'u64', 'ptr', 'ptr'],
      returns: 'i32',
    },
    DeleteProcThreadAttributeList: { args: ['ptr'], returns: 'void' },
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
    ResumeThread: { args: ['ptr'], returns: 'u32' },
    PeekNamedPipe: {
      args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr', 'ptr'],
      returns: 'i32',
    },
    ReadFile: { args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    WriteFile: { args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    GetOverlappedResult: { args: ['ptr', 'ptr', 'ptr', 'i32'], returns: 'i32' },
    CancelIoEx: { args: ['ptr', 'ptr'], returns: 'i32' },
    WaitForSingleObject: { args: ['ptr', 'u32'], returns: 'u32' },
    GetExitCodeProcess: { args: ['ptr', 'ptr'], returns: 'i32' },
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
    IsProcessInJob: { args: ['ptr', 'ptr', 'ptr'], returns: 'i32' },
    TerminateProcess: { args: ['ptr', 'u32'], returns: 'i32' },
  })
}

type WindowsApi = ReturnType<typeof loadWindowsApi>['symbols']
let library: ReturnType<typeof loadWindowsApi> | undefined

export type WindowsJobLaunch = (
  ...args: Parameters<WindowsApi['CreateProcessW']>
) => number

export interface WindowsJobAppContainer {
  readonly securityCapabilities: Buffer
  /** 在恢复挂起的根进程前核对实际令牌。 */
  verifyRoot(root: WindowsHandle): boolean
}

function handleAt(buffer: Buffer, offset = 0): WindowsHandle {
  const handle = buffer.readBigUInt64LE(offset)
  if (handle === 0n) throw new Error('Windows process handle is missing')
  return handle
}

function createPipe(api: WindowsApi, inheritRead: boolean) {
  const readSlot = Buffer.alloc(pointerSize)
  const writeSlot = Buffer.alloc(pointerSize)
  if (!api.CreatePipe(ptr(readSlot), ptr(writeSlot), null, 0))
    throw new Error('Windows CreatePipe failed')
  const read = handleAt(readSlot)
  const write = handleAt(writeSlot)
  const child = inheritRead ? read : write
  if (
    !api.SetHandleInformation(child, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)
  ) {
    api.CloseHandle(read)
    api.CloseHandle(write)
    throw new Error('Windows pipe inheritance setup failed')
  }
  return { read, write }
}

function isFileHandle(handle: WindowsHandle | null): handle is WindowsHandle {
  // INVALID_HANDLE_VALUE can be returned as -1 or an unsigned pointer.
  if (handle === null) return false
  const value = BigInt.asIntN(64, BigInt(handle))
  return value !== 0n && value !== -1n
}

/** 只让本进程配对的同步读端继承给子进程，父写端使用异步 I/O。 */
function createLiveInput(api: WindowsApi) {
  const name = Buffer.from(
    `\\\\.\\pipe\\harness-job-stdin-${randomUUID()}\0`,
    'utf16le',
  )
  const write = api.CreateNamedPipeW(
    ptr(name),
    PIPE_ACCESS_OUTBOUND | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
    PIPE_REJECT_REMOTE_CLIENTS,
    1,
    pipeBufferBytes,
    0,
    0,
    null,
  )
  if (!isFileHandle(write))
    throw new Error('Windows stdin pipe creation failed')
  let read: WindowsHandle | null = null
  let transferred = false
  try {
    const client = api.CreateFileW(
      ptr(name),
      GENERIC_READ,
      0,
      null,
      OPEN_EXISTING,
      0,
      null,
    )
    if (!isFileHandle(client)) throw new Error('Windows stdin pipe open failed')
    read = client
    const peer = Buffer.alloc(4)
    if (
      !api.GetNamedPipeClientProcessId(write, ptr(peer)) ||
      peer.readUInt32LE() !== process.pid
    )
      throw new Error('Windows stdin pipe peer mismatch')
    // CreateFileW 已连接本端，后续仅移交已配对的读句柄。
    if (
      !api.SetHandleInformation(read, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)
    )
      throw new Error('Windows stdin inheritance setup failed')
    transferred = true
    return { read, write }
  } finally {
    if (!transferred) {
      if (read !== null) api.CloseHandle(read)
      api.CloseHandle(write)
    }
  }
}

function createJob(api: WindowsApi, restrictChildProcessCreation: boolean) {
  const job = api.CreateJobObjectW(null, null)
  if (job === null) throw new Error('Windows CreateJobObjectW failed')
  const info = Buffer.alloc(jobLimit.size)
  let flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  if (restrictChildProcessCreation) {
    // 原 LPAC 根进程占用唯一名额，且未授予脱离 Job 的权限。
    flags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS
    info.writeUInt32LE(1, jobLimit.activeProcessLimit)
  }
  info.writeUInt32LE(flags, jobLimit.flags)
  if (
    api.SetInformationJobObject(
      job,
      JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
      ptr(info),
      info.length,
    )
  )
    return job
  api.CloseHandle(job)
  throw new Error('Windows Job limits failed')
}

function environmentBlock(env: LocalCommand['env']) {
  // CreateProcessW 接收显式 Unicode 环境块，空映射同样传双 NUL。
  const entries = Object.entries(env)
  entries.sort(([left], [right]) => {
    const a = left.toUpperCase()
    const b = right.toUpperCase()
    return a < b ? -1 : Number(a > b)
  })
  const pairs = entries.map(([key, value]) => `${key}=${value}`).join('\0')
  return Buffer.from(`${pairs}\0\0`, 'utf16le')
}

function spawnContained(
  api: WindowsApi,
  command: LocalCommand,
  job: WindowsHandle,
  stdin: WindowsHandle,
  stdout: WindowsHandle,
  stderr: WindowsHandle,
  launch?: WindowsJobLaunch,
  appContainer?: WindowsJobAppContainer,
) {
  const attributeCount = appContainer ? 4 : 2
  const size = Buffer.alloc(pointerSize)
  api.InitializeProcThreadAttributeList(null, attributeCount, 0, ptr(size))
  const bytes = Number(size.readBigUInt64LE())
  if (bytes === 0) throw new Error('Windows process attributes are unavailable')
  const handlesOffset = Math.ceil(bytes / pointerSize) * pointerSize
  const policyOffset = handlesOffset + 4 * pointerSize
  const attributes = Buffer.alloc(policyOffset + (appContainer ? 4 : 0))
  const list = ptr(attributes)
  if (
    !api.InitializeProcThreadAttributeList(list, attributeCount, 0, ptr(size))
  )
    throw new Error('Windows process attribute list initialization failed')

  // 属性列表及其借用的数据共用一个缓冲，直到调用 Delete。
  const inherited = ptr(attributes, handlesOffset)
  const jobs = ptr(attributes, handlesOffset + 3 * pointerSize)
  const handles = [stdin, stdout, stderr, job]
  handles.forEach((handle, index) => {
    attributes.writeBigUInt64LE(
      BigInt(handle),
      handlesOffset + index * pointerSize,
    )
  })
  try {
    // Job 在原生创建调用内分配，子进程在恢复前已归该 Job 持有。
    if (
      !api.UpdateProcThreadAttribute(
        list,
        0,
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        inherited,
        3 * pointerSize,
        null,
        null,
      ) ||
      !api.UpdateProcThreadAttribute(
        list,
        0,
        PROC_THREAD_ATTRIBUTE_JOB_LIST,
        jobs,
        pointerSize,
        null,
        null,
      )
    )
      throw new Error('Windows job or handle attribute failed')

    if (appContainer) {
      attributes.writeUInt32LE(
        PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT,
        policyOffset,
      )
      if (
        !api.UpdateProcThreadAttribute(
          list,
          0,
          PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
          ptr(appContainer.securityCapabilities),
          appContainer.securityCapabilities.length,
          null,
          null,
        ) ||
        !api.UpdateProcThreadAttribute(
          list,
          0,
          PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
          ptr(attributes, policyOffset),
          4,
          null,
          null,
        )
      )
        throw new Error('Windows LPAC process attributes failed')
    }

    const startup = Buffer.alloc(startupInfoEx.size)
    startup.writeUInt32LE(startup.length)
    startup.writeUInt32LE(STARTF_USESTDHANDLES, startupInfoEx.flags)
    startup.writeBigUInt64LE(BigInt(stdin), startupInfoEx.stdin)
    startup.writeBigUInt64LE(BigInt(stdout), startupInfoEx.stdout)
    startup.writeBigUInt64LE(BigInt(stderr), startupInfoEx.stderr)
    startup.writeBigUInt64LE(BigInt(list), startupInfoEx.attributes)

    const executable = Buffer.from(`${command.executable}\0`, 'utf16le')
    const args = Buffer.from(
      `${buildCommandLine(command.executable, command.args)}\0`,
      'utf16le',
    )
    const cwd = Buffer.from(`${command.cwd}\0`, 'utf16le')
    const env = environmentBlock(command.env)
    const info = Buffer.alloc(processInfo.size)
    const flags =
      CREATE_NO_WINDOW |
      EXTENDED_STARTUPINFO_PRESENT |
      CREATE_UNICODE_ENVIRONMENT |
      CREATE_SUSPENDED
    const createProcess = launch ?? api.CreateProcessW
    if (
      !createProcess(
        ptr(executable),
        ptr(args),
        null,
        null,
        1,
        flags,
        ptr(env),
        ptr(cwd),
        ptr(startup),
        ptr(info),
      )
    )
      throw new Error(
        `Windows contained process creation failed (${api.GetLastError()})`,
      )
    return {
      root: handleAt(info, processInfo.process),
      thread: handleAt(info, processInfo.thread),
      pid: info.readUInt32LE(processInfo.pid),
    }
  } finally {
    api.DeleteProcThreadAttributeList(ptr(attributes))
  }
}

export interface WindowsJob {
  readonly api: WindowsApi
  readonly job: WindowsHandle
  readonly stdin: WindowsHandle | null
  readonly stdout: WindowsHandle
  readonly stderr: WindowsHandle
  readonly root: WindowsHandle
  readonly thread: WindowsHandle
  readonly pid: number
  readonly restrictChildProcessCreation: boolean
}

/** 将原进程、Job 与父端管道一次移交，失败时关闭已分配的句柄。 */
export function openWindowsJob(
  command: LocalCommand,
  liveInput: true,
): WindowsJob & { readonly stdin: WindowsHandle }
export function openWindowsJob(command: LocalCommand): WindowsJob
export function openWindowsJob(
  command: LocalCommand,
  liveInput: false,
  launch?: WindowsJobLaunch,
  appContainer?: WindowsJobAppContainer,
): WindowsJob
export function openWindowsJob(
  command: LocalCommand,
  liveInput = false,
  launch?: WindowsJobLaunch,
  appContainer?: WindowsJobAppContainer,
): WindowsJob {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Windows Job backend requires Windows x64')
  library ??= loadWindowsApi()
  const { symbols: api } = library
  const opened: WindowsHandle[] = []
  const launchOnly: WindowsHandle[] = []
  const restrictChildProcessCreation = appContainer !== undefined
  let transferred = false
  try {
    const job = createJob(api, restrictChildProcessCreation)
    opened.push(job)
    const input = liveInput ? createLiveInput(api) : createPipe(api, true)
    launchOnly.push(input.read)
    if (liveInput) opened.push(input.write)
    else launchOnly.push(input.write)
    const stdout = createPipe(api, false)
    opened.push(stdout.read)
    launchOnly.push(stdout.write)
    const stderr = createPipe(api, false)
    opened.push(stderr.read)
    launchOnly.push(stderr.write)
    const launched = spawnContained(
      api,
      command,
      job,
      input.read,
      stdout.write,
      stderr.write,
      launch,
      appContainer,
    )
    // 单次命令关闭 stdin，双向会话移交父写端。
    transferred = true
    return {
      api,
      job,
      stdin: liveInput ? input.write : null,
      stdout: stdout.read,
      stderr: stderr.read,
      restrictChildProcessCreation,
      ...launched,
    }
  } finally {
    for (const handle of launchOnly) api.CloseHandle(handle)
    if (!transferred) for (const handle of opened) api.CloseHandle(handle)
  }
}

/** 一次读取至多一个缓冲，两路输出及退出观察轮流推进。 */
export function readJobPipe(
  api: WindowsApi,
  pipe: WindowsHandle,
  buffer: Buffer,
  count: Buffer,
) {
  const slot = ptr(count)
  if (!api.PeekNamedPipe(pipe, null, 0, null, slot, null))
    return PIPE_CLOSED_ERRORS.has(api.GetLastError()) ? 'closed' : 'failed'
  const available = count.readUInt32LE()
  if (available === 0) return 0
  if (
    !api.ReadFile(
      pipe,
      ptr(buffer),
      Math.min(available, buffer.length),
      slot,
      null,
    )
  )
    return PIPE_CLOSED_ERRORS.has(api.GetLastError()) ? 'closed' : 'failed'
  return count.readUInt32LE()
}

/** 仅查询原句柄的等待状态。失败时由调用方继续持有原任务。 */
export function processExited(api: WindowsApi, handle: WindowsHandle) {
  const status = api.WaitForSingleObject(handle, 0)
  return status === 0 ? true : status === WAIT_TIMEOUT ? false : undefined
}

export function resumeJobRoot(
  { api, job, root, thread, restrictChildProcessCreation }: WindowsJob,
  verifyRoot?: WindowsJobAppContainer['verifyRoot'],
) {
  try {
    if (verifyRoot && !verifyRoot(root)) return false
    if (restrictChildProcessCreation) {
      // 恢复前在原句柄上核对单进程上限、禁止脱离的标志和根进程归属。
      const limits = Buffer.alloc(jobLimit.size)
      const membership = Buffer.alloc(4)
      if (
        !api.QueryInformationJobObject(
          job,
          JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
          ptr(limits),
          limits.length,
          null,
        ) ||
        limits.readUInt32LE(jobLimit.flags) !==
          (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
            JOB_OBJECT_LIMIT_ACTIVE_PROCESS) ||
        limits.readUInt32LE(jobLimit.activeProcessLimit) !== 1 ||
        !api.IsProcessInJob(root, job, ptr(membership)) ||
        membership.readUInt32LE() === 0
      )
        return false
    }
    return api.ResumeThread(thread) !== INVALID_DWORD
  } catch {
    // 校验失败的挂起进程仍由原 Job 收尾。
    return false
  } finally {
    api.CloseHandle(thread)
  }
}

/** 每轮只查一次 Job，列表扩容期间仍给管道和其他任务让出事件循环。 */
export function jobMembers({ api, job }: WindowsJob, buffer: Buffer) {
  const result = api.QueryInformationJobObject(
    job,
    JOB_OBJECT_BASIC_PROCESS_ID_LIST,
    ptr(buffer),
    buffer.length,
    null,
  )
  if (!result && api.GetLastError() !== ERROR_MORE_DATA) return { buffer }
  const assigned = buffer.readUInt32LE()
  const listed = buffer.readUInt32LE(4)
  if (result && assigned === listed) {
    const pids = Array.from({ length: listed }, (_, index) =>
      buffer.readUInt32LE(pidListHeader + index * pointerSize),
    )
    return { buffer, pids }
  }
  return {
    buffer: Buffer.alloc(
      Math.max(buffer.length * 2, pidListHeader + assigned * pointerSize),
    ),
  }
}

/** 数字 PID 仅用来取得候选句柄，确定同一 Job 后才可终止。 */
export function openJobMember(
  { api, job }: WindowsJob,
  pid: number,
  member: Buffer,
) {
  const handle = api.OpenProcess(PROCESS_STOP_ACCESS, 0, pid)
  if (handle === null) return null
  if (
    api.IsProcessInJob(handle, job, ptr(member)) &&
    member.readUInt32LE() !== 0
  )
    return handle
  api.CloseHandle(handle)
  return null
}
