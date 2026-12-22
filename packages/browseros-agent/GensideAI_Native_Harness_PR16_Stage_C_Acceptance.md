# PR-16 阶段 C 验收 · 模型及能力服务视图

本阶段交付第四十六至四十九片。开发基线为 2026-12-21 的[第四十二片](GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)，包含当时工作树中尚未提交的内容。第四十三至四十五片不在本轮范围内。下文的结果仅针对阶段 C，不等同于整个 PR-16 或平台发行验收。

**2026-12-21 阶段 C 联合验收通过。** 20 项业务核验覆盖从选择模型和预设，到读取技能、发现 MCP 工具和定位原执行的四条路径。Harness 5,166 项、扩展 1,239 项、服务端 49 项测试通过。Windows 双装配 51 项、Chromium 签名 61 个不同场景通过。

[业务矩阵](#stage-c-matrix) · [工程结果和复验命令](#stage-c-verification) · [限制和工作树](#stage-c-boundaries) · [172 个文件](#stage-c-files)

## 使用入口

| 用户目标 | 操作 | 结果与边界 |
| --- | --- | --- |
| [46 选择本轮配置](GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets) | 在「模型与运行配置」展开「原生对话配置」查看目录。在侧栏打开普通原生对话，点「本轮 · Host 默认」，选择「本轮使用」再发送 | 只消费本面板本会话的下一次选择。重新展开可核对最近接纳的配置。Esc 收起保留选择和草稿。过期时明确重选，旧版 Provider 设置不变 |
| [47 查看技能](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory) | 在「工具与技能」展开「原生服务」，选「加载技能」 | 只显示有正文权的原文件版本，区分仅目录与禁止模型调用。纯文本预览标明截断，收起、换版、撤权、断线或切换来源时清除 |
| [48 查看 MCP](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory) | 在同一处的「出站 MCP 服务」点「核对已发布目录」。具备发现权时可点「发现工具」或「重新发现」 | 核对只访问 Host 快照。显式发现按原服务和批次访问受控端点，界面分别呈现配置、发现中、已发布、失败、失效。没有直接调用按钮 |
| [49 核对执行](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution) | 在原生会话目录或历史定位某一轮，或在网页摘要进度中展开「驱动与配置」 | 查看原 Agent、Preset、驱动和能力。网页摘要沿用现有委派详情、审批和停止。ACP 可查看原执行，重新连接只重读记录 |

## 启用与权限

从 [Native Host 启动入口](apps/server/src/harness/native-product-entry.ts) 装配。使用普通 Profile 的签名扩展。未配置、身份不符、旧 Host 不支持或容量已满时，原生功能局部不可用。不会改用旧服务代发。可在释放面板后显式重试。

- [文本路由](apps/server/src/harness/native-product-chat-config.ts)沿用 `HARNESS_NATIVE_CHAT_PRESET=1` 和绑定的 Profile、主体。可选 `HARNESS_NATIVE_CHAT_ALTERNATE_PRESET=1`，主、备各有独立的 `API_KEY`、`BASE_URL` 和 `PROMPT_REVISION` 配置项。此次实测为同一受支持模型 DeepSeek V4.1 Flash 的两个受信部署。设置页不编辑这些值。只有获准的普通根定义可选，已接纳 Turn 保留原快照。
- [技能授权](apps/server/src/harness/native-product-skill-config.ts)由 `HARNESS_NATIVE_SKILL_CONFIG` 指向可信清单。根目录最多 8 个，来源为 `user` 或 `bundled`。`grants` 最多 32 条，逐条指定 `skillId` 和 `read`。正文查看不产生模型工具调用，也不会激活旧取数技能。
- [MCP 授权](apps/server/src/harness/native-product-mcp-config.ts)由 `HARNESS_NATIVE_MCP_CONFIG` 指向可信清单。按服务指定公开 ID、版本、名称、固定 HTTPS 目标、只读工具白名单及专用凭据引用。发现和私有网络例外分别默认关闭。凭据仅由 Host 以 `mcp-request` 用途解析，握手和发现沿用真实网络策略。
- [授权文件](apps/server/src/harness/native-product-manifest.ts)由 Host 按可信绝对路径读取，单份至多 32 KiB，精确匹配 `profileId` 和 `subjectId`。替换或撤销授权文件使本代对应授权失效。需要新授权时由新一代 Host 重新核权。技能文档本身支持观察换版。服务之一撤销不会授予另一来源任何新权限。
- [原执行](packages/harness/boot/src/factories/thread-turn-read.ts)必须有同一主体的根执行接纳证据。ACP 进程由受信宿主管理。当前单轮驱动支持中断，未向签名用户授予 ACP 中断权。驱动不支持恢复、执行中调整输入和审批桥接，内部上下文不可见。

## 契约、存储与公共模块

应用协议从 73 个请求、9 个通知变为 **80 个请求、10 个通知**。应用、私有 IPC、事件与投影版本均为 1。SQLite 迁移保持 27，未新建凭据库、执行账本或平行的接纳记录。方法与响应在[协议清单](packages/harness/protocol/README.md)和 [Schema 映射](packages/harness/protocol/src/app/schema.ts)逐项对应。

| 变动 | 公开数据与校验 |
| --- | --- |
| 复用 `model/list`，新增 `preset/list` | 普通对话专用只读目录。两次读取必须同模型目录代，Preset 与模型逐一匹配，排除 Browser、专家和内部路由 |
| 扩展 `chat/turn/start`、`chat/turn/admission` | 可选 `selection` 绑定 Preset 与 Agent 的 ID 和版本、`providerId + providerRevision + modelId`。省略沿用默认。显式与默认分别参与原请求幂等性。核对带 `includeConfiguration: true` 时才返回原快照公开投影 |
| 新增 `skill/list`、`skill/read` | 目录每页 3 项，使用同代偏移。正文绑定目录代及 `skillId + revision + digest`，原文件、授权和持有人在读取全过程复核。正文预算按 JSON 转义后 5,600 字节计算 |
| 新增 `mcp/list`、`mcp/discover` | 最多 8 个服务、全域 32 个公开工具。只接受原服务、配置版本和预期批次。发现接纳与候选发布分开，失败仅保留仍有效的旧版 |
| 新增请求 `service/catalog/watch` 和通知 `service/catalog/changed` | 提示只含 `changed` 或 `unavailable`，不含文件、工具或身份数据。重连按当前签名身份重新读取，不重发加载、发现或执行 |
| 新增 `agent/execution/read` | 仅接受 `threadId + turnId + acceptedSeq + throughSeq`，核对原主体、实际驱动、原接纳、持久水位及读取授权。独立于历史正文和执行状态授权。无启动、恢复或通用停止权 |

[共用观察](apps/app/lib/browseros/harness-thread-watch-connection.ts)沿用原签名连接和恢复机制。每个展开的原生服务面板只持有一条连接、一个提示订阅。[目录读取](packages/harness/client-ui/src/store/service-directory.ts)在同一代内合并变化，已发未结算的请求继续占用本类名额。Host 仍限制为 2 条连接、每连接 2 个订阅、4 个在途请求，单帧 8,192 字节。

[配置目录](packages/harness/boot/src/factories/preset-directory.ts)复用模型目录、PresetRegistry 与精确选择。[服务目录](packages/harness/boot/src/factories/service-catalog.ts)共用启动、停止、交付前核验及回收。[原执行绑定](packages/harness/client-ui/src/store/agent-execution.ts)与[详情状态源](packages/harness/client-ui/src/store/task-detail.ts)复用现有委派和原生历史的请求归属。六个 Sidebar Slots 保持原样。发送、审批、停止均由 Shell 控制。

<a id="stage-c-matrix"></a>
## 业务验收矩阵

下表列出每项边界的实际证据。SQLite 测试使用真实数据库，受控外部进程和网络均在本地验收环境中运行。默认 Windows 场景与附加专项的计数分开列在后文。

| 编号 | 验收对象 | 观察结果 | 主要证据 |
| --- | --- | --- | --- |
| C01 | 模型目录可见性 | 通过。混合装配只返回普通根对话获准组合。拒绝跨主体、跨 Profile、异用途及零工具约束外的路由 | [签名文本 SQLite](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) |
| C02 | 两条真实路由 | 通过。两个面板分别选择，主备受控服务各接收一次对应请求，Browser 服务零请求，原配置可从持久接纳核对 | [签名普通对话](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts) · `--chat-presets` |
| C03 | 精确版本与幂等 | 通过。相同请求只接纳一次，同键异选择拒绝，同水位竞争只落一轮。保留版本可核对，撤销后旧组合不能用于新提交 | [原接纳事务](packages/harness/core/src/runtime/turn-admission.ts) · [Preset 协议](packages/harness/protocol/tests/app/preset.test.ts) |
| C04 | 配置恢复 | 通过。跨页不消费对方的待选配置。回执丢失、过期响应、旧 Host 和错 Turn 不改派默认模型。确认以原请求和已接纳快照为准 | [扩展提交](apps/app/lib/browseros/harness-chat-submit.test.ts) · [输入和选择](packages/harness/client-ui/tests/chat-submit.test.tsx) |
| C05 | 技能目录与正文分权 | 通过。两页目录、仅目录条目、禁止模型调用、未授权与停用技能过滤。错误摘要、目录代、Profile、主体和读写范围均不能取得正文 | [技能 SQLite](packages/harness/storage/tests/integration/native-skill-sqlite.test.ts) · [授权清单](apps/server/tests/harness/native-product-skill-config.test.ts) |
| C06 | 原文件身份与失效 | 通过。同内容替换后摘要一致但版本变化。旧引用拒绝，坏更新不替换有效发布。读取中撤权不交付，检查已开句柄全部关闭 | [技能目录](packages/harness/boot/src/factories/skill-directory.ts) · [本地文件](packages/harness/fs/src/backends/local-read.ts) |
| C07 | 安全呈现与恢复 | 通过。HTML 按字面显示，长文本保持 Unicode 边界并提示截断。旧回执、换版、断线和重新挂载不恢复旧正文。已加载文本不会自动进对话 | [签名技能](packages/harness/storage/tests/acceptance/sidebar-skill.ts) · [视图用例](packages/harness/client-ui/tests/skill.test.tsx) · `--skills` |
| C08 | 技能模型路径 | 通过。独立的有工具执行仍经过 `TurnSkillBinding`、owner 检查和执行账本。失效版本拒绝新的旧引用读取，受阻读取等待原句柄关闭 | [原模型工具执行](packages/harness/storage/tests/integration/skill-catalog-sqlite.test.ts) |
| C09 | 出站 MCP 发现分权 | 通过。核对目录零初始化。仅目录服务无发现按钮。仅获准原版本、原批次可发现。并发竞争只接受一次 | [签名 MCP](packages/harness/storage/tests/acceptance/sidebar-mcp.ts) · [MCP Schema](packages/harness/protocol/tests/app/mcp.test.ts) |
| C10 | HTTPS、分页与原子发布 | 通过。受控 TLS、固定目的地和凭据用途、混合白名单、完整分页、候选 Schema 错误及旧版保留。失效后不展示旧工具 | [真实服务与 SQLite](packages/harness/storage/tests/integration/native-mcp-sqlite.test.ts) · [受控服务](packages/harness/storage/tests/fixtures/native-mcp.ts) |
| C11 | 断流、变化及回执丢失 | 通过。`notifications/tools/list_changed` 和连接失效撤下原注册。双面板三次初始化共五页，`tools/call` 零次。丢回执后换票核对，未自动发现，撤权后流归零 | [双面板发现](packages/harness/storage/tests/acceptance/sidebar-mcp.ts) · `--mcp` |
| C12 | MCP 原调用约束 | 通过。旧 Turn 不借用新连接。真实调用前复核失败时零 HTTP 派发。已授权执行、审批和入站外部审计保留原路径 | [出站执行](packages/harness/storage/tests/integration/mcp-client-sqlite.test.ts) · [入站审计](packages/harness/storage/tests/integration/external-mcp-audit-sqlite.test.ts) |
| C13 | 共用订阅与分别撤权 | 通过。每页一个连接和一个服务观察。撤销 MCP 后旧工具消失，两页仍可显式读取技能。再撤销技能时清空视图并断开，原 SQLite 执行计数不变 | [签名容量与方法核对](packages/harness/storage/tests/acceptance/sidebar-service-catalog.ts) · `--service-catalog` |
| C14 | 原执行定位 | 通过。同一 Thread 的两轮 ACP 都能按原接纳读取。已离槽的首轮与后继轮不混淆。错主体、内部线程、错水位和迟到响应拒绝 | [双装配 ACP 历史](packages/harness/storage/tests/integration/native-agent-execution-sqlite.test.ts) · [原执行读取](apps/app/lib/browseros/harness-agent-execution.test.ts) |
| C15 | 驱动与操作权 | 通过。真实 stdio 单轮正常完成，权限请求默认拒绝。受控断管与取消保留实际终态，Job 进程和后代退出。签名只读路径不会发送 `session/prompt` | [ACP 生命周期](packages/harness/storage/tests/integration/acp-driver-sqlite.test.ts) · [签名历史](packages/harness/storage/tests/acceptance/sidebar-agent-execution.ts) · `--agent-execution` |
| C16 | 父子执行与工具结算 | 通过。Orchestrator 原审批、委派调用、Browser 子执行、AX 调用、父记录结果和根终态分别核对。覆盖批准、拒绝、取消、失败和回执丢失 | [父子账本](packages/harness/storage/tests/integration/delegate-agent-sqlite.test.ts) · [签名委派](packages/harness/storage/tests/acceptance/sidebar-thread-delegation.ts) |
| C17 | 核心操作和局部失败 | 通过。进度贡献只持有原接纳的受限读取函数。新近回执不能改写旧目标，释放后不能请求。审批和停止仍由 Shell 显式操作，组件错误局部降级 | [进度权限](apps/app/lib/browseros/harness-browser-interrupt.test.ts) · [执行组件](packages/harness/client-ui/tests/agent-execution.test.tsx) |
| C18 | 隐私与容量 | 通过。公开投影检查合成凭据标记、文件位置、内部端点、进程配置、私有会话及 stderr。真实握手和应答按 UTF-8 计量，保留 8,192 字节门禁 | [签名探针](apps/app/tests/acceptance/workspace-socket.probe.ts) · [执行白名单](packages/harness/protocol/tests/app/agent-execution.test.ts) |
| C19 | 阶段 A 原任务 | 通过。固定历史、先前专家任务、双 Renderer、查询与取消结算、工作区原文件预览、替换、空文件、取消竞争和丢帧。只读查看不重复执行 | [历史](packages/harness/storage/tests/acceptance/sidebar-thread-history.ts) · [专家](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) · [工作区](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts) |
| C20 | 阶段 B 与旧版入口 | 通过。原生输入法确认、三次接纳、显式核对、重挂与零工具。旧版历史、草稿、工具设置、六个 Slot 和焦点恢复保持独立 | [真实 WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts) · `--thread-chat` · `--thread-history` |

## 上游来源与复用

[UPSTREAM.json](vendor/deepseek-harness/UPSTREAM.json)沿用之前的 175 条记录，新增四条。每条都记录源文件及测试路径、SHA-256、符号、目标文件、必要适配和验证映射。

- DeepSeek Harness 提交 `47f943859bef60e4160492346772ded9b24f765a`。已迁入的 24 份文件逐字节核验，含源码、样式、声明和许可，沿用原许可和入口。覆盖 SlotCore、Notifier、Button、Input、Pill、StateDot、DisclosureRow、MessageText、Modal、RiskConfirmation 以及配套样式。未引入上游运行时或本机路径依赖。
- Codex 提交 `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。Rust 源码和测试用于对照请求归属、版本选择、交互和过期响应处理。本轮没有运行 Rust 测试。
- 下表的测试数分别指 DeepSeek 原树和本地迁入映射各自的结果。四组有交集，不相加为独立测试总数。

| 片次与登记 | 保留与适配 | 上游测试，两处结果一致 |
| --- | --- | --- |
| 46 `client-ui-native-chat-presets` | 提取 ModelSelect、PresetMenu、AgentPresetSeat 和 ProviderEditor 版本交互，绑定当前面板、原请求与 Host 核准组合 | 13 套，363 项通过 |
| 47 `client-ui-native-skill-directory` | 采用 SkillRow、技能发现、目录摘要与版本判定，分开处理用户阅读和模型调用 | 16 套，444 项通过 |
| 48 `client-ui-native-mcp-inventory` | 复用现有传输、工具命名和目录注册，适配连接换代、同步、完整发布和失效撤销 | 17 套，478 项通过 |
| 49 `client-ui-native-agent-execution` | 参考子执行关系、只读组件和 ACP 进程释放。只通过原接纳与委派证据定位，不按会话名称或最近回执猜测 | 14 套，各 406 项通过。各有 1 项 Unix 目录搜索权限用例由上游的 Windows 条件排除 |

<a id="stage-c-verification"></a>
## 联合工程验收

环境为 Windows x64、Bun 1.4.2 和 WXT 0.21.4。以下结果取自各命令实际退出后的完整日志。定向套件与全量套件有交集，数字分别列出。项目测试未禁用、未跳过既有用例。

| 核验范围 | 结果 |
| --- | --- |
| 逐片定向测试 | 第四十六片 11 文件 610 项，第四十七片 10 文件 597 项，第四十八片 12 文件 631 项，第四十九片 12 文件 683 项。全部通过。覆盖协议拒绝、签名适配、React 状态、SQLite 静态与 Cordis 装配。补强模型夹具的关闭检查后另跑 15 项普通对话 SQLite 测试，全部通过 |
| 联合类型检查 | 12 处定向 TypeScript 检查通过，含应用、服务端、客户端视图和持久化。Harness 全量另核对 29 个包各自的类型检查退出码 |
| Harness 全量 | 230 文件，5,166 项通过，0 失败。按文件和用例逐项对照阶段 B 的 5,090 项，全部保留，新增 76 项 |
| 扩展全量 | 126 文件，1,239 项通过，0 失败。阶段 B 的 1,231 项全部保留，新增 8 项 |
| 服务端 Harness 测试 | 8 文件，49 项通过，0 失败 |
| 静态检查 | 从本阶段四条登记提取 152 个去重目标，含未跟踪源码、测试、样式及包清单。Biome 通过。`git diff --check` 通过，另按开工备份核对全部 172 个文件的增量、UTF-8 和行尾 |
| 来源与链接 | 4 条新登记与原 175 条分开核验。逐份复算 DeepSeek 71 个、Codex 17 个去重文件的 SHA-256。检查 19 份 Markdown 涉及的新增本地链接及锚点 |
| WXT | 生产构建成功，约 10.21 MB。检查 15 个文本产物，含阶段 C 实际入口和方法。未检出验收探针、私有配置标记或本机上游路径 |
| 实际入口 | 当前 Chromium、模拟签名服务不可用、旧 Chromium 无签名 API 三种解压加载场景均通过。另以生产样式和受控长版本值在 280×440、336×600、400×740 下验证 5 种状态，共 15 个尺寸与状态组合，未见溢出。两次 Esc 检查保留焦点、选择与草稿 |
| Windows 正式 Host | `dist/harness-native/harness-native-host.exe` 构建成功。构建器打包 769 模块，正式入口依赖图 577 模块，0 Cordis。SHA-256 为 `BBAE220F92A8F1C816B1A8763700101BF7460381488163E4EC71F09F5C2E7638` |
| Windows 组合验收 | 静态入口 611 模块、0 Cordis。Cordis 入口 635 模块、8 Cordis。44 项 LPAC、4 项私有 IPC、2 项编译 C6 和 1 项双装配一致性核对通过 |
| Chromium 签名 | 默认 46 场和附加 15 场通过。新旧场景逐个核对。双面板继续使用现有签名与原连接容量 |

### 签名验收计数与资源释放

- 按阶段 B 的默认清单逐项核对 41 个原场景。本轮默认增加 `--chat-presets`、`--skills`、`--mcp`、`--service-catalog`、`--agent-execution` 5 个场景，分别单跑后再纳入默认集合。默认 46 场中，45 场使用编译正式 Host，1 场使用网页授予竞争夹具。
- 默认之外单独核对 `--thread-expert` 1 场、`--thread-workspace` 6 场、`--workspace-sidebar-progress` 3 场和 `--workspace-sidebar-cancel` 5 场。前一场使用正式 Host，其余 14 场使用受控工作区夹具。合计 **61 个不同场景**。
- 另将 `--thread-chat` 和 `--thread-history` 各复验一次。在该统计口径下，63 个不同 Host 代包括 48 次正式 Host 和 15 次受控夹具。逐条核对 stderr 排空、stdout 无污染、EOF 后退出码 0、SQLite 所有权交接。另行复跑的 5 个阶段 C 入口、6 个审批场景和 14 个网页进度场景未重复累计。
- 每个阶段 C 双页签名场景均按面板校验同时在线连接峰值为 1，在途请求不超过 4，收发帧的实际 UTF-8 字节数不超过 8,192。混合场景两页各一个服务订阅，不增加已有观察名额。技能、MCP、两服务共存三个场景各两页，分别记录在途峰值 2/2、3/3、3/2。仅在这六个面板样本中，请求最大 250 字节，响应最大 862 字节。
- [端口释放检查](packages/harness/storage/tests/acceptance/verify-loopback-release.ts)等待服务实际关闭，再独占复绑原环回端口。静态和 Cordis 均复绑 Host、出站 MCP 与专家服务端口。签名专项还复绑两次 MCP 监听、主备两个预设监听和普通对话监听。另做 3 个本地夹具端口的正反对照，运行时复绑被拒绝，关闭后成功。
- 真实签名验收使用现有签名扩展的文档，在一次性 Profile 中加载本次生产组件和[验收探针](apps/app/tests/acceptance/workspace-socket.probe.ts)，经 Chromium 换票和正式签名 RPC。检查收发帧、可见文本、扩展 local、session、sync 存储和页面存储中的合成标记，只回传判断结果。另扫描 37 组已通过的运行日志以及 WXT 产物，未检出受控标记。WXT 解压入口独立验证真实打包、焦点和能力缺失处理。两类证据分开记录。

### 本轮定位与修复

| 现象 | 修复与复测 |
| --- | --- |
| 混合装配的可解析模型会包含内部路由，默认选择链也可能覆盖用户选择 | 在正式授权目录和接纳末端核对精确组合。相同文本改选配置不能复用旧请求。以双服务实际收包和 SQLite 快照核对 |
| 原文件同内容替换、失效后的迟到正文、非授权文件变化 | 把文件身份纳入版本，交付前再次检查授权与原句柄，过滤无关文件通知。用读取阻塞与双页换版复验 |
| 连续文件提示导致在途请求重叠，签名容量断言失败 | 抽取 [createServiceDirectory](packages/harness/client-ui/src/store/service-directory.ts)。每类目录仅保留一个读取，待刷新标记合并后续变化。收起正文只清除展示，原请求结算前保留其名额。连续 20 个提示和混合服务双页均已复验 |
| 出站服务的失败、换代和正在发现阶段容易混淆 | 以正式工具注册和连接代为准。失败不发布半份目录，失效撤回原注册。多页 HTTPS、并发发现、断流与撤权后核对实时流数和请求计数 |
| 执行详情接入后，原任务进度对外属性的精确断言失败 | 为只读 `readExecution` 增加方法、原目标和释放后的拒绝断言，保留全部写权限限制。用后继回执和失效读验证原审批、停止入口 |
| 窄屏配置和确认区曾有 8～10 像素溢出，旧入口的键盘验收中出现探针作用域错误 | 调整可滚动区域及焦点归还，修复探针取值。重跑三个尺寸、真实 WXT 三个入口和扩展全量 |
| 夹具、严格 Schema 与类型推断在首次验证中报错 | 修复响应类型、测试参数、夹具返回值循环推断及资源关闭顺序。重跑各片定向测试、类型、Biome 和最终全量。上游结果核对按 Vitest 实际输出区分平台条件排除和执行失败 |

### 复验命令

以下为本次使用的命令，重复跑过的入口合并列出。请在同一 PowerShell 会话按行运行，每项都应以 0 退出。Chromium 使用一次性 Profile。运行签名场景前先构建正式 Windows Host，运行解压入口前先构建 WXT。

```powershell
Set-Location -LiteralPath 'D:\codehub\gensideai\BrowserOS\packages\browseros-agent'
$browser = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\pr16-03-browser\chrome.exe'
$legacy = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\chrome.exe'
$extensionId = 'bflpfmnmnokmjhmgnolecpppdbdophmk'

foreach ($package in @(
    'packages/harness/protocol', 'packages/harness/core-api', 'packages/harness/core',
    'packages/harness/preset', 'packages/harness/skill', 'packages/harness/fs',
    'packages/harness/boot', 'packages/harness/app-server', 'packages/harness/client-ui',
    'packages/harness/storage', 'apps/app', 'apps/server'
)) {
    bun run --cwd $package typecheck
    if ($LASTEXITCODE -ne 0) { throw "类型检查失败 $package" }
}
bun run ./scripts/run-bun-test.ts apps/server/tests/harness
bun run ./scripts/run-bun-test.ts packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts
bun run test:harness
bun run test:harness:composition:windows
bun run --cwd apps/app test
bun run --cwd apps/app build
bun run build:harness:native:windows
bun run verify:harness:native:windows "$browser" "$extensionId"
foreach ($scenario in @(
    '--chat-presets', '--skills', '--mcp', '--service-catalog', '--agent-execution',
    '--thread-chat', '--thread-history', '--thread-expert', '--thread-workspace',
    '--workspace-sidebar-progress', '--workspace-sidebar-cancel',
    '--thread-approval', '--browser-sidebar-progress'
)) {
    bun run verify:harness:native:windows "$browser" "$extensionId" $scenario
    if ($LASTEXITCODE -ne 0) { throw "签名验收失败 $scenario" }
}
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$browser"
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$browser" --native-unavailable
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$legacy"
$ids = @(
    'client-ui-native-chat-presets', 'client-ui-native-skill-directory',
    'client-ui-native-mcp-inventory', 'client-ui-native-agent-execution'
)
$upstream = Get-Content -Raw -Encoding UTF8 'vendor/deepseek-harness/UPSTREAM.json' | ConvertFrom-Json
$targets = @($upstream.entries | Where-Object { $_.id -in $ids } |
    ForEach-Object { $_.targetFiles } | Sort-Object -Unique)
if ($targets.Count -ne 152) { throw '请核对阶段 C 登记和目标清单' }
bun x biome check $targets
git diff --check
```

<a id="stage-c-boundaries"></a>
## 适用范围与剩余限制

- 本轮用同一模型的两条独立受信路由、一次性 Profile、受控 HTTPS MCP、A2A 服务和真实本地 ACP stdio 子进程验证。未访问付费模型、第三方生产服务或用户真实凭据。没有重签 CRX、重建 Chromium 或运行发行安装器。签名探针通过不代表已向用户发布。
- 普通对话继续保持零工具、零委派。设置页可查看候选组合，不能改写 Host 的路由和凭据。显式选择仅本面板下一次发送有效。能力缺失或容量耗尽时显示局部不可用，保留显式重试。
- 清单采用启动授权。撤销后本代拒绝继续使用。新增或扩大授权要由新一代 Host 核验。技能正文变化可在本代更新。MCP 工具名只表示已获准的发布，发现不增加模型执行权。ACP 只核对已有执行，未增加启动、恢复和通用取消入口。
- 探针覆盖受控私有标记和协议字段。Host 对授权文档中的常见凭据字段、私钥块和位置脱敏，清单发布者仍需审查可公开的名称和正文。不得把凭据写进技能正文或公开元数据。
- WXT 提示字体路径在运行时解析。四份 Geist 字体与源文件哈希相同，并在实际侧栏与设置页分别验证全部加载。另有 storage 动静态混用与压缩后分块大于 500 kB 的构建提示。上游 Vitest 运行时出现进程退出监听器数量警告，未调高上限或修改上游测试。首次 Windows 组合验收出现一条 Bun.serve 10 秒空闲连接提示。加强夹具关闭和原端口复绑检查后，完整重跑的 51 项均通过，未再出现此提示。未延长空闲超时。

## 工作树

| 仓库 | 分支和 HEAD | 收尾核对 |
| --- | --- | --- |
| BrowserOS | `feat/agent-extension-zh-cn` · `426a1d828a528ac6b28049dafb99addd7d0027fc` | 领先远端 6 个提交，暂存区空。短状态按目录归并，开工时 150 个已修改、238 个未跟踪条目，交付时 173 个已修改、282 个未跟踪条目 |
| Chromium | `browseros` · `8f5d36bc16f57115aeeff34baf4ad6aa964d509c` | 310 个已修改、46 个未跟踪条目。与开工短状态逐项一致，暂存区空，本轮未修改 |
| DeepSeek Harness | `master` · `47f943859bef60e4160492346772ded9b24f765a` | 工作树和暂存区干净 |
| Codex | `main` · `67f0994b532b8740f14b5b738af7b7b2a915b1d6` | 工作树和暂存区干净 |

按 `git status --short --untracked-files=all` 展开，BrowserOS 从 529 项变为 614 项，原 529 条路径与状态均保留。增加的 85 条由 62 个新文件和 23 个开工前干净的已跟踪文件组成，另在 87 个原有修改或未跟踪文件上增量开发。新旧文件的分类基于开工前备份。未暂存、提交或推送。

<a id="stage-c-files"></a>
## 文件清单

按开工前逐文件备份与各片结束时的 SHA-256 快照归类，新增 62 个、修改 110 个，共 172 个。包含开工时 Git 尚未跟踪、但已存在的文件。“联合”表示在最后的联调、验证或记录中再次调整。文件名相对于对应小节目录。

### 项目根目录（2）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [GensideAI_Native_Harness_Implementation_V1.md](GensideAI_Native_Harness_Implementation_V1.md) | 修改 | 46、47、48、49、联合 |
| [GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md](GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md) | 新增 | 联合 |

### apps/app（31）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](apps/app/README.md) | 修改 | 46、47、48、49、联合 |
| [entrypoints/sidepanel/sidepanel.css](apps/app/entrypoints/sidepanel/sidepanel.css) | 修改 | 49、联合 |
| [lib/browseros/harness-agent-execution.test.ts](apps/app/lib/browseros/harness-agent-execution.test.ts) | 新增 | 49 |
| [lib/browseros/harness-agent-execution.ts](apps/app/lib/browseros/harness-agent-execution.ts) | 新增 | 49 |
| [lib/browseros/harness-browser-interrupt.test.ts](apps/app/lib/browseros/harness-browser-interrupt.test.ts) | 修改 | 联合 |
| [lib/browseros/harness-browser-progress.ts](apps/app/lib/browseros/harness-browser-progress.ts) | 修改 | 49 |
| [lib/browseros/harness-browser-turn.ts](apps/app/lib/browseros/harness-browser-turn.ts) | 修改 | 49 |
| [lib/browseros/harness-chat-submit.test.ts](apps/app/lib/browseros/harness-chat-submit.test.ts) | 修改 | 46 |
| [lib/browseros/harness-chat-submit.ts](apps/app/lib/browseros/harness-chat-submit.ts) | 修改 | 46 |
| [lib/browseros/harness-mcp.test.ts](apps/app/lib/browseros/harness-mcp.test.ts) | 新增 | 48 |
| [lib/browseros/harness-mcp.ts](apps/app/lib/browseros/harness-mcp.ts) | 新增 | 48 |
| [lib/browseros/harness-model-list.ts](apps/app/lib/browseros/harness-model-list.ts) | 新增 | 46 |
| [lib/browseros/harness-preset.ts](apps/app/lib/browseros/harness-preset.ts) | 新增 | 46 |
| [lib/browseros/harness-services.ts](apps/app/lib/browseros/harness-services.ts) | 新增 | 47、48 |
| [lib/browseros/harness-skill.test.ts](apps/app/lib/browseros/harness-skill.test.ts) | 新增 | 47 |
| [lib/browseros/harness-skill.ts](apps/app/lib/browseros/harness-skill.ts) | 新增 | 47 |
| [lib/browseros/harness-thread-history.ts](apps/app/lib/browseros/harness-thread-history.ts) | 修改 | 49 |
| [lib/browseros/harness-thread-list-watch.ts](apps/app/lib/browseros/harness-thread-list-watch.ts) | 修改 | 49 |
| [lib/browseros/harness-thread-list.ts](apps/app/lib/browseros/harness-thread-list.ts) | 修改 | 49 |
| [lib/browseros/harness-thread-turn.ts](apps/app/lib/browseros/harness-thread-turn.ts) | 修改 | 49 |
| [lib/browseros/harness-thread-watch-connection.ts](apps/app/lib/browseros/harness-thread-watch-connection.ts) | 修改 | 47 |
| [screens/ai-settings/AISettingsPage.tsx](apps/app/screens/ai-settings/AISettingsPage.tsx) | 修改 | 46、联合 |
| [screens/ai-settings/BrowserOsAiPane.tsx](apps/app/screens/ai-settings/BrowserOsAiPane.tsx) | 修改 | 46 |
| [screens/mcp-settings/MCPSettingsPage.tsx](apps/app/screens/mcp-settings/MCPSettingsPage.tsx) | 修改 | 47 |
| [screens/mcp-settings/NativeServices.tsx](apps/app/screens/mcp-settings/NativeServices.tsx) | 新增 | 47 |
| [styles/global.css](apps/app/styles/global.css) | 修改 | 46、47、48 |
| [tests/acceptance/service-catalog.probe.tsx](apps/app/tests/acceptance/service-catalog.probe.tsx) | 新增 | 47 |
| [tests/acceptance/thread-history.probe.tsx](apps/app/tests/acceptance/thread-history.probe.tsx) | 修改 | 联合 |
| [tests/acceptance/verify-harness-sidebar.ts](apps/app/tests/acceptance/verify-harness-sidebar.ts) | 修改 | 联合 |
| [tests/acceptance/workspace-progress.probe.tsx](apps/app/tests/acceptance/workspace-progress.probe.tsx) | 修改 | 联合 |
| [tests/acceptance/workspace-socket.probe.ts](apps/app/tests/acceptance/workspace-socket.probe.ts) | 修改 | 联合 |

### apps/server（14）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](apps/server/README.md) | 修改 | 46、47、48、49、联合 |
| [src/harness/native-host.ts](apps/server/src/harness/native-host.ts) | 修改 | 47、49 |
| [src/harness/native-product-bootstrap.ts](apps/server/src/harness/native-product-bootstrap.ts) | 修改 | 46、47、48、49 |
| [src/harness/native-product-browser-config.ts](apps/server/src/harness/native-product-browser-config.ts) | 修改 | 46 |
| [src/harness/native-product-browser.ts](apps/server/src/harness/native-product-browser.ts) | 修改 | 46 |
| [src/harness/native-product-chat-config.ts](apps/server/src/harness/native-product-chat-config.ts) | 修改 | 46 |
| [src/harness/native-product-endpoint.ts](apps/server/src/harness/native-product-endpoint.ts) | 新增 | 48 |
| [src/harness/native-product-entry.ts](apps/server/src/harness/native-product-entry.ts) | 修改 | 47、48 |
| [src/harness/native-product-expert-config.ts](apps/server/src/harness/native-product-expert-config.ts) | 修改 | 48 |
| [src/harness/native-product-manifest.ts](apps/server/src/harness/native-product-manifest.ts) | 新增 | 47 |
| [src/harness/native-product-mcp-config.ts](apps/server/src/harness/native-product-mcp-config.ts) | 新增 | 48 |
| [src/harness/native-product-skill-config.ts](apps/server/src/harness/native-product-skill-config.ts) | 新增 | 47 |
| [src/harness/websocket.ts](apps/server/src/harness/websocket.ts) | 修改 | 47、49 |
| [tests/harness/native-product-skill-config.test.ts](apps/server/tests/harness/native-product-skill-config.test.ts) | 新增 | 47 |

### packages/harness/acp（1）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/acp/README.md) | 修改 | 49 |

### packages/harness/app-server（4）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/app-server/README.md) | 修改 | 46、47、48、49 |
| [src/rpc/dispatch-request.ts](packages/harness/app-server/src/rpc/dispatch-request.ts) | 修改 | 46、47、48、49 |
| [src/server.ts](packages/harness/app-server/src/server.ts) | 修改 | 47、49 |
| [src/subscriptions/thread-list-subscription.ts](packages/harness/app-server/src/subscriptions/thread-list-subscription.ts) | 修改 | 47 |

### packages/harness/boot（13）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/boot/README.md) | 修改 | 46、47、48、49、联合 |
| [package.json](packages/harness/boot/package.json) | 修改 | 47、48 |
| [src/core-bootstrap.ts](packages/harness/boot/src/core-bootstrap.ts) | 修改 | 46、47、49 |
| [src/factories/chat-turn.ts](packages/harness/boot/src/factories/chat-turn.ts) | 修改 | 46 |
| [src/factories/mcp-directory.ts](packages/harness/boot/src/factories/mcp-directory.ts) | 新增 | 48 |
| [src/factories/mcp-tools.ts](packages/harness/boot/src/factories/mcp-tools.ts) | 修改 | 48 |
| [src/factories/model-catalog.ts](packages/harness/boot/src/factories/model-catalog.ts) | 修改 | 46 |
| [src/factories/preset-directory.ts](packages/harness/boot/src/factories/preset-directory.ts) | 新增 | 46 |
| [src/factories/preset.ts](packages/harness/boot/src/factories/preset.ts) | 修改 | 46 |
| [src/factories/service-catalog.ts](packages/harness/boot/src/factories/service-catalog.ts) | 新增 | 47、48 |
| [src/factories/skill-directory.ts](packages/harness/boot/src/factories/skill-directory.ts) | 新增 | 47、联合 |
| [src/factories/thread-turn-read.ts](packages/harness/boot/src/factories/thread-turn-read.ts) | 修改 | 49 |
| [src/lifecycle/host-runtime.ts](packages/harness/boot/src/lifecycle/host-runtime.ts) | 修改 | 47、49 |

### packages/harness/client-ui（30）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/client-ui/README.md) | 修改 | 46、47、48、49、联合 |
| [package.json](packages/harness/client-ui/package.json) | 修改 | 47 |
| [src/services.ts](packages/harness/client-ui/src/services.ts) | 新增 | 47、48 |
| [src/store/agent-execution.ts](packages/harness/client-ui/src/store/agent-execution.ts) | 新增 | 49 |
| [src/store/browser-turn-delegation.ts](packages/harness/client-ui/src/store/browser-turn-delegation.ts) | 修改 | 49 |
| [src/store/browser-turn-progress.ts](packages/harness/client-ui/src/store/browser-turn-progress.ts) | 修改 | 49 |
| [src/store/chat-submit.ts](packages/harness/client-ui/src/store/chat-submit.ts) | 修改 | 46 |
| [src/store/mcp.ts](packages/harness/client-ui/src/store/mcp.ts) | 新增 | 48、联合 |
| [src/store/model-preset.ts](packages/harness/client-ui/src/store/model-preset.ts) | 新增 | 46、联合 |
| [src/store/service-directory.ts](packages/harness/client-ui/src/store/service-directory.ts) | 新增 | 联合 |
| [src/store/skill.ts](packages/harness/client-ui/src/store/skill.ts) | 新增 | 47、联合 |
| [src/store/task-detail.ts](packages/harness/client-ui/src/store/task-detail.ts) | 新增 | 49 |
| [src/store/task-progress.ts](packages/harness/client-ui/src/store/task-progress.ts) | 修改 | 49 |
| [src/store/thread-turn.ts](packages/harness/client-ui/src/store/thread-turn.ts) | 修改 | 49 |
| [src/thread-history.ts](packages/harness/client-ui/src/thread-history.ts) | 修改 | 46 |
| [src/views/AgentExecutionPanel.tsx](packages/harness/client-ui/src/views/AgentExecutionPanel.tsx) | 新增 | 49、联合 |
| [src/views/BrowserTurnDelegationPanel.tsx](packages/harness/client-ui/src/views/BrowserTurnDelegationPanel.tsx) | 修改 | 49 |
| [src/views/BrowserTurnProgress.tsx](packages/harness/client-ui/src/views/BrowserTurnProgress.tsx) | 修改 | 49 |
| [src/views/ChatSubmitPanel.tsx](packages/harness/client-ui/src/views/ChatSubmitPanel.tsx) | 修改 | 46、联合 |
| [src/views/McpPanel.tsx](packages/harness/client-ui/src/views/McpPanel.tsx) | 新增 | 48 |
| [src/views/ModelSelectPanel.tsx](packages/harness/client-ui/src/views/ModelSelectPanel.tsx) | 新增 | 46 |
| [src/views/PresetPanel.tsx](packages/harness/client-ui/src/views/PresetPanel.tsx) | 新增 | 46、联合 |
| [src/views/ServiceCatalogPanel.tsx](packages/harness/client-ui/src/views/ServiceCatalogPanel.tsx) | 新增 | 47、48 |
| [src/views/SkillPanel.tsx](packages/harness/client-ui/src/views/SkillPanel.tsx) | 新增 | 47、联合 |
| [src/views/ThreadTurnPanel.tsx](packages/harness/client-ui/src/views/ThreadTurnPanel.tsx) | 修改 | 49 |
| [src/views/useTaskDetail.ts](packages/harness/client-ui/src/views/useTaskDetail.ts) | 新增 | 49 |
| [tests/agent-execution.test.tsx](packages/harness/client-ui/tests/agent-execution.test.tsx) | 新增 | 49 |
| [tests/chat-submit.test.tsx](packages/harness/client-ui/tests/chat-submit.test.tsx) | 修改 | 46、联合 |
| [tests/mcp.test.tsx](packages/harness/client-ui/tests/mcp.test.tsx) | 新增 | 48 |
| [tests/skill.test.tsx](packages/harness/client-ui/tests/skill.test.tsx) | 新增 | 47、联合 |

### packages/harness/core-api（4）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/core-api/README.md) | 修改 | 46、47、48、49 |
| [src/configuration-data.ts](packages/harness/core-api/src/configuration-data.ts) | 修改 | 47、48 |
| [src/ports/persistence.ts](packages/harness/core-api/src/ports/persistence.ts) | 修改 | 49 |
| [src/preset-data.ts](packages/harness/core-api/src/preset-data.ts) | 修改 | 46 |

### packages/harness/core（9）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/core/README.md) | 修改 | 46、47、48、49 |
| [src/access/admission-resolver.ts](packages/harness/core/src/access/admission-resolver.ts) | 修改 | 46 |
| [src/access/caller-access.ts](packages/harness/core/src/access/caller-access.ts) | 修改 | 46、47、48、49 |
| [src/access/service-boundary.ts](packages/harness/core/src/access/service-boundary.ts) | 修改 | 46、47、48、49 |
| [src/create-harness-core.ts](packages/harness/core/src/create-harness-core.ts) | 修改 | 46 |
| [src/runtime/chat-turn.ts](packages/harness/core/src/runtime/chat-turn.ts) | 修改 | 46 |
| [src/runtime/turn-admission.ts](packages/harness/core/src/runtime/turn-admission.ts) | 修改 | 46 |
| [src/runtime/turn-controller.ts](packages/harness/core/src/runtime/turn-controller.ts) | 修改 | 46 |
| [tests/access/caller-access.test.ts](packages/harness/core/tests/access/caller-access.test.ts) | 修改 | 48、49 |

### packages/harness/credentials（1）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/credentials/README.md) | 修改 | 46 |

### packages/harness/fs（2）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/fs/README.md) | 修改 | 47 |
| [src/backends/local-read.ts](packages/harness/fs/src/backends/local-read.ts) | 修改 | 47 |

### packages/harness/mcp（1）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/mcp/README.md) | 修改 | 48 |

### packages/harness/models（1）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/models/README.md) | 修改 | 46 |

### packages/harness/preset（3）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/preset/README.md) | 修改 | 46 |
| [src/registry.ts](packages/harness/preset/src/registry.ts) | 修改 | 46 |
| [src/schema.ts](packages/harness/preset/src/schema.ts) | 修改 | 46 |

### packages/harness/protocol（20）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/protocol/README.md) | 修改 | 46、47、48、49 |
| [package.json](packages/harness/protocol/package.json) | 修改 | 46、47、48、49 |
| [src/app/agent-execution.ts](packages/harness/protocol/src/app/agent-execution.ts) | 新增 | 49 |
| [src/app/chat-turn.ts](packages/harness/protocol/src/app/chat-turn.ts) | 修改 | 46 |
| [src/app/mcp.ts](packages/harness/protocol/src/app/mcp.ts) | 新增 | 48 |
| [src/app/methods.ts](packages/harness/protocol/src/app/methods.ts) | 修改 | 46、47、48、49 |
| [src/app/preset.ts](packages/harness/protocol/src/app/preset.ts) | 新增 | 46 |
| [src/app/schema.ts](packages/harness/protocol/src/app/schema.ts) | 修改 | 46、47、48、49 |
| [src/app/service-catalog.ts](packages/harness/protocol/src/app/service-catalog.ts) | 新增 | 47 |
| [src/app/skill.ts](packages/harness/protocol/src/app/skill.ts) | 新增 | 47 |
| [tests/app/agent-execution.test.ts](packages/harness/protocol/tests/app/agent-execution.test.ts) | 新增 | 49 |
| [tests/app/fixtures/agent-execution.ts](packages/harness/protocol/tests/app/fixtures/agent-execution.ts) | 新增 | 49 |
| [tests/app/fixtures/mcp.ts](packages/harness/protocol/tests/app/fixtures/mcp.ts) | 新增 | 48 |
| [tests/app/fixtures/preset.ts](packages/harness/protocol/tests/app/fixtures/preset.ts) | 新增 | 46 |
| [tests/app/fixtures/skill.ts](packages/harness/protocol/tests/app/fixtures/skill.ts) | 新增 | 47 |
| [tests/app/mcp.test.ts](packages/harness/protocol/tests/app/mcp.test.ts) | 新增 | 48 |
| [tests/app/methods.test.ts](packages/harness/protocol/tests/app/methods.test.ts) | 修改 | 46、47、48、49 |
| [tests/app/preset.test.ts](packages/harness/protocol/tests/app/preset.test.ts) | 新增 | 46 |
| [tests/app/schema.test.ts](packages/harness/protocol/tests/app/schema.test.ts) | 修改 | 46、47、48、49 |
| [tests/app/skill.test.ts](packages/harness/protocol/tests/app/skill.test.ts) | 新增 | 47 |

### packages/harness/skill（3）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/skill/README.md) | 修改 | 47 |
| [src/loaders/local.ts](packages/harness/skill/src/loaders/local.ts) | 修改 | 47 |
| [src/registry.ts](packages/harness/skill/src/registry.ts) | 修改 | 47 |

### packages/harness/storage（31）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/storage/README.md) | 修改 | 46、47、48、49、联合 |
| [src/api.ts](packages/harness/storage/src/api.ts) | 修改 | 49 |
| [src/sqlite/access-scope.ts](packages/harness/storage/src/sqlite/access-scope.ts) | 修改 | 49 |
| [src/sqlite/repositories/admission-repository.ts](packages/harness/storage/src/sqlite/repositories/admission-repository.ts) | 修改 | 49 |
| [tests/acceptance/sidebar-agent-execution.ts](packages/harness/storage/tests/acceptance/sidebar-agent-execution.ts) | 新增 | 49、联合 |
| [tests/acceptance/sidebar-chat-submit.ts](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts) | 修改 | 46、联合 |
| [tests/acceptance/sidebar-mcp.ts](packages/harness/storage/tests/acceptance/sidebar-mcp.ts) | 新增 | 48、联合 |
| [tests/acceptance/sidebar-progress.ts](packages/harness/storage/tests/acceptance/sidebar-progress.ts) | 修改 | 47、49、联合 |
| [tests/acceptance/sidebar-service-catalog.ts](packages/harness/storage/tests/acceptance/sidebar-service-catalog.ts) | 新增 | 47、联合 |
| [tests/acceptance/sidebar-skill.ts](packages/harness/storage/tests/acceptance/sidebar-skill.ts) | 新增 | 47、48 |
| [tests/acceptance/sidebar-thread-approval.ts](packages/harness/storage/tests/acceptance/sidebar-thread-approval.ts) | 修改 | 49 |
| [tests/acceptance/sidebar-thread-delegation.ts](packages/harness/storage/tests/acceptance/sidebar-thread-delegation.ts) | 修改 | 49 |
| [tests/acceptance/verify-chromium-native-ipc.ts](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) | 修改 | 46、47、48、49、联合 |
| [tests/acceptance/verify-host.ts](packages/harness/storage/tests/acceptance/verify-host.ts) | 修改 | 联合 |
| [tests/acceptance/verify-loopback-release.ts](packages/harness/storage/tests/acceptance/verify-loopback-release.ts) | 新增 | 联合 |
| [tests/acceptance/verify-native-host-product.ts](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) | 修改 | 46、47、48、49、联合 |
| [tests/fixtures/agent-execution.ts](packages/harness/storage/tests/fixtures/agent-execution.ts) | 新增 | 49 |
| [tests/fixtures/native-chat-provider.ts](packages/harness/storage/tests/fixtures/native-chat-provider.ts) | 修改 | 46、联合 |
| [tests/fixtures/native-expert-host.ts](packages/harness/storage/tests/fixtures/native-expert-host.ts) | 修改 | 47 |
| [tests/fixtures/native-mcp.ts](packages/harness/storage/tests/fixtures/native-mcp.ts) | 新增 | 48 |
| [tests/fixtures/native-skills.ts](packages/harness/storage/tests/fixtures/native-skills.ts) | 新增 | 47、联合 |
| [tests/fixtures/outbound-mcp.ts](packages/harness/storage/tests/fixtures/outbound-mcp.ts) | 修改 | 48 |
| [tests/integration/acp-driver-sqlite.test.ts](packages/harness/storage/tests/integration/acp-driver-sqlite.test.ts) | 修改 | 49 |
| [tests/integration/delegate-agent-sqlite.test.ts](packages/harness/storage/tests/integration/delegate-agent-sqlite.test.ts) | 修改 | 49 |
| [tests/integration/mcp-client-sqlite.test.ts](packages/harness/storage/tests/integration/mcp-client-sqlite.test.ts) | 修改 | 48 |
| [tests/integration/native-agent-execution-sqlite.test.ts](packages/harness/storage/tests/integration/native-agent-execution-sqlite.test.ts) | 新增 | 49 |
| [tests/integration/native-chat-turn-sqlite.test.ts](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) | 修改 | 46 |
| [tests/integration/native-mcp-sqlite.test.ts](packages/harness/storage/tests/integration/native-mcp-sqlite.test.ts) | 新增 | 48 |
| [tests/integration/native-skill-sqlite.test.ts](packages/harness/storage/tests/integration/native-skill-sqlite.test.ts) | 新增 | 47、联合 |
| [tests/integration/native-thread-turn-read-sqlite.test.ts](packages/harness/storage/tests/integration/native-thread-turn-read-sqlite.test.ts) | 修改 | 49 |
| [tests/integration/skill-catalog-sqlite.test.ts](packages/harness/storage/tests/integration/skill-catalog-sqlite.test.ts) | 修改 | 47 |

### vendor/deepseek-harness（2）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](vendor/deepseek-harness/README.md) | 修改 | 46、47、48、49、联合 |
| [UPSTREAM.json](vendor/deepseek-harness/UPSTREAM.json) | 修改 | 46、47、48、49、联合 |
