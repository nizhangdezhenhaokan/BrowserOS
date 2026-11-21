/** Bun 将带 text 导入属性的 SQL 文件加载为 UTF-8 字符串。 */
declare module '*.sql' {
  const sql: string
  export default sql
}
