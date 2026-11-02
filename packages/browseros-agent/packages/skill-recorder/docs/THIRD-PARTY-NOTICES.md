<a id="third-party-notices"></a>
# 第三方通知

Skill Recorder 根据 MIT 许可证获得许可（请参阅 [`LICENSE`](../LICENSE)）。

打包/分布式版本包括受其自己的许可条款管辖的第三方组件。该文件总结了值得注意的内容。每个受支持的发布命令都会在 `resources/compliance/` 下生成一个完整的、特定于平台的合规性捆绑包，其中包含完整的软件包许可证文本、本机通知、copyleft 许可证文本、相应的源代码和重新链接说明。 Electron 的确切通知保留在 `resources/compliance/electron/` 下；保存 Electron 根通知文件的平台也带有这些副本。

依赖关系树在其他方面是宽松的（MIT、ISC、Apache-2.0、BSD、Artistic-2.0、BlueOak-1.0.0），并且与在 MIT 下分发此应用程序兼容。这些组件仍保留其自己的条款；生成的 `THIRD-PARTY-LICENSES.txt` 保留其许可证和归属文本。

<a id="optional-downloaded-model"></a>
## 内置离线模型

<a id="tesseract-english-language-data--tessdata_fastengtraineddata"></a>
### Tesseract 中英文语言数据 — `tessdata_fast/eng.traineddata` 与 `chi_sim.traineddata`
- 高级保护使用随项目分发的英语及简体中文语言数据，源码位于 `electron/assets/tessdata/`，构建后位于 `dist-electron/assets/tessdata/`；运行时不联网获取模型。上游来源为 [`tesseract-ocr/tessdata_fast`](https://github.com/tesseract-ocr/tessdata_fast)。
- 两个文件均固定到提交 [`65727574dfcd264acbb0c3e07860e4e9e9b22185`](https://github.com/tesseract-ocr/tessdata_fast/tree/65727574dfcd264acbb0c3e07860e4e9e9b22185)，并分别校验 SHA-256：
  - `eng.traineddata`：`7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2`。
  - `chi_sim.traineddata`：`a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730`。
- 语言数据为 Apache-2.0，完整许可证随模型保存在同目录 `LICENSE.txt`。宿主分发时须一并保留语言文件、许可证和来源说明。

<a id="bundled-runtime-components"></a>
## 捆绑运行时组件

<a id="electron--chromium-media-codecs"></a>
### Electron / Chromium 媒体编解码器
- 许可证：Electron 是 **MIT**。其 Chromium 运行时包括 `ffmpeg.dll`（其他平台上为 `libffmpeg.dylib` / `libffmpeg.so`），这是一个动态加载的编解码器库，其捆绑通知将 FFmpeg 标识为 **LGPL-2.1-or-later**。 GPL 部分需要显式的非默认 FFmpeg 构建配置。
- Electron 的 `LICENSE.electron.txt` 和 `LICENSES.chromium.html` 保留在每个打包的应用程序中。 Chromium 的通知文件因平台而异，因此针对每个发布目标单独进行审核。
- 当前固定的源是 Electron [`v43.1.1`](https://github.com/electron/electron/tree/v43.1.1)、Chromium [`150.0.7871.114`](https://chromium.googlesource.com/chromium/src/+/150.0.7871.114) 和 Chromium FFmpeg 修订版 [`ad41607c61898cf7150e0fb20fe4bbabd44922a3`](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/ad41607c61898cf7150e0fb20fe4bbabd44922a3)。每个版本都会附带 Electron 源存档及其应用的 FFmpeg 补丁队列。
- Chromium 记录 WebM 媒体、捕获屏幕快照。 Skill Recorder **不**分发 `ffmpeg-static` 或独立的 FFmpeg 可执行文件。
- 用户安装的独立 FFmpeg 只能被调用来读取在引入快照清单之前创建的记录。该可执行文件不是此应用程序的一部分。

<a id="sharp--libvips--sharp-and-imgsharp-"></a>
### 夏普 / libvips — `sharp` 和 `@img/sharp-*`
- `sharp` 是 **Apache-2.0**。其Windows本机包是**Apache-2.0和LGPL-3.0-or-later**；其他平台加载相应的**LGPL-3.0-or-later** `@img/sharp-libvips-*`包。
- 当前固定的源是 Sharp [`v0.35.3`](https://github.com/lovell/sharp/tree/v0.35.3)、其可复制的打包脚本 [`sharp-libvips v1.3.2`](https://github.com/lovell/sharp-libvips/tree/v1.3.2) 和 libvips [`v8.18.3`](https://github.com/libvips/libvips/tree/v8.18.3)。解压的本机模块在打包的应用程序中仍然是可替换的。
- Sharp 还发布了一个 WebAssembly 版本 `@img/sharp-wasm32`，npm 会在每个平台上安装该版本，因为它的 FreeBSD 和 WebContainers 包装器声明了平台约束。 Skill Recorder 从不加载它，并从每个打包的工件中排除它及其仅 WASM 运行时依赖项 `@emnapi/runtime`，因此两者都不会分发。
- 本机有效负载还包含 MPL-2.0、MIT、BSD、ISC、fontconfig、FreeType、libpng、libtiff、zlib 下的库以及相关许可条款。确切的上游表分布为 `resources/compliance/NATIVE-THIRD-PARTY-NOTICES.md`。

<a id="tesseract-ocr-webassembly--tesseractjs-and-tesseractjs-core"></a>
### Tesseract OCR WebAssembly — `tesseract.js` 和 `tesseract.js-core`

- `tesseract.js@7.0.0` 和 `tesseract.js-core@7.0.0` 是 Apache-2.0。 Apache-2.0 不需要相应的来源，但确实需要保留许可、版权和任何适用的声明。
- 打包的 WebAssembly 是从 [`tesseract.js-core` commit `acffef2b66eb44a31df297e11d905f4b39001068`](https://github.com/naptha/tesseract.js-core/tree/acffef2b66eb44a31df297e11d905f4b39001068) 构建的。其构建脚本静态链接 `SOURCE-MANIFEST.json` 中记录的固定 GIFLIB、Leptonica、IJG libjpeg、libpng、libtiff、libwebp、OpenLibm、Tesseract 和 zlib 修订版。
- 准确的上游术语保留在 `resources/compliance/tesseract-core/` 下；构建脚本的固定源档案和所有九个链接项目都保留在 `resources/compliance/sources/` 下。
- 根据 IJG 条款的要求：**该软件部分基于独立 JPEG 小组的工作。**
- OpenLibm 的源代码树包含 LGPL 覆盖的测试文件，但其静态库构建不会将这些测试编译或链接到 OCR WebAssembly 中。

<a id="release-source-materials"></a>
### 发布源材料

可再发行版本包括完整的 GPL-3.0、LGPL-2.1、LGPL-3.0 和 MPL-2.0 文本。它们还包括 Electron 的 FFmpeg 修订版、Sharp、libvips、Sharp 本机负载中嵌入的每个库、适用的打包存储库以及所有外部应用的构建补丁的源档案。为了重现性和通知保留，该捆绑包还包括固定的 Tesseract.js-core 构建源、所有静态链接的 OCR 源以及 Artistic-2.0 依赖项的逐字源包。 `SOURCE-MANIFEST.json` 记录每个文件的来源、版本、SHA-256 和用途。每个远程有效负载在使用前都会根据经过审查的 SHA-256 进行检查； FFmpeg 存档是根据其固定的 Git 提交确定性生成的。 `RELINKING.md` 标识特定于平台的解压共享库位置，并解释如何重建和替换它们。

<a id="other-native-modules"></a>
### 其他原生模块
- `get-windows` — MIT
- `koffi` / `@koromix/koffi-*` — MIT；用于 Win32 前台窗口调用，包括本机 Windows ARM64 构建。
- `sharp` — Apache-2.0；有关本机负载术语，请参阅 Sharp/libvips 部分

<a id="apache-20-components"></a>
## Apache-2.0 组件
某些依赖项（包括 `sharp`、`tesseract.js` 和 `tesseract.js-core`）是 Apache-2.0，这需要保留其版权、许可证和任何 `NOTICE` 文件内容。发布过程将这些从确切安装的依赖关系树中收集到 `resources/compliance/THIRD-PARTY-LICENSES.txt` 中，如果任何包缺少经过审查的许可证材料，则发布过程会失败。

<a id="artistic-20-components"></a>
## Artistic-2.0 组件

Secretlint 的文本源处理在 Artistic-2.0 下引入了 `binaryextensions`、`editions`、`istextorbinary`、`textextensions` 和 `version-range`。可再发行版本保留其版权声明、`resources/compliance/licenses/` 下的完整 Artistic-2.0 文本以及 `SOURCE-MANIFEST.json` 引用的逐字源包。

<a id="generating-a-complete-license-manifest"></a>
## 生成完整的许可证清单
要验证已安装的软件包通知而不下载相应的源：

```sh
npm run compliance:licenses
```

独立桌面打包命令及打包后检查挂钩已移除。`npm run compliance:licenses` 和 `npm run compliance:prepare` 仍可用于生成材料，但不再依赖桌面打包配置。未来由 AI 浏览器宿主根据最终实际包含的依赖、原生模块和资源执行分发检查；材料生成成功不代表宿主安装包已经完成验证。
