/** 将主进程返回的状态和错误转换为中文，保留协议值及用户提供的原始内容。 */
const messages: Record<string, string> = {
  "Skill Recorder is shutting down.": "技能记录器正在退出。",
  "Expected an object.": "输入数据应为对象。",
  "A build is already running for this session.": "此录制记录已有生成任务正在运行。",
  "There is no analysis for this recording yet.": "此录制记录尚无分析结果。",
  "Refining the plan…": "正在完善计划…",
  "Wait for the current step to finish.": "请等待当前步骤完成。",
  "There is no plan to build from yet.": "尚无可用于生成的计划。",
  "Planning failed: {{0}}": "规划失败：{{0}}",
  "The agent finished without proposing a plan.": "代理已结束，但未提交计划。",
  "Plan ready for your review.": "计划已就绪，请审阅。",
  "Another sign-in is already in progress.": "已有其他登录操作正在进行。",
  "Could not open the enterprise sign-in page. Check your default browser and try again.": "无法打开企业登录页面，请检查默认浏览器后重试。",
  "An analysis is already running for this session.": "此录制记录正在分析中。",
  "Starting analysis…": "正在开始分析…",
  "Re-analyzing with your feedback…": "正在根据您的反馈重新分析…",
  "Wait for the current analysis to finish before editing.": "请等待当前分析完成后再编辑。",
  "There is no analysis to edit yet.": "尚无可编辑的分析结果。",
  "Session {{0}} not found or has no session.json.": "未找到录制记录 {{0}}，或缺少 session.json 文件。",
  "Analysis run failed: {{0}}": "分析失败：{{0}}",
  "Asking the agent to finalize its analysis…": "正在请求代理完成分析…",
  "The agent finished without submitting an analysis.": "代理已结束，但未提交分析结果。",
  "Finalizing analysis…": "正在整理最终分析结果…",
  "Analysis ready (revision {{0}}).": "分析已完成（第 {{0}} 版）。",
  "Crop {{0}},{{1}},{{2}},{{3}} is outside {{4}}x{{5}}.": "裁剪区域 {{0}}、{{1}}、{{2}}、{{3}} 超出了图像范围 {{4}}×{{5}}。",
  "Unsupported captured-frame manifest.": "不支持此截图索引格式。",
  "Expected a frame-record array.": "截图索引应为记录数组。",
  "Invalid screen selection.": "屏幕选择无效。",
  "Choose the next recording's screen after this recording ends.": "请在本次录制结束后选择下次录制的屏幕。",
  "Invalid sign-in attempt.": "登录请求无效。",
  "Invalid preference.": "设置无效。",
  "No completed session to analyze yet.": "尚无已完成的录制记录可供分析。",
  "Unknown session.": "未找到此录制记录。",
  "You can't delete a recording while it's still in progress.": "无法删除仍在进行中的录制。",
  "This recording is being analyzed. Cancel that first, then delete.": "此录制记录正在分析，请先取消分析再删除。",
  "This recording is being transcribed. Wait for that to finish before deleting it.": "此录制记录正在转写，请等待完成后再删除。",
  "This recording is being turned into a skill. Cancel that first, then delete.": "正在使用此录制记录生成技能，请先取消生成再删除。",
  "You can't download details while this recording is still in progress.": "录制仍在进行中，暂时无法下载详细资料。",
  "Invalid skill preview.": "技能预览无效。",
  "Unknown skill placement.": "不支持的技能导出方式。",
  "Recording is already starting.": "录制已在启动中。",
  "Not recording": "当前未在录制",
  "Already recording": "当前已在录制",
  "Session deletion is not configured.": "尚未配置录制记录删除功能。",
  "Recording stopped, but its files could not be discarded: {{0}}": "录制已停止，但无法丢弃文件：{{0}}",
  "Recording stopped, but finalizing its files failed: {{0}}": "录制已停止，但文件收尾处理失败：{{0}}",
  "Invalid session id: {{0}}": "录制记录标识无效：{{0}}",
  "Could not download OCR language data for \"{{0}}\" ({{1}}).": "无法下载“{{0}}”的 OCR 语言数据（{{1}}）。",
  "Advanced protection is off.": "高级保护已关闭。",
  "OCR language data is not available.": "OCR 语言数据不可用。",
  "OCR engine has been terminated.": "OCR 引擎已终止。",
  "No pinned checksum for OCR language \"{{0}}\"; refusing to use it.": "OCR 语言“{{0}}”缺少固定校验值，已拒绝使用。",
  "Planning the skill…": "正在规划技能…",
  "There is no prepared skill to place.": "尚无已准备好的技能可供导出。",
  "Skill exported to {{0}}": "技能已导出到 {{0}}",
  "Skill added: {{0}}": "技能已添加：{{0}}",
  "Skill build canceled.": "已取消技能生成。",
  "Writing the skill…": "正在生成技能…",
  "Skill build failed: {{0}}": "技能生成失败：{{0}}",
  "The agent finished without submitting a skill.": "代理已结束，但未提交技能。",
  "The saved screen id is invalid.": "保存的屏幕标识无效。",
  "Reading the approved analysis…": "正在读取已确认的分析结果…",
  "Reading the timeline…": "正在读取时间线…",
  "Reading events {{0}}–{{1}}…": "正在读取 {{0}} 至 {{1}} 的事件…",
  "Listing available frames…": "正在列出可用截图…",
  "Looking at {{0}}–{{1}}s…": "正在查看 {{0}} 至 {{1}} 秒的画面…",
  "Attached {{0}} frame image(s) from {{1}}–{{2}}s.": "已附加 {{1}} 至 {{2}} 秒的 {{0}} 张截图。",
  "Received analysis draft.": "已收到分析草稿。",
  "Proposed a plan for your review.": "已生成计划，请审阅。",
  "Received the finished skill.": "已收到生成的技能。",
  "System default": "系统默认",
  "Could not save the screen selection: {{0}}": "无法保存屏幕选择：{{0}}",
  "No screens are available to record.": "没有可供录制的屏幕。",
  "Selected screen": "所选屏幕",
  "No screen available": "没有可用屏幕",
  "Screen {{0}}": "屏幕 {{0}}",
  "That screen is no longer available.": "此屏幕已不可用。",
  "{{0}} is unavailable. {{1}} will be recorded.": "{{0}} 不可用，将录制 {{1}}。",
  "{{0}} is unavailable. System default will be used.": "{{0}} 不可用，将使用系统默认麦克风。",
  "Payment card number": "银行卡号",
  "US Social Security number": "美国社会安全号码",
  "Phone number": "电话号码",
  "Email address": "邮箱地址",
  "Secret or token": "密钥或令牌",
  "GitHub token": "GitHub 令牌",
  "GitHub personal access token": "GitHub 个人访问令牌",
  "Private key": "私钥",
  "Basic-auth credentials": "基本认证凭据",
  "Database connection string": "数据库连接字符串",
  "AWS credential": "AWS 凭据",
  "Google Cloud key": "Google Cloud 密钥",
  "GitLab token": "GitLab 令牌",
  "OpenAI API key": "OpenAI API 密钥",
  "Anthropic API key": "Anthropic API 密钥",
  "Slack token": "Slack 令牌",
  "Stripe key": "Stripe 密钥",
  "SendGrid API key": "SendGrid API 密钥",
  "npm token": "npm 令牌",
  "Shopify token": "Shopify 令牌",
  "Hugging Face token": "Hugging Face 令牌",
  "Notion token": "Notion 令牌",
  "Linear API key": "Linear API 密钥",
  "Figma token": "Figma 令牌",
  "Cloudflare token": "Cloudflare 令牌",
  "Databricks token": "Databricks 令牌",
  "Docker credentials": "Docker 凭据",
  "Grafana token": "Grafana 令牌",
  "Groq API key": "Groq API 密钥",
  "HashiCorp Vault token": "HashiCorp Vault 令牌",
  "Tailscale key": "Tailscale 密钥",
  "Vercel token": "Vercel 令牌",
  "1Password token": "1Password 令牌",
  "Password": "密码",
  "API key": "API 密钥",
  "JSON Web Token": "JSON Web 令牌",
  "fetch failed": "网络请求失败，请检查网络或代理设置",
  "Failed to fetch": "网络请求失败，请检查网络或代理设置",
  "Permission denied": "权限不足",
  "Requested device not found": "未找到所请求的设备，请检查麦克风连接。",
  "Permission dismissed": "权限请求已被关闭，请重新授权。",
  "Could not start video source": "无法启动屏幕采集，请检查权限及显示设备。",
  "Device not found": "未找到设备",
  "Device in use": "设备正被其他程序占用",
  "Network error": "网络连接异常",
};

/** 转义固定文案，只允许由占位符捕获动态参数，避免误改用户内容。 */
function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const templates = Object.entries(messages)
  .filter(([source]) => /\{\{\d+\}\}/.test(source))
  .map(([source, target]) => {
    const indices = [...source.matchAll(/\{\{(\d+)\}\}/g)].map((match) => match[1]);
    const parts = source.split(/\{\{\d+\}\}/).map(escapePattern);
    return { pattern: new RegExp(`^${parts.join("([\\s\\S]*?)")}$`), indices, target };
  });

/** 只本地化已知系统消息；登录判断仍使用原错误，路径、命令及未知诊断原样保留。 */
export function localizeMessage(value: string | null | undefined, depth = 0): string {
  if (!value) return "";
  if (Object.hasOwn(messages, value)) return messages[value];
  if (depth > 3) return value;
  for (const { pattern, indices, target } of templates) {
    const match = pattern.exec(value);
    if (!match) continue;
    return target.replace(/\{\{(\d+)\}\}/g, (_, index: string) => {
      const captured = match[indices.indexOf(index) + 1] ?? "";
      return localizeMessage(captured, depth + 1);
    });
  }
  return value;
}
