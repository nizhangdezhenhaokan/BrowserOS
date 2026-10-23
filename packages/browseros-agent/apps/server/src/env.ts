// 哪些环境变量需要在构建时写入程序，以及哪些配置可以在运行时读取

export const INLINED_ENV = {} as const

/** Bundled default; the runtime override is read separately at the A2A boundary. */
export const A2A_DEFAULT_PRIVATE_HOSTS =
  process.env.BROWSEROS_A2A_DEFAULT_PRIVATE_HOSTS ?? ''

export const REQUIRED_FOR_PRODUCTION =
  [] as const satisfies readonly (keyof typeof INLINED_ENV)[]
