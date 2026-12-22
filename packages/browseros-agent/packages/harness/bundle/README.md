# Harness Base Bundle

## 可信插件目录与 Host 启停

[可选清单](src/optional-plugins.ts)声明 `browseros.page-outline` 版本 1，要求已有 Browser 服务。只给装配提供随包声明，不接受用户路径、命令或动态导入。必装 Core 与原摘要工具不在启停范围。

`@browseros/harness-bundle/base` 导出冻结的 `baseBundle`，记录现阶段必装的 `harness-core` 及其固定配置。Boot 读取同一份声明定义插件入口并建立实例，使用本次 `hostEpoch` 绑定 scope。Core 工厂持有 SQLite，Cordis 运行时管理实例和注册的生命周期。 [Base 声明](src/base.ts) · [Boot 接线](../boot/src/plugin-bootstrap.ts)

验收用工具和 Turn 观察者由 Cordis Windows 测试入口显式提供。静态 Windows 入口经 `createStaticHostLifecycle()` 直接装配 Core。构建元数据核对 Cordis exe 实际写入 Base 与两类注册入口，静态 exe 的 Cordis 模块数为零。 [编译入口](../storage/tests/acceptance/host-cordis.ts) · [产物验证](../storage/tests/acceptance/verify-host-graph.ts)

## 来源与适配

- DeepSeek Harness `47f943859b` 的 Base Bundle 通过 manifest 指向 `cordis.patch.yml`。`loadProfile()` 从安装目录或 Profile 解析 patch，`boot()` 等待服务激活并以根 Fiber 回滚失败。这里采用固定 TypeScript 声明，由现有静态加载器校验并挂载，直接复用仓库中已 vendored 的 Context、Fiber 与 effect。DeepSeek 的 YAML overlay、包解析和 HMR 依赖其 CLI/Profile 契约。 [Base Bundle](../../../../../../deepseek-harness/packages/bundle/base/package.json#L36) · [Profile 解析](../../../../../../deepseek-harness/packages/boot/app-boot/src/profile.ts#L371) · [启动与回滚](../../../../../../deepseek-harness/packages/boot/app-boot/src/index.ts#L757) · [框架来源](../cordis/README.md#复用依据)
- Codex `67f0994b53` 的 loader 按确定顺序消费启用项，独立进程夹具从实际二进制读取监听地址。加载实现依赖 Rust 的安装清单和 `PluginStore`，进程夹具依赖 Tokio。本模块沿用已有有序挂载与 Windows 独立进程验证器。 [加载顺序](../../../../../../codex/codex-rs/core-plugins/src/loader.rs#L174) · [进程夹具](../../../../../../codex/codex-rs/app-server/tests/common/local_websocket_exec_server.rs#L27)

## 变更记录

- 2026-12-22 PR-16 第五十三片 新增只读随包可选项，保留静态核心装配。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-11-29 接入首个可信 Base 声明。Windows 双装配通过审批、工具派发、Turn 提交后观察、插件注册撤销和 SQLite 写入资格交接。 [实测记录](../../../GensideAI_Native_Harness_Implementation_V1.md#cordis-ready-gate)
