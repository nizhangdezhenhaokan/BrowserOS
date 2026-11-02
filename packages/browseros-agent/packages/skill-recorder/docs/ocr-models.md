# 随项目分发的离线 OCR 语言数据

语言数据目录 `electron/assets/tessdata/` 必须随技能记录器子模块一起分发，运行时直接加载，首次使用不下载、不复制到用户模型缓存。

| 文件 | 用途 | 字节数 | SHA-256 |
| --- | --- | --- | --- |
| `eng.traineddata` | 英语 | 4113088 | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |
| `chi_sim.traineddata` | 简体中文 | 2469156 | `a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730` |

两份语言数据合计 6582244 字节，约 6.28 MiB。来源为 `tesseract-ocr/tessdata_fast`，固定提交 `65727574dfcd264acbb0c3e07860e4e9e9b22185`，使用 Apache-2.0 许可证，全文见 [语言数据许可证](../electron/assets/tessdata/LICENSE.txt)。

`npm run build` 会将语言数据及许可证复制到 `dist-electron/assets/tessdata/`，说明文档保留在 `docs/`。构建文件从同级 `assets/tessdata/` 加载，改变启动时的工作目录不会改变模型位置。

整合到 AI 浏览器时，保留运行模块与 `assets/tessdata/` 的相对位置，也可以给 `SensitiveModelManager` 显式传入 `modelDirectory`，或将 `SKILL_RECORDER_OCR_DATA_DIR` 设置为语言文件所在目录的绝对路径。该目录只读即可；高级保护开关继续保存到用户数据目录。

Tesseract 的 Node 工作脚本、WASM 引擎以及 Sharp 仍来自项目依赖，离线部署必须一并分发与目标平台匹配的依赖。这里内置 OCR 数据只解决本地文字识别与脱敏；AI 分析仍需能访问配置的模型服务。
