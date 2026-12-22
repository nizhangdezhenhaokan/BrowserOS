# Harness Cordis

## 可信插件目录与 Host 启停

[可选插件适配](../boot/src/plugins/optional-tool.ts)只为已声明插件建立单独 Fiber，复用 `startPluginRuntime`、`registerPluginTool`、同一工具注册表及 Hook 退出保护。停止由本次实例持有的释放句柄执行。重复启用使用新 owner 和作用域，必装插件保持运行。

本包提供 Cordis 静态插件运行时。Boot 传入可信静态插件表、实例配置及可选的同一份 ToolRegistry，插件通过 Cordis 声明服务依赖、注册工具及监听器，并把异步清理交给所属 Fiber。PR-07 的模块级 POC 已接入 Boot 的 Core 插件与双装配验收。[Boot 接线](../boot/README.md#cordis-装配与实例所有权) · [实施方案](../../../GensideAI_Native_Harness_Implementation_V1.md)

## 源码与接口

| 文件 | 已实现行为 |
| --- | --- |
| src/services/tool-registry-service.ts | 提供 TOOL_REGISTRY_SERVICE、provideToolRegistry() 和 getToolRegistry()，保留原注册表实例，读取时使用 Cordis 依赖检查。 |
| src/loader/static-plugins.ts | defineStaticPlugin() 绑定 Schema 与插件入参。启动前校验整批目录、实例 owner、scope 和配置，未知 ID、重复 ID/owner 及配置异常明确失败。 |
| src/bindings/tool-registration.ts | registerPluginTool() 使用装配方指定的 owner/scope 注册工具，并把原注册句柄的 dispose() 交给 Cordis effect。 |
| src/services/hook-registry-service.ts | 发布和读取 Core 原 HookRegistry，使用 Cordis 的依赖检查。 |
| src/bindings/hook-registration.ts | registerPluginHook() 固定实例 owner/scope，把异步撤销交给所属 Fiber。 |
| src/plugin-manager/plugin-runtime.ts | startPluginRuntime() 按配置顺序挂载并检查依赖就绪，返回 unload(ownerId) 和 close()。失败按逆序回收，关闭和重复卸载共用原清理任务。 |
| tests/fixtures/probe-plugins.ts | 源码测试和编译产物共用正常、失败、隔离及异步释放探针。 |
| tests/plugin-runtime.test.ts | 验证注册、依赖、作用域、回滚、并发关闭和清理异常。 |
| tests/acceptance/compiled-poc.ts | Windows 可执行产物的断言入口，具备进程级验收超时。 |

包通过与源码对应的窄子路径导出。插件业务配置由定义中的同步 schema.parse(raw) 校验，Schema 返回值作为插件的配置。静态入口表及 Schema 由可信装配方提供。实例的 ownerId 在一次运行时内唯一，scopeId 表示注册可见范围，二者组成的归属对象在执行前冻结。

## 调用示例

~~~ts
import { defineStaticPlugin } from '@browseros/harness-cordis/loader/static-plugins'
import { startPluginRuntime } from '@browseros/harness-cordis/plugin-manager/plugin-runtime'
import { registerPluginTool } from '@browseros/harness-cordis/bindings/tool-registration'
import { TOOL_REGISTRY_SERVICE } from '@browseros/harness-cordis/services/tool-registry-service'

const counter = defineStaticPlugin({
  id: 'counter',
  inject: [TOOL_REGISTRY_SERVICE],
  schema: {
    parse(raw: unknown) {
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw))
        throw new Error('计数必须是安全整数')
      return raw
    },
  },
  apply(ctx, value, owner) {
    registerPluginTool(ctx, owner, {
      toolName: 'counter',
      revision: 'v1',
      namespace: 'demo',
      schemaVersion: 1,
      description: '读取已配置的计数',
      inputSchema: { type: 'object' },
      outputSchema: { type: 'integer' },
      effects: ['read'],
      requiredCapabilities: [],
      timeoutMs: 1000,
      concurrencyKey: null,
      idempotency: 'none',
    }, {
      execute: async () => ({
        value,
        modelContent: [],
        artifactIds: [],
        delegation: null,
        effects: { coverage: 'complete', resources: [] },
      }),
    })
  },
})

// toolRegistry 为 Boot 已持有的注册表，提供者在消费者之前挂载。
const runtime = await startPluginRuntime({
  toolRegistry,
  catalog: [counter],
  plugins: [{ id: 'counter', ownerId: 'demo', scopeId: 'demo-tools', config: 1 }],
})
await runtime.unload('demo')
await runtime.close()
~~~

## 生命周期与作用域

scopedServices 可列出需要按 scopeId 隔离的业务服务名。同一 scope 共用 Cordis isolate 标签，不同 scope 独立解析。其余服务在 Host 中共享，ToolRegistry 保持单实例，工具查找继续使用 Core 的 scope 和注册身份核对。

插件通过 ctx.on()、ctx.provide() 和 ctx.effect() 登记资源。宿主在调用卸载或关闭前负责停止新任务接纳，并等待使用这些插件的执行排空。Core 的权限、审批和在途执行生命周期由原服务管理。

