/** 将通用工具名显示为易读标签，未知工具保留可辨识的名称。 */
const TOOL_LABELS: Record<string, string> = {
  Read: "读取文件", Write: "写入文件", Edit: "编辑文件",
  Glob: "查找路径", Grep: "搜索文件内容", Bash: "执行命令",
  read: "读取文件", write: "写入文件", edit: "编辑文件",
  glob: "查找路径", grep: "搜索文件内容", bash: "执行命令",
};

/** 不绑定专有工具目录，允许执行代理提供自己的工具名称。 */
export function planToolLabel(tool: string): string {
  const id = tool.trim();
  return TOOL_LABELS[id] ?? (id.replace(/[_-]+/g, " ").trim() || "工具");
}
