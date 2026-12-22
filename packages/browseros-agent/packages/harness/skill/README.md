# Harness Skill

Host 以 `createSkillCatalog({ hostEpoch, profiles, isAllowed })` 声明 Profile、技能根和当前授权。调用 `refresh(profileId, signal)` 枚举每个根的直属小写技能 ID 目录，解析其中的 `SKILL.md`。用户目录优先于随包目录，同类根按宿主声明顺序确定优先级。文件夹 ID 与 Markdown 中的显示名称分开。刷新成功后一次发布整个 Profile 的快照，失败、取消或超限保留上一版。目录未变化时返回原版本。 [注册表](src/registry.ts) · [本地发现](src/loaders/local.ts)

每个 Host 最多登记 128 个 Profile，每个 Profile 最多 8 个根、32 个目录条目。每个根最多枚举 256 个直属条目。文件默认上限 16 KiB，可配置至 64 KiB。刷新调用方持有自己的取消信号并等待原任务退出。空目录可发布。普通子目录缺少 `SKILL.md` 时跳过，格式错误或读取失败使整次刷新失败。目录链接不会作为直属技能候选。读取沿用文件后端的 `trusted-local` 边界，按真实路径限制在原根内，复用已打开文件的身份、版本、UTF-8 和退出检查。 [文件边界](../fs/README.md)

接纳保存 `catalogRevision` 和每项 `skillId`、`revision`、`digest`。原文摘要覆盖原 UTF-8 内容，版本还绑定实际文件身份。模型只看到限长摘要。带 `disable-model-invocation` 的技能从模型目录和加载路径排除。 [接纳契约](../core-api/src/configuration.ts) · [摘要贡献](src/prompts/catalog.ts)

`load_skill` 使用已接纳的精确资源引用，走统一的 ToolRegistry、Policy、SQLite 核销和 Executor。第一次实际打开文件前核对原路径与版本，读取中核对当前主体授权和活跃 owner，正文交付前再次复核。换版、换文件、撤权、取消或工具输出超限时，工具按原调用结算。成功把版本引用写入私有结构化结果，并把有界正文作为工具反馈交给模型。公开事件使用原工具投影。 [只读工具](src/tools/load-skill.ts) · [Boot 装配](../boot/README.md#技能目录与接纳)

## 源码复用

- DeepSeek Harness `47f943859b`。提取逐行 frontmatter 边界、显式布尔字段、摘要限长及确定性候选去重。适配本地受信任根、原文件身份、Profile 当前授权和 Turn 固定版本。上游 Cordis 服务、默认根、watcher 和 pre-step Session 消息由已有 Host 接纳、Context 与 Executor 接线承担本切片所需职责。 [来源、哈希与测试映射](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `67f0994b53`。参考发现容量、策略过滤后的不可变步骤快照、原 package/resource 和执行环境关联。上游依赖 Rust `serde_yaml`、Executor 文件系统及扩展工具 API。本地使用 TypeScript 和 Bun 文件边界，并把固定点提前到 Turn 接纳。 [有界发现](../../../../../../codex/codex-rs/ext/skills/src/loader/discovery.rs#L54) · [固定快照](../../../../../../codex/codex-rs/ext/skills/src/step_state.rs#L14) · [读取路由](../../../../../../codex/codex-rs/ext/skills/src/tools/read.rs#L128)

目录摘要的规范化与限长由 Context 数据模块提供，A2A 专家目录使用同一实现。 [摘要函数](../context/src/data.ts)

## 原生技能查看与原文件授权

`createSkillCatalog` 的 `include` 在读取前过滤非授权 ID。仅指定 `canInspect` 时允许 `viewer` 模式，仍检查原文件版本和读取中授权。模型默认路径继续核验 `modelInvocable`、`isAllowed` 和原执行，用户查看不会扩展模型能力。

## 验证与变更

- 2026-12-21 PR-16 第四十七片 分开查看与模型加载。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-11-30 新增技能目录、接纳绑定和只读加载。单测覆盖 CRLF、Profile/主体隔离、同内容替换、非法更新、根外链接、超限及取消。静态与 Cordis 各使用正式 Client 检查已提交接纳、实际文件句柄和工具结算。后续切片包括公开目录 RPC、自动刷新、管理写入、辅助资源和脚本。 [目录单测](tests/skill-catalog.test.ts) · [双装配验收](../storage/tests/integration/skill-catalog-sqlite.test.ts)

- 2026-11-30 共享目录摘要函数，并为旧 Server 的严格类型检查显式返回未命中。
