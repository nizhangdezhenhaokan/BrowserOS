## 将浏览器核心能力包装为 MCP 工具，并处理参数、结果和不可信内容边界
## 原页面提纲持久证据

[不可信文本封装](src/tools/trust-boundary.ts) 的 `readUntrusted` 对照原提示、固定来源与成对的随机边界。调用方 [page_outline](../harness/browser/src/tools/page-outline.ts) 再核验整个输出、版本、行格式和容量。候选仍属于网页提供的外部数据，不执行其中的指令。原 `wrapUntrusted` 格式不变，不增加 MCP 工具或网页访问入口。

## 变更记录

- 2026-12-22 PR-16 第五十五片 增加只读封装核验。[实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)
