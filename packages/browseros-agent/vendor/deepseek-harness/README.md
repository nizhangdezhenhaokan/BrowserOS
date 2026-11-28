# Harness 使用的 DeepSeek Cordis

框架源码固定到 DeepSeek Harness 提交 `47f943859bef60e4160492346772ded9b24f765a`。保留两个包的 `src/`、各自的 MIT 许可证，以及 DeepSeek 项目的 MIT 许可证。框架原始提交和 DeepSeek 对生命周期、配置、错误处理的补丁记录随源码保存。[DeepSeek 固定提交](https://github.com/deepseek-ai/deepseek-harness/tree/47f943859bef60e4160492346772ded9b24f765a/vendor) · [上游修改记录](vendor/README.md)

| 包 | 固定提交中的版本 | Harness 消费方式 |
| --- | --- | --- |
| `@deepseek-ai/cordis` | 4.0.1 | 通过包根入口加载 Bun TypeScript 源码，提供 Context、依赖注入、插件与资源释放。 |
| `@deepseek-ai/cosmokit` | 1.8.2 | Cordis 的工具函数和类型依赖，通过同一工作区解析。 |
| `@standard-schema/spec` | 1.1.0 | Cordis 配置校验使用的类型，版本与完整性由根 `bun.lock` 固定。 |

本地包清单使用私有 workspace，根导出分别指向运行源码和配套声明。POC 只加载静态入口表中的插件。源码导入闭包包括 Cordis、Cosmokit 和上述类型包，完整发布包的 CLI 与可选 Loader 等入口在此无需装配。

## 更新与核对

升级时先核对固定提交和上游修改记录，再从同一提交复制两个包的 `src/`、许可证及修改记录。运行 `bun install` 更新工作区链接及锁文件。Bun 直接从源码编译，Harness 的严格 TypeScript 工程读配套的 `types/*.d.ts`。声明从这份源码生成，使用仓库锁定的 TypeScript 版本。输入类型依赖要求先生成 Cosmokit。以下 PowerShell 命令在 `packages/browseros-agent` 下运行。

```powershell
foreach ($part in @('cosmokit', 'cordis')) {
  $pkgDir = "vendor/deepseek-harness/vendor/$part"
  bun x --no-install tsc --ignoreConfig --target es2024 --module esnext --moduleResolution bundler --types node --declaration --emitDeclarationOnly --allowImportingTsExtensions --skipLibCheck --strictNullChecks --noImplicitAny false --noImplicitThis false --strictFunctionTypes false --noUncheckedIndexedAccess false --exactOptionalPropertyTypes false --rootDir "$pkgDir/src" --outDir "$pkgDir/types" "$pkgDir/src/index.ts"
  if ($LASTEXITCODE -ne 0) { throw "生成 $part 声明失败" }
}
```

提交前核对生成的声明、运行 Harness 类型检查和 Cordis 的源码与 Windows 编译验收。包更新时同步查验已删除的上游源码及其对应的声明。
