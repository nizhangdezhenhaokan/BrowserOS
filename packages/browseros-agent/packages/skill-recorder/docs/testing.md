<!-- 统一说明测试目录、执行入口和新增测试的约定，避免测试散落在业务源码中。 -->
# 自动化测试

项目自有的自动化测试统一存放在项目根目录下的 `tests/`，按照被测源码在项目中的目录结构分类。业务实现仍保留在原来的源码目录中，本说明统一存放在 `docs/`。

```text
tests/
├── common/                  # 公共类型、校验规则和纯逻辑
├── electron/                # 桌面进程、录制、文件管理等功能
│   ├── ai/                  # 模型配置、协议适配、工具循环和业务迁移
│   │   └── providers/       # 模型接口适配器
│   ├── architectures/       # 目标架构及能力目录
│   ├── frames/              # 截图提取
│   ├── recorder/            # 录制生命周期与持久化
│   ├── sensitive/           # OCR、敏感信息扫描与遮蔽
│   ├── skillbuilder/        # 通用技能规划、预览与导出
│   └── terminal/            # 终端协议与输出记录
├── evals/                   # 评估加载器与业务模块的导入兼容性
├── scripts/                 # 开发启动、依赖管理与许可证工具测试
└── src/                     # 界面状态和显示逻辑
```

在项目根目录执行：

```powershell
# 运行全部 TypeScript 和 JavaScript 自动化测试
npm test

# 仅运行公共 AI 接入与相关业务测试
npm run test:ai

# 仅运行许可合规测试
npm run compliance:test

```

`npm test` 按通配符自动发现 `tests/` 内的 `*.test.ts` 和 `*.test.mjs`，新增测试后不需要修改文件列表。根目录的 `tsconfig.json` 同时检查源码和 TypeScript 测试。

例如，`electron/sessions.ts` 对应 `tests/electron/sessions.test.ts`。测试通过相对路径导入真实实现；引用文件或资源时，要以测试当前目录计算路径，不能假定测试与实现位于同一文件夹。

普通自动化测试使用模拟数据、临时目录及本地模拟服务，不使用真实模型密钥。`electron/ai/analysis-fixture.ts` 仍供业务测试生成合成录制。`evals/` 保存评估场景、运行器和共用加载辅助；模型评测需要浏览器配置 IPC 通道，当前独立终端启动器尚未接通。独立的真实模型验证脚本已移除，真实功能验收通过浏览器入口进行。

需要保存命令输出时，统一写入项目的 `log/` 目录，例如：

```powershell
New-Item -ItemType Directory -Path .\log -Force | Out-Null
npm test *> .\log\tests.log
```