`toolRegistry` 可省略，适用于无工具服务的 Core 装配；省略时依赖 `TOOL_REGISTRY_SERVICE` 的插件会按缺失依赖失败。Boot 的 `createPluginBootstrap()` 把同一 Core 服务发布给消费者，并在 Core 排空之后调用本运行时的 `close()`。正常关闭时工具注册保持到原执行退出，随后释放插件，SQLite 最后关闭。

配置 `hookRegistry` 时，运行时提供共享 `HOOK_REGISTRY_SERVICE`，禁止用 scopedServices 隔离该服务。Hook 插件经 `registerPluginHook(ctx, owner, definition, handler)` 注册，Profile、能力、优先级与超时由定义显式指定。Hook 仍在 Core 原 Executor 管线执行。`unload(ownerId)` 在调用 Fiber.dispose 前先调用 Registry 的 `retireOwner()`：撤销该 owner 的新快照可见性、暂停新 Hook 接纳，并等待全部已固定集合及原任务退出，覆盖依赖消费者连带卸载。原注册 disposer 保持幂等。全局 Host 关闭还会先排空 Core 与独立观察者。[接线方式](../boot/README.md#工具-hook-接线)

缺失必需依赖会使启动失败，已取得的工具、监听器和 effect 随回滚释放。后续插件引起前序依赖失效时，发布运行时前的再次核对也会拒绝启动。正常释放等待异步 disposer 完成，重复关闭复用同一 Promise。

固定 Cordis 版本把清理异常发往 logger。本模块捕获 Fiber 处于 UNLOADING 时的错误日志，保留首个失败并使卸载或关闭拒绝，其他实例继续完成清理。首次失败会保留在后续关闭结果中。调用方可以设置自己的等待期限，实际清理仍由原任务持有。

## 复用依据

- Core 的 ToolRegistry.register() 完成定义校验、同 scope 名称冲突检查、注册身份分配和精确撤销，本模块直接调用这些接口。[原注册表](../core/src/tools/tool-registry.ts)
- DeepSeek 固定提交 47f943859bef60e4160492346772ded9b24f765a 的 Cordis 4.0.1 与 Cosmokit 1.8.2 作为运行代码接入。Context、Fiber、Registry 和服务解析直接来自这份源码，15 个 TS 文件逐文件核对一致。配套类型声明从固定源码生成，许可证与来源链随包保存。[来源与生成命令](../../../vendor/deepseek-harness/README.md)
- 已查阅本地 Codex 的 codex-rs/core/src/tools/registry.rs 和 codex-rs/core-plugins/src/loader.rs。其 Rust 运行对象及市场插件加载与本项目的 TypeScript 静态入口表边界不同，本次采用其明确注册身份与可信加载边界作为行为对照。

## 验证

在 packages/browseros-agent 下运行以下命令。

~~~powershell
bun run --filter '@browseros/harness-cordis' typecheck
bun test packages/harness/cordis/tests
bun run test:harness:cordis:windows
bun run test:harness
~~~

Windows 命令先以 bun-windows-x64 编译，再运行 dist/harness-cordis/cordis-poc.exe。产物验证依赖注入、工具与服务作用域、必需依赖缺失、正常释放、异步失败回滚和相同注册表重新启动。

2026-11-27 验证结果为 10 项 Cordis 回归通过，根 Harness 共 3,333 项测试通过，10 个 Harness 包类型检查通过。Windows 编译产物从临时目录启动并以退出码 0 结束。受影响套件验证共 17 项通过。

2026-11-28 Boot 接线后，根 Harness 为 3,372 项通过，10 个包类型检查通过。`bun run test:harness:composition:windows` 验证真实 Core 与 SQLite 的独立 Host，两种装配均握手、查询、释放端口和写入资格并以退出码 0 结束。

同日 Hook 桥接后，Cordis 模块为 13 项通过，根 Harness 为 3,391 项通过，10 个包类型检查通过。新增实际 Fiber 用例验证 Hook owner 和其依赖服务的卸载均等待原快照释放；Boot 双装配用例验证真实 Executor、授权、审批、SQLite 和原 Hook 任务排空。

## 变更记录

- 2026-12-22 PR-16 第五十三片 验证可选 Fiber 激活、发布失败回收、在途退出和重新注册。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-11-29 独立 Cordis Host 使用可信 Base，并通过现有 Tool/Hook 绑定注册验收贡献。进程关闭时核对工具从原 Registry 消失、同一 Hook 注册键可重新登记。 [编译产物行为](../storage/tests/acceptance/host-cordis.ts) · [Base 声明](../bundle/README.md)
- 2026-11-28 新增 Hook 服务和注册桥接，沿用 Core Registry 的类型、顺序与错误语义。新增 3 项实际 Fiber 验证，覆盖原 Turn 持有时的单独卸载、服务依赖连带卸载及启动失败后同范围重新注册。

- 2026-11-28 `toolRegistry` 改为按实际工具消费者提供，支持 Boot 的 Core 服务插件。新增真实 Core/SQLite/WS 的双装配回归与 Windows 编译 Host 验收，详见 Boot 验证记录。

- 2026-11-27 实现首批七个文件，固定框架源码及工作区解析，接入 Harness 根测试和受影响套件。Windows x64、Bun 1.4.2 下源码测试和编译产物验收通过，产物从临时目录运行的退出码为 0。CoreReady 剩余核对项和 PR-08 的产品 Boot 接线继续由实施方案登记。
