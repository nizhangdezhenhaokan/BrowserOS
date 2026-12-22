# Harness Browser

## 可信 Browser 只读提纲

[page_outline](src/tools/page-outline.ts)和 [snapshot](src/tools/snapshot.ts) 共用一次只读租约调用。异步派发复核后，在进入后端的同一同步段内再核验原实例。收到真实退出才构造结果。只从 AX 文本中提取 `rootWebArea`、`heading` 行，名称可伪造换行，全部标明为不可信候选。空结果、截断、输入超限与退出未知分别处理。历史解码逐字校验原封装边界、模型文本、输出版本和数量上限，拒绝额外产物或原快照格式。

## 可信插件目录与 Host 启停

[只读工具适配](src/tools/snapshot.ts)共用原服务与每次调用的取消信号。[提纲定义](src/tools/page-outline.ts)为独立的受信工具声明，供装配注册及撤下。注册不改变摘要的 `snapshot` 输入、原文档绑定或子执行预算。

可信 Host 创建一个 `BrowserService`，与 Core 共用 `ScopeRegistry`。Host 通过 `grant()` 给指定 Profile 和主体发布限时只读 Tab 授予，再通过 `bootstrap.browser.selectTab` 为 Orchestrator 接纳选择一份授予。每代授予使用新的不透明资源引用。后端定位、活句柄和撤销信号留在 Host 内存。 [接线](../boot/src/factories/browser.ts) · [后端契约](src/api.ts)

只有经原 `delegate_agent` 授权并获确认的新子接纳能借用 Tab。Browser Native Loop 登记独立 AgentInstance 作用域后，在首个模型请求前打开一次租约。注册、模型描述和固定派发引用仍由 Boot、Preset 和 ToolExecutor 统一管理。首项 `snapshot` 读取固定 Tab，输入为严格空对象。ToolExecutor 核对原占用与实时策略，后端进入点报告真实派发。页面文本经既有 `wrapUntrusted()` 封装，原工具限制同时约束结构化输出和模型文本。 [租约](src/service.ts) · [快照](src/tools/snapshot.ts) · [策略](../boot/src/factories/browser-policy.ts)

[授予查询](src/service.ts)只返回当前 Profile 和主体下尚未撤销且未过期的记录，其他情况返回 `undefined`。撤权、期限和取消立即停止新 I/O，并通知原操作。确定的结果以原 I/O 退出为前提。私有连接丢失时，本地代理清理等待并报告未知，Chromium 继续持有原 AX 操作。DriverRun 等待自身租约释放，Core 保留原派发和结果证据。Host 接管只恢复原持久化事实，旧 Tab 引用随原连接失效。

[快照工具](src/tools/snapshot.ts)在写入与核对时共用同一份输出结构。Host 只比较已保存的封装文本、模型反馈、委派、附件和效果，原不可信内容的随机边界保持不变。核对没有借用租约、访问当前网页或发出私有消息的能力。签名委派详情仅显示 AX 工具的原状态。提纲候选由独立读取授权和版本化结果校验器交付。

## 变更记录

- 2026-12-22 PR-16 第五十五片 实现可信只读提纲工具与历史解码，覆盖派发前停用和输出边界。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十三片 提取可选工具的定义与只读租约适配，验证真实注册和撤销。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-19 明确未命中有效 Tab 授予时的返回值。通过[换代、跨主体访问和租约释放测试](tests/service.test.ts)。

- 2026-12-18 PR-16 第十四片增加 `matchesSnapshotOutput`，供[原根委派与摘要](../boot/src/factories/browser-turn-evidence.ts)核对原 AX 结果。已验证实际快照、失败、派发中取消及[模型反馈与结果不一致](../storage/tests/fixtures/browser-turn-evidence.ts)。

- 2026-12-04 Windows Native Host 将 Chromium 的单 Tab 授予映射进原只读租约。Chromium 比较实际 Profile 与 Tab，按原 `WeakDocumentPtr` 限制主文档，导航、关闭、到期和显式撤权都会失效。后端用进入回执报告派发，按最终退出回执交付 AX 文本。若连接丢失，原账本分别保留已进入或进入未知，结果待确认。 [原生后端](../../../apps/server/src/harness/native-browser-backend.ts) · [SQLite 联调](../storage/tests/integration/native-browser-gateway-sqlite.test.ts)

- 2026-12-02 实现懒实例、单 Tab 授予和只读快照闭环。直接复用已适配 DeepSeek `NamedEntries` 的 ScopeRegistry 和 BrowserOS 页面文本封装。DeepSeek 的子 Run 退出和 Codex 的权限交集、关闭等待用于行为及回归参考。静态与 Cordis 用正式 Client、真实 SQLite 和可控 Tab 后端验证。Chromium 原生后端、Profile 原生授权和文档代次检查随 Native Gateway 验收。 [源码与哈希](../../../vendor/deepseek-harness/UPSTREAM.json) · [租约回归](tests/service.test.ts) · [双装配联调](../storage/tests/integration/browser-delegation-sqlite.test.ts)
