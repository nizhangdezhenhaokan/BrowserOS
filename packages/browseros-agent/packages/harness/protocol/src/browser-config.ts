import { z } from 'zod'

// 扩展的 CSP 禁止动态代码。先配置 Zod，再加载共享的协议 Schema。
z.config({ jitless: true })
