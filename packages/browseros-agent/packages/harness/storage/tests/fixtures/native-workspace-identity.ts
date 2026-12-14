import { dlopen, ptr } from 'bun:ffi'
import {
  openWindowsNoReparse,
  windowsDirectoryApi,
  windowsLocalNtPath,
} from '@browseros/harness-sandbox/backends/windows-no-reparse'

/** ??? Win32 ???? Chromium ????????? */
export function directoryIdentity(path: string) {
  const library = dlopen('kernel32.dll', {
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    GetFileInformationByHandleEx: {
      args: ['ptr', 'i32', 'ptr', 'u32'],
      returns: 'i32',
    },
  })
  try {
    const api = windowsDirectoryApi()
    const handle = openWindowsNoReparse(
      api,
      windowsLocalNtPath(api, path),
      null,
      0x80,
      1,
      1,
    )
    try {
      const info = Buffer.alloc(24)
      if (
        !library.symbols.GetFileInformationByHandleEx(
          handle,
          18,
          ptr(info),
          info.length,
        )
      )
        throw new Error('无法读取验收目录的 FILE_ID_INFO')
      return info.toString('hex')
    } finally {
      library.symbols.CloseHandle(handle)
    }
  } finally {
    library.close()
  }
}
