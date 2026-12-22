# PR-16 阶段 A · 原生会话中的完整任务详情与结果

2026-12-21 · Windows x64 · [总实施记录](GensideAI_Native_Harness_Implementation_V1.md#pr-16-stage-a)

## 从原生会话查看任务

点侧栏时钟，选择“原生会话”和原会话。展开当前执行，或在目录点击“定位最近执行”再按“查找更早执行”逐条向前定位。进入“查看历史对话”，可直接展开对应执行行，或点“定位快照内执行”。历史定位和向前查找都以已安装的 `throughSeq` 为上限，只在显式定位时滚动。没有本地最近任务回执时仍可使用。只有通过该任务授权和原接纳核对的执行才提供相应详情与操作。已归档或无法核验的执行不提供详情控制。内部委派和专家管理线程不进入目录。

| 分片 | 用户可见结果 | 独立验证 |
| --- | --- | --- |
| [37](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-delegation) | 打开 Browser 委派详情，逐项查看审批、委派、子执行、AX 调用与父执行记录，支持手动刷新 | 10 文件 183 项，签名 6 场 |
| [38](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-delegation-watch) | 展开时跟随父子提交。收起、换轮或关闭时精确归还订阅。旧端可手动核对 | 16 文件 687 项，签名 6 场 |
| [39](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-summary) | 定位已离槽的原任务。已有同一助手消息时跳转，未加载时独立展示持久摘要。无摘要可重查 | 14 文件 823 项，签名 6 场 |
| [40](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-workspace) | 查看原读取结果、空文件及截断提示，原授权失效立即清空。Shell 可显式取消并核对丢失的回执 | 12 文件 688 项，签名 6 场 |
| [41](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-expert) | 查看首次 Message 或 Task、最近有效查询与取消回执。使用报告或问答视图，保留安全文本降级 | 22 文件 791 项，签名 1 场 |

各片用例有重叠，独立验证次数不与联合总数相加。三类详情使用同一个执行行，旧版对话仍由原服务单独管理。

## 授权与资源归属

[Shell 控制器](apps/app/lib/browseros/harness-thread-controls.ts) 按已核验的原根定义和驱动分派。[执行状态源](packages/harness/client-ui/src/store/thread-turn.ts) 维护原执行、已安装窗口和当前状态。详情从[观察连接](apps/app/lib/browseros/harness-thread-watch-connection.ts) 借用[第二个订阅名额](apps/app/lib/browseros/harness-thread-detail-watch.ts)。目录或正文占第一个名额，当前执行的委派、授予或专家观察占第二个名额。打开历史时暂停本面板背景订阅。连接上限仍为 2，每条连接最多 2 个订阅和 4 个在途请求。消息上限 8,192 字节，缓冲区上限 65,536 字节。收起或换绑先排空旧实例，未能确定释放时重新握手。不会为详情新建连接。

应用协议、私有 IPC、事件、投影保持版本 1。应用层从 65 个请求、8 个通知变为 [70 个请求、9 个通知](packages/harness/protocol/README.md)。SQLite 迁移仍为 27。沿用现有接纳、投影、工具结算及远端任务绑定表。

| 新接口 | 授权、返回与兼容 |
| --- | --- |
| `thread/turn/locate` | 只在签名原根授权下按 `throughSeq` 向前查一条已核验接纳。返回原三元组或空引用。执行状态和正文另行授权。缺少此方法时仍可在支持执行状态读取的旧端通过活动槽及已加载的公开 Item 定位 |
| `browser/turn/delegation/unwatch` | 仅在原观察显式请求 `releasable: true` 后按本连接、原目标和 `watchId` 释放。旧格式观察保留原语义。旧 Host 不支持时使用原任务手动查询 |
| `workspace/read/grant/unwatch` | 精确释放本连接的授予观察。兼容空参旧观察和无参变更提示。拿不到可释放实例时不向历史交付工作区正文 |
| `expert/turn/watch` | 原根身份、接纳序号、主体、Host 代和专家版本均须有效。由 Host 返回原签名请求目标和观察编号。管理快照另外核权。旧 Host 不支持时明确提示 |
| `expert/turn/unwatch` | 只能释放本连接同一原接纳和编号。已释放或错目标不影响后继观察 |
| `expert/turn/changed` | 仅包含实例和重查或撤权状态，不能从通知判断业务结果。客户端只读取本地持久投影 |

历史页不按路径重读磁盘，不再次打开网页，不从当前专家目录、历史文本或最近回执猜测任务。停止、审批及未确认核对由 Shell 操作，重挂不会重发写请求。没有新增模型工具、通用取消、通用审批、事件原文、全文搜索或任意文件访问权限。

## 复用与差异

- [来源登记](vendor/deepseek-harness/UPSTREAM.json) 的五条 `client-ui-thread-*` 记录列出来源、提交、SHA-256、目标文件、差异和验证映射。DeepSeek Harness 固定在 `47f943859bef60e4160492346772ded9b24f765a`。沿用已有 SlotCore、Notifier、DisclosureRow、StateDot、MessageText、Button、Pill、Modal、RiskConfirmation 及样式，确认弹层仍在原 Shell 控制路径。没有再次迁入组件。
- 比对 24 份原样文件，含许可。上游原树与映射到已迁入文件的 20 个 Vitest 套件均通过 461 项，用例名称和结果一致。登记 59 个 DeepSeek 来源与测试文件、14 个 Codex 文件的 SHA-256。
- 借鉴 Session、SessionManager、Connection、ToolCallTree、ToolRow、GenericToolCard、ChatView 和 scoped-slots 的归属、请求合并、单项分发、定位和恢复。Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 ThreadRouting、ThreadEvents、HistoryPagination、AgentsOverview 和 PendingInteractiveReplay 等用于源码与测试行为对照。未迁入 Rust、未运行 Rust 测试。
- 适配差异集中在原接纳凭证、签名连接、精确退订和本地授权投影。[两种可信贡献](apps/app/screens/sidepanel/index/ExpertResultContribution.ts) 沿用 `reports.text` 和 `support.answer`。这两项通用文本贡献在挂载时与 Host 已核验的原专家版本绑定。有指定版本的贡献还要先匹配该版本。SlotOutlet 按可信 key、Schema 与独占绑定对象核验后才向组件交付。六个 Slot 名称保持不变。

## 联合工程验证

在 `BrowserOS/packages/browseros-agent` 下用 Windows x64 和 Bun 1.4.2 执行。结果按最后一次完整成功运行统计，定向用例可能与全量回归重叠。

| 命令或检查 | 结果 |
| --- | --- |
| 对 `packages/harness/client-ui`、`packages/harness/storage`、`apps/app`、`apps/server` 分别执行 `bun run --cwd <目录> typecheck` | 四项通过 |
| `bun run ./scripts/run-bun-test.ts apps/server/tests/harness` | 6 个文件、46 项通过，覆盖正式签名入口、目录及历史独立授权、专家启动和配置 |
| `bun run test:harness` | 29 个包类型检查，217 个文件、5,048 项通过。对照第三十六片，4,998 项原用例全部保留，增加 50 项 |
| `bun run --cwd apps/app test` | 122 个文件、1,225 项通过。上一片 1,198 项全部保留，增加 27 项 |
| `bun run test:harness:composition:windows` | C6 静态（521 个模块，0 个 Cordis 模块）、C6 Cordis（545 个模块，8 个 Cordis 模块）和 CordisReady 通过。两个编译进程均退出 0，端口可重新绑定，SQLite 所有权已释放 |
| `bun run build:harness:native:windows` | 正式 Native Host 编译成功。产品启动图核验 364 个模块，未引入 Cordis |
| `bun run verify:harness:native:windows "$browser" "$extensionId"` | 默认 40 场，覆盖上一片的全部场景。追加下表 15 场。共 55 个不同 Host 代，逐场核验 stderr 排空、stdout 干净、EOF 退出 0 及 SQLite 所有权交接 |
| `bun run --cwd apps/app build` | WXT 产物 10.16 MB。核对入口、六处 Slot、两个 Renderer、三类结果查询、历史定位和样式。未包含测试探针、临时夹具或上游仓库路径 |
| `bun apps/app/tests/acceptance/verify-harness-sidebar.ts` 加下表浏览器参数 | 当前、原生 Host 不可用、旧版无签名 API 三种入口均通过。另用正式样式与长文本夹具在 Chromium 检查 255、320、400 像素下三类详情，9 组均无横向溢出或 HTML 执行 |
| `bun x biome check` 和 `git diff --check` | 118 个文件通过 Biome，覆盖本轮全部 TS、TSX、CSS 和协议 JSON 夹具。Git 空白检查通过。来源登记单独核验 JSON、原有记录、目标路径及 SHA-256 |

### 复现 Windows 签名及侧栏检查

以下命令使用交接工作区的已有浏览器。每条命令单独运行，确认退出码后再运行下一条。WXT 三次检查使用同一份新构建产物。

```powershell
$browser = "D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\pr16-03-browser\chrome.exe"
$legacy = "D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\chrome.exe"
$extensionId = "bflpfmnmnokmjhmgnolecpppdbdophmk"

bun run build:harness:native:windows
bun run verify:harness:native:windows "$browser" "$extensionId"
bun run verify:harness:native:windows "$browser" "$extensionId" --thread-workspace
bun run verify:harness:native:windows "$browser" "$extensionId" --thread-expert
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-progress
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-cancel

bun run --cwd apps/app build
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$browser"
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$browser" --native-unavailable
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$legacy"
```

| 追加选择参数 | 场次 | 覆盖 |
| --- | --- | --- |
| `--thread-workspace` | 6 | 预览、替换、空文件、两页竞争停止、丢回复、丢请求 |
| `--thread-expert` | 1 | 两个 HTTPS 专家、原执行恢复、三份回执和两种 Renderer |
| `--workspace-sidebar-progress` | 3 | 任务进度入口、切换与断线 |
| `--workspace-sidebar-cancel` | 5 | 原进度入口的取消、防重与回执恢复 |

### 联合验收发现及修正

- 仅从目录定位会遗漏没有本页选择记录的固定历史入口。补入“定位快照内执行”。旧侧栏探针的精确按钮清单因此失败，已更新完整清单并追加真实点击。验证水位 13 的已安装页、接纳序号 2 和更早执行上界 1，只请求两次定位和一次原执行状态。八条记录、原游标及随后翻页恢复不变。
- 丢失停止回执时，待核对入口可能先于原执行行恢复。验收改为同时等待这两处就绪后再操作，保留请求数、持久状态及实际终态断言。单独回归和默认组都重跑。
- 历史结果切回较早的专家回执时，明确标注“回执当时”。工作区预览正文紧邻开关。委派详情抛错时，实际点击审批和停止各一次，验证局部降级不影响 Shell。
- WXT 仍报告 Zod 注释处理、Storage 的动态及静态混合导入、字体路径在运行时解析以及部分分块超过 500 kB。四个 Geist 字体已逐一与源资源比对 SHA-256，均一致。

### 实测范围与后续

- 真实签名验收使用现有 Chromium 和签名扩展文档，通过验收探针挂载当前生产组件，签名、票据、WebSocket、授权与 SQLite 使用实际路径。解压 WXT 另测当前构建和无授权降级。未重编 Chromium、重签 CRX 或进行干净安装、升级和回退测试。
- 工作区专项使用临时编译装配、真实 NTFS 和可控的派发时序。原生授予属于当前 Host 代，现有契约没有独立的过期计时器。换代、撤销、替换、失去观察和连接中断都不能沿用原正文。专家场景使用受控 HTTPS 服务，显式准备的业务请求单独计数，没有向生产专家发送内容。
- 原执行必须具备合法原接纳、当前身份和必要的业务授权。缺证据或缺旧端能力时只保留可授权的操作。历史入口不提供远端任务操作、重新派发、搜索原文或跨来源写入。
- **阶段 A 在第四十一片联合验收结束。** PR-16 其余服务视图仍待实施。建议第四十二片从拟新增的 `apps/app/lib/browseros/harness-chat-submit.ts` 开始，限定到普通原生文本的 Shell 显式提交、独立授权、原请求幂等接纳和未确认回执核对。从现有 [Chat.tsx](apps/app/screens/sidepanel/index/Chat.tsx) 的提交分支接入，不改变旧版聊天入口，不给历史组件发送权限。已接纳任务仍由原 Host 管理。本轮没有实施阶段 B。

<a id="stage-a-matrix"></a>

## 联合业务验收矩阵

| # | 验收项 | 通过依据 | 可执行验证 |
| --- | --- | --- | --- |
| 1 | 真实 SQLite 与原接纳 | 接受原根、主体、Turn 和接纳序号一致的记录，拒绝错误身份、未来水位、损坏接纳及内部线程。 | [native-thread-turn-read-sqlite](packages/harness/storage/tests/integration/native-thread-turn-read-sqlite.test.ts)、[native-thread-expert-sqlite](packages/harness/storage/tests/integration/native-thread-expert-sqlite.test.ts) |
| 2 | 静态及 Cordis | 两种装配使用相同持久证据和权限边界，C6 分别验证编译产物。 | [native-browser-turn-control-sqlite](packages/harness/storage/tests/integration/native-browser-turn-control-sqlite.test.ts)、[native-workspace-tool-task-sqlite](packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)、[verify-host](packages/harness/storage/tests/acceptance/verify-host.ts) |
| 3 | Windows 编译 Host | 编译正式 Host 后核验依赖图、私有启动握手、签名路径及 SQLite 所有权交接。 | [verify-native-host-product](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) |
| 4 | 真实签名双面板 | 同 Profile 的两个独立窗口分别打开签名侧栏文档，加载生产历史组件，在真实 Chromium 上走签名通道。 | [verify-chromium-native-ipc](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)、[sidebar-thread-history](packages/harness/storage/tests/acceptance/sidebar-thread-history.ts) |
| 5 | 容量 | 两页各一条连接，目录或历史与一项详情同时在线。验证第三订阅被拒绝、重复开合不额外取票、旧实例不能卸载新实例。 | [native-thread-expert-sqlite](packages/harness/storage/tests/integration/native-thread-expert-sqlite.test.ts)、[thread-delegation-watch](packages/harness/storage/tests/fixtures/thread-delegation-watch.ts)、[sidebar-thread-delegation](packages/harness/storage/tests/acceptance/sidebar-thread-delegation.ts) |
| 6 | 网页摘要 | 核对批准、拒绝、委派、子执行、AX、父级结算、助手消息与根终态。已加载正文只定位一次，旧窗口单独呈现结果。 | [sidebar-thread-approval](packages/harness/storage/tests/acceptance/sidebar-thread-approval.ts)、[sidebar-thread-summary](packages/harness/storage/tests/acceptance/sidebar-thread-summary.ts)、[thread-turn-summary](packages/harness/client-ui/tests/thread-turn-summary.test.tsx) |
| 7 | 工作区预览 | 清除页内定位后，直接从固定历史页定位原接纳。改变磁盘文件后仍返回原读取结果。验证空文件、截断、原授予撤销或替换时清空正文并拒绝在途交付。 | [sidebar-thread-workspace](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts)、[harness-thread-workspace](apps/app/lib/browseros/harness-thread-workspace.test.ts) |
| 8 | 工作区停止 | 两页显式取消只提交原工作区任务。分别丢弃请求或回复，重挂后只核对原尝试。 | [sidebar-thread-workspace](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts)、[native-workspace-tool-task-sqlite](packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts) |
| 9 | 受控 HTTPS A2A | 使用已有签名通道，独立夹具显式发送两次、查询一次、取消一次。首条 Task、即时 Message、最近查询、取消审批和实际结算有独立证据。 | [native-expert-history-fixture](packages/harness/storage/tests/acceptance/native-expert-history-fixture.ts)、[sidebar-thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) |
| 10 | 专家版本与 Renderer | 两个可信视图只挂载匹配项。版本或 Schema 不匹配、缺项、冲突、渲染异常时仅显示安全文本。选中旧回执时区分当时状态与当前远端状态。 | [thread-expert-task](packages/harness/client-ui/tests/thread-expert-task.test.tsx)、[expert-result](packages/harness/client-ui/tests/expert-result.test.tsx)、[sidebar-thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) |
| 11 | 非最近历史 | 从原根接纳定位，清除页内选择或未写最近登记后均可恢复原任务。新专家提交不会覆盖旧任务。 | [sidebar-thread-summary](packages/harness/storage/tests/acceptance/sidebar-thread-summary.ts)、[native-thread-expert-sqlite](packages/harness/storage/tests/integration/native-thread-expert-sqlite.test.ts)、[sidebar-thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) |
| 12 | 连续执行 | 同一线程 A、B、C 连续换轮，核对原执行的九种状态，原任务离槽或被替换后仍按原接纳确认。 | [native-thread-turn-read-sqlite](packages/harness/storage/tests/integration/native-thread-turn-read-sqlite.test.ts)、[thread-turn](packages/harness/client-ui/tests/thread-turn.test.tsx)、[sidebar-thread-turn](packages/harness/storage/tests/acceptance/sidebar-thread-turn.ts) |
| 13 | 历史分页与滚动 | 固定水位加载，快照切换时重建。验证七类 Item、阅读锚点、底部跟随、新记录提示及定位已载入的助手消息。 | [thread-history](packages/harness/client-ui/tests/thread-history.test.tsx)、[sidebar-thread-transcript](packages/harness/storage/tests/acceptance/sidebar-thread-transcript.ts)、[sidebar-thread-summary](packages/harness/storage/tests/acceptance/sidebar-thread-summary.ts) |
| 14 | 身份与撤权 | Profile、主体和 Host 代变化拒绝旧证明。专家停用、原授予撤销、首帧写出前撤权均不得交付旧结果。 | [harness-thread-expert](apps/app/lib/browseros/harness-thread-expert.test.ts)、[harness-thread-workspace](apps/app/lib/browseros/harness-thread-workspace.test.ts)、[server](packages/harness/app-server/tests/server.test.ts) |
| 15 | 断线与丢失回执 | 在途回执断连，重新握手、重核原目标并补读。旧结果不能覆盖新行，未确认审批或取消不自动重发。 | [sidebar-thread-approval](packages/harness/storage/tests/acceptance/sidebar-thread-approval.ts)、[sidebar-thread-workspace](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts)、[sidebar-thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) |
| 16 | 反复开合与重挂 | StrictMode 和真实双面板验证收起、快速换绑、重挂、断线后恢复展开意图及旧观察失效。 | [harness-thread-delegation-watch](apps/app/lib/browseros/harness-thread-delegation-watch.test.ts)、[thread-workspace](packages/harness/client-ui/tests/thread-workspace.test.tsx)、[sidebar-thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) |
| 17 | 异常隔离 | 在委派详情渲染时注入异常，随后点击原审批和停止，各只触发一次。专家组件异常局部回退。 | [thread-turn-delegation](packages/harness/client-ui/tests/thread-turn-delegation.test.tsx)、[thread-expert-task](packages/harness/client-ui/tests/thread-expert-task.test.tsx) |
| 18 | 旧服务和六个 Slot | 签名组件覆盖六处贡献。解压 WXT 对当前、原生不可用、旧版缺 API 三种入口验证来源切换、焦点和草稿。 | [sidebar-expert-turn](packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)、[verify-harness-sidebar](apps/app/tests/acceptance/verify-harness-sidebar.ts) |
| 19 | 只读无副作用 | 查看历史前后核对 SQLite 执行、模型和工具计数，复核受控端点次数。测试准备和显式业务操作单独计数。 | [sidebar-thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts)、[sidebar-thread-workspace](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts)、[sidebar-thread-approval](packages/harness/storage/tests/acceptance/sidebar-thread-approval.ts) |
| 20 | 资源释放 | 检查 WebSocket 关闭、监听解除、旧观察的写出排空及名额归还。逐场检查不同 Host 代、stderr 排空、stdout 干净、EOF 退出 0、SQLite 所有权交接。 | [server](packages/harness/app-server/tests/server.test.ts)、[verify-chromium-native-ipc](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)、[verify-host](packages/harness/storage/tests/acceptance/verify-host.ts) |

<a id="stage-a-files"></a>

## 本轮文件清单

共 133 个文件。新增 32 个，修改 101 个。包含 117 个 TypeScript、TSX 或 CSS 文件、2 个 JSON 文件和 14 份文档。按本轮开工前文件是否存在区分，第三十六片之前已存在的未跟踪文件计入修改。排除生成物、临时夹具副本和测试日志。

以下路径相对于 `BrowserOS/packages/browseros-agent/`。

| 目录 | 新增 | 修改 |
| --- | --- | --- |
| `./` | 本验收记录 | [`GensideAI_Native_Harness_Implementation_V1.md`](GensideAI_Native_Harness_Implementation_V1.md) |
| `apps/app/` | — | [`README.md`](apps/app/README.md) |
| `apps/app/components/layout/` | — | [`ChatLayout.tsx`](apps/app/components/layout/ChatLayout.tsx) |
| `apps/app/entrypoints/sidepanel/` | — | [`sidepanel.css`](apps/app/entrypoints/sidepanel/sidepanel.css) |
| `apps/app/lib/browseros/` | [`harness-thread-controls.ts`](apps/app/lib/browseros/harness-thread-controls.ts)、[`harness-thread-delegation-watch.test.ts`](apps/app/lib/browseros/harness-thread-delegation-watch.test.ts)、[`harness-thread-delegation-watch.ts`](apps/app/lib/browseros/harness-thread-delegation-watch.ts)、[`harness-thread-delegation.test.ts`](apps/app/lib/browseros/harness-thread-delegation.test.ts)、[`harness-thread-delegation.ts`](apps/app/lib/browseros/harness-thread-delegation.ts)、[`harness-thread-detail-watch.ts`](apps/app/lib/browseros/harness-thread-detail-watch.ts)、[`harness-thread-expert.test.ts`](apps/app/lib/browseros/harness-thread-expert.test.ts)、[`harness-thread-expert.ts`](apps/app/lib/browseros/harness-thread-expert.ts)、[`harness-thread-summary.test.ts`](apps/app/lib/browseros/harness-thread-summary.test.ts)、[`harness-thread-summary.ts`](apps/app/lib/browseros/harness-thread-summary.ts)、[`harness-thread-workspace.test.ts`](apps/app/lib/browseros/harness-thread-workspace.test.ts)、[`harness-thread-workspace.ts`](apps/app/lib/browseros/harness-thread-workspace.ts) | [`harness-browser-delegation.ts`](apps/app/lib/browseros/harness-browser-delegation.ts)、[`harness-browser-turn-watch.ts`](apps/app/lib/browseros/harness-browser-turn-watch.ts)、[`harness-browser-turn.ts`](apps/app/lib/browseros/harness-browser-turn.ts)、[`harness-expert-turn.ts`](apps/app/lib/browseros/harness-expert-turn.ts)、[`harness-thread-history-watch.ts`](apps/app/lib/browseros/harness-thread-history-watch.ts)、[`harness-thread-history.ts`](apps/app/lib/browseros/harness-thread-history.ts)、[`harness-thread-interrupt.ts`](apps/app/lib/browseros/harness-thread-interrupt.ts)、[`harness-thread-list-watch.ts`](apps/app/lib/browseros/harness-thread-list-watch.ts)、[`harness-thread-list.test.ts`](apps/app/lib/browseros/harness-thread-list.test.ts)、[`harness-thread-list.ts`](apps/app/lib/browseros/harness-thread-list.ts)、[`harness-thread-turn.ts`](apps/app/lib/browseros/harness-thread-turn.ts)、[`harness-thread-watch-connection.ts`](apps/app/lib/browseros/harness-thread-watch-connection.ts)、[`harness-workspace-interrupt.ts`](apps/app/lib/browseros/harness-workspace-interrupt.ts)、[`harness-workspace-preview.ts`](apps/app/lib/browseros/harness-workspace-preview.ts)、[`harness-workspace-task.ts`](apps/app/lib/browseros/harness-workspace-task.ts) |
| `apps/app/screens/sidepanel/index/` | — | [`HarnessThreadHistory.tsx`](apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx) |
| `apps/server/` | — | [`README.md`](apps/server/README.md) |
| `apps/server/src/harness/` | — | [`native-host.ts`](apps/server/src/harness/native-host.ts)、[`native-product-bootstrap.ts`](apps/server/src/harness/native-product-bootstrap.ts)、[`websocket.ts`](apps/server/src/harness/websocket.ts) |
| `packages/harness/app-server/` | — | [`README.md`](packages/harness/app-server/README.md) |
| `packages/harness/app-server/src/` | — | [`server.ts`](packages/harness/app-server/src/server.ts) |
| `packages/harness/app-server/src/rpc/` | — | [`dispatch-request.ts`](packages/harness/app-server/src/rpc/dispatch-request.ts) |
| `packages/harness/app-server/src/subscriptions/` | [`expert-turn-subscription.ts`](packages/harness/app-server/src/subscriptions/expert-turn-subscription.ts) | [`browser-turn-delegation-subscription.ts`](packages/harness/app-server/src/subscriptions/browser-turn-delegation-subscription.ts)、[`root-subscription.ts`](packages/harness/app-server/src/subscriptions/root-subscription.ts)、[`workspace-grant-subscription.ts`](packages/harness/app-server/src/subscriptions/workspace-grant-subscription.ts) |
| `packages/harness/app-server/tests/` | — | [`server.test.ts`](packages/harness/app-server/tests/server.test.ts) |
| `packages/harness/boot/` | — | [`README.md`](packages/harness/boot/README.md) |
| `packages/harness/boot/src/` | — | [`core-bootstrap.ts`](packages/harness/boot/src/core-bootstrap.ts) |
| `packages/harness/boot/src/factories/` | [`expert-turn-watch.ts`](packages/harness/boot/src/factories/expert-turn-watch.ts) | [`expert-task-control.ts`](packages/harness/boot/src/factories/expert-task-control.ts)、[`expert-tasks.ts`](packages/harness/boot/src/factories/expert-tasks.ts)、[`expert-turn-evidence.ts`](packages/harness/boot/src/factories/expert-turn-evidence.ts)、[`expert-turn.ts`](packages/harness/boot/src/factories/expert-turn.ts)、[`thread-turn-read.ts`](packages/harness/boot/src/factories/thread-turn-read.ts) |
| `packages/harness/boot/src/lifecycle/` | — | [`host-runtime.ts`](packages/harness/boot/src/lifecycle/host-runtime.ts) |
| `packages/harness/client/` | — | [`README.md`](packages/harness/client/README.md) |
| `packages/harness/client-ui/` | — | [`README.md`](packages/harness/client-ui/README.md) |
| `packages/harness/client-ui/src/` | — | [`thread-history.ts`](packages/harness/client-ui/src/thread-history.ts) |
| `packages/harness/client-ui/src/store/` | [`thread-expert-task.ts`](packages/harness/client-ui/src/store/thread-expert-task.ts)、[`thread-turn-delegation.ts`](packages/harness/client-ui/src/store/thread-turn-delegation.ts)、[`thread-turn-summary.ts`](packages/harness/client-ui/src/store/thread-turn-summary.ts)、[`thread-workspace.ts`](packages/harness/client-ui/src/store/thread-workspace.ts) | [`expert-result.ts`](packages/harness/client-ui/src/store/expert-result.ts)、[`expert-task.ts`](packages/harness/client-ui/src/store/expert-task.ts)、[`expert-turn.ts`](packages/harness/client-ui/src/store/expert-turn.ts)、[`thread-turn-interrupt.ts`](packages/harness/client-ui/src/store/thread-turn-interrupt.ts)、[`thread-turn.ts`](packages/harness/client-ui/src/store/thread-turn.ts) |
| `packages/harness/client-ui/src/views/` | [`ThreadExpertTaskPanel.tsx`](packages/harness/client-ui/src/views/ThreadExpertTaskPanel.tsx) | [`BrowserTurnDelegationPanel.tsx`](packages/harness/client-ui/src/views/BrowserTurnDelegationPanel.tsx)、[`BrowserTurnSummaryPanel.tsx`](packages/harness/client-ui/src/views/BrowserTurnSummaryPanel.tsx)、[`ExpertResultPanel.tsx`](packages/harness/client-ui/src/views/ExpertResultPanel.tsx)、[`ExpertTaskCancelPanel.tsx`](packages/harness/client-ui/src/views/ExpertTaskCancelPanel.tsx)、[`ExpertTaskProgress.tsx`](packages/harness/client-ui/src/views/ExpertTaskProgress.tsx)、[`ExpertTurnPanel.tsx`](packages/harness/client-ui/src/views/ExpertTurnPanel.tsx)、[`ThreadHistoryPanel.tsx`](packages/harness/client-ui/src/views/ThreadHistoryPanel.tsx)、[`ThreadTurnPanel.tsx`](packages/harness/client-ui/src/views/ThreadTurnPanel.tsx)、[`WorkspaceReadPreviewPanel.tsx`](packages/harness/client-ui/src/views/WorkspaceReadPreviewPanel.tsx) |
| `packages/harness/client-ui/tests/` | [`expert-result-fixture.ts`](packages/harness/client-ui/tests/expert-result-fixture.ts)、[`thread-expert-task.test.tsx`](packages/harness/client-ui/tests/thread-expert-task.test.tsx)、[`thread-turn-delegation.test.tsx`](packages/harness/client-ui/tests/thread-turn-delegation.test.tsx)、[`thread-turn-summary.test.tsx`](packages/harness/client-ui/tests/thread-turn-summary.test.tsx)、[`thread-workspace.test.tsx`](packages/harness/client-ui/tests/thread-workspace.test.tsx) | [`expert-result.test.tsx`](packages/harness/client-ui/tests/expert-result.test.tsx) |
| `packages/harness/core/` | — | [`README.md`](packages/harness/core/README.md) |
| `packages/harness/core-api/` | — | [`README.md`](packages/harness/core-api/README.md) |
| `packages/harness/core-api/src/ports/` | — | [`persistence.ts`](packages/harness/core-api/src/ports/persistence.ts) |
| `packages/harness/core/src/access/` | — | [`caller-access.ts`](packages/harness/core/src/access/caller-access.ts)、[`service-boundary.ts`](packages/harness/core/src/access/service-boundary.ts) |
| `packages/harness/core/src/runtime/` | — | [`turn-admission.ts`](packages/harness/core/src/runtime/turn-admission.ts) |
| `packages/harness/core/tests/access/` | — | [`caller-access.test.ts`](packages/harness/core/tests/access/caller-access.test.ts) |
| `packages/harness/experts/` | — | [`README.md`](packages/harness/experts/README.md) |
| `packages/harness/experts/src/registry/` | — | [`catalog.ts`](packages/harness/experts/src/registry/catalog.ts) |
| `packages/harness/protocol/` | — | [`README.md`](packages/harness/protocol/README.md) |
| `packages/harness/protocol/src/app/` | — | [`browser-turn.ts`](packages/harness/protocol/src/app/browser-turn.ts)、[`expert-turn.ts`](packages/harness/protocol/src/app/expert-turn.ts)、[`methods.ts`](packages/harness/protocol/src/app/methods.ts)、[`schema.ts`](packages/harness/protocol/src/app/schema.ts)、[`turn.ts`](packages/harness/protocol/src/app/turn.ts)、[`workspace-read.ts`](packages/harness/protocol/src/app/workspace-read.ts) |
| `packages/harness/protocol/tests/app/` | — | [`expert-turn.test.ts`](packages/harness/protocol/tests/app/expert-turn.test.ts)、[`methods.test.ts`](packages/harness/protocol/tests/app/methods.test.ts)、[`schema.test.ts`](packages/harness/protocol/tests/app/schema.test.ts) |
| `packages/harness/protocol/tests/app/fixtures/` | — | [`browser-turn.ts`](packages/harness/protocol/tests/app/fixtures/browser-turn.ts)、[`expert-turn.ts`](packages/harness/protocol/tests/app/fixtures/expert-turn.ts)、[`turn.json`](packages/harness/protocol/tests/app/fixtures/turn.json)、[`workspace-read.ts`](packages/harness/protocol/tests/app/fixtures/workspace-read.ts) |
| `packages/harness/storage/` | — | [`README.md`](packages/harness/storage/README.md) |
| `packages/harness/storage/src/` | — | [`api.ts`](packages/harness/storage/src/api.ts) |
| `packages/harness/storage/src/sqlite/` | — | [`access-scope.ts`](packages/harness/storage/src/sqlite/access-scope.ts) |
| `packages/harness/storage/src/sqlite/queries/` | — | [`history-query.ts`](packages/harness/storage/src/sqlite/queries/history-query.ts) |
| `packages/harness/storage/src/sqlite/repositories/` | — | [`thread-repository.ts`](packages/harness/storage/src/sqlite/repositories/thread-repository.ts)、[`turn-repository.ts`](packages/harness/storage/src/sqlite/repositories/turn-repository.ts) |
| `packages/harness/storage/tests/acceptance/` | [`native-expert-history-fixture.ts`](packages/harness/storage/tests/acceptance/native-expert-history-fixture.ts)、[`sidebar-thread-delegation.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-delegation.ts)、[`sidebar-thread-expert.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts)、[`sidebar-thread-summary.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-summary.ts)、[`sidebar-thread-workspace.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts) | [`native-extension-page.ts`](packages/harness/storage/tests/acceptance/native-extension-page.ts)、[`native-workspace-host.ts`](packages/harness/storage/tests/acceptance/native-workspace-host.ts)、[`sidebar-expert-turn.ts`](packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)、[`sidebar-progress.ts`](packages/harness/storage/tests/acceptance/sidebar-progress.ts)、[`sidebar-thread-approval.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-approval.ts)、[`sidebar-thread-history.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-history.ts)、[`sidebar-thread-transcript.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-transcript.ts)、[`sidebar-thread-turn.ts`](packages/harness/storage/tests/acceptance/sidebar-thread-turn.ts)、[`verify-chromium-native-ipc.ts`](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)、[`verify-native-host-product.ts`](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) |
| `packages/harness/storage/tests/fixtures/` | [`thread-delegation-watch.ts`](packages/harness/storage/tests/fixtures/thread-delegation-watch.ts) | — |
| `packages/harness/storage/tests/integration/` | [`native-thread-expert-sqlite.test.ts`](packages/harness/storage/tests/integration/native-thread-expert-sqlite.test.ts) | [`native-browser-turn-control-sqlite.test.ts`](packages/harness/storage/tests/integration/native-browser-turn-control-sqlite.test.ts)、[`native-thread-turn-read-sqlite.test.ts`](packages/harness/storage/tests/integration/native-thread-turn-read-sqlite.test.ts)、[`native-workspace-tool-task-sqlite.test.ts`](packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts) |
| `vendor/deepseek-harness/` | — | [`README.md`](vendor/deepseek-harness/README.md)、[`UPSTREAM.json`](vendor/deepseek-harness/UPSTREAM.json) |
