# Harness Preset

Host 调用 `createPresetRegistry(hostEpoch)`，以 `publish(profileId, publication)` 原子发布某个 Profile 的当前 Agent 与可保留版本。静态和 Cordis 通过 Boot 共用该目录。 [装配](../boot/README.md#preset-与-agent-定义)

| 发布字段 | 用途 |
| --- | --- |
| `revision` | Profile 的递增发布序号。同序号同内容重放幂等 |
| `agents` | 每个 Agent 当前的 Preset 和静态定义，供新 Thread 和新 Turn 选择 |
| `defaultRootAgentId` | 省略 `thread/create.agentDefinitionId` 时使用的显式根定义。设为 `null` 可禁用省略选择 |
| `retained` | 上一批中的精确 Preset 引用，供已接纳 Turn 继续消费 |

发布时校验全部数据与既有版本。失败保留上一批及其生命周期。当前版本和保留版本都从同一个 Profile 查找。换版时在 `retained` 中列出仍可执行的原版本。省略的原版本同步失效，该 Host 中无法再次发布同一 Preset 身份及版本。已发布的 Agent 身份及版本也不能换内容。目录在 Host 内存中持有，SQLite 持久化每轮绑定的引用。 [发布与版本校验](src/registry.ts)

随包提供 Orchestrator 和 Browser 定义。公开创建仅能解析根定义。已有内部委派入口使用父 Turn 原接纳的版本核对目标，并通过现有父子事务接纳 Browser。定义中的工具名称和预算是上限。精确模型沿用 Host 的模型目录和主体策略。Native Loop 在所有工具贡献完成后用同一次筛选固定模型描述和精确派发引用。 [Orchestrator](src/agents/orchestrator.ts) · [Browser](src/agents/browser.ts) · [执行接线](../boot/src/factories/preset.ts)

Host 也可发布 ACP 根定义及该 Preset 的精确 `acp` 引用。外部 Agent 管理自己的模型、指令和工具，首片 ACP 根定义的本地工具与委派目标列表为空。接纳保存当前精确版本，执行时再次检查原 Profile 及版本有效期。 [Schema](src/schema.ts) · [ACP 驱动](../acp/README.md)

## 源码复用

- DeepSeek Harness `47f943859b`。直接提取无依赖的 `PRESET_ID`，由 core-api 与纯数据发布共用。适配 `resolve()` 的显式及默认查找。参考 `ensureStanding()` 的换代回归，改由按 Profile 原子发布和固定 Turn 引用控制版本。上游 `discovery.ts`、`metadata.ts` 与 `mount.ts` 的文件发现、YAML、Cordis 子树与本片的随包静态定义和 Boot 所有权不同。 [来源与 SHA-256](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `67f0994b53` 的 `apply_role_to_config()` 和 `apply_role_cannot_expand_parent_authority()` 用于核对字段白名单和收紧权限的行为。Rust TOML 和 `ConfigLayerStack` 依赖其配置所有权。本地复用 Profile 策略、模型目录、Context、工具注册及共享预算。 [来源与测试映射](../../../vendor/deepseek-harness/UPSTREAM.json)

## 普通原生对话的模型与预设

`alternatives` 允许最多七项同一根 Agent 的显式模型变体，不得更换指令、工具或预算。`current` 仅返回新接纳可选项，`select` 保持默认语义，`exact` 可解析尚未撤销的保留版本。

## 变更记录

- 2026-12-21 PR-16 第四十六片 区分当前显式候选、隐式默认与保留版本。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-02 接入 PR-11 首片。双装配覆盖正式 Client 根执行、可信 Browser 子接纳、换版、撤销前零物理请求及工具派发、SQLite 原绑定与实际 SSE 请求。产品 `delegate_agent`、Browser 实例与资源租约、ACP 驱动属于后续切片。 [目录测试](tests/registry.test.ts) · [联调](../storage/tests/integration/preset-sqlite.test.ts) · [Windows 验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-03 接入精确 ACP Preset 选择。旧版本撤回后原已接纳 Turn 零启动。 [ACP 双装配](../storage/tests/integration/acp-driver-sqlite.test.ts)
