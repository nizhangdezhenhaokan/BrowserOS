// Drizzle Kit 的数据库迁移生成配置。修改数据库表结构后，工具根据它生成对应的 SQL 迁移文件
import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'sqlite',                        // 指定数据库类型为 SQLite，生成适用于 SQLite 的 SQL
  schema: './src/lib/db/schema/index.ts',   // 指定数据库表结构文件的路径，Drizzle Kit 会根据该文件生成迁移 SQL
  out: './src/lib/db/migrations',           // 指定生成的迁移 SQL 文件的输出目录
})
