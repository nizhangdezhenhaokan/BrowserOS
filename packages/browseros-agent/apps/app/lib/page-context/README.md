# 扩展本地页面上下文

本阶段只绑定页面、匹配前置网址并自动采集主文档 HTML，没有智能审核页面或审核业务。流程不需要聊天消息、服务端 pageId 或网络请求。

## 模块与读取接口

- `rules.ts`：两个内网前置页面及就绪条件。新增页面只需增加规则。origin、HTML pathname 和 Hash 路由路径精确比较；普通查询和 Hash 查询（包含动态 `_d`）不参与匹配，不忽略 Hash 路由路径。配置的 origin 只能填写协议、域名及可选端口，页面路径应放在 pathname 中。
- `controller.ts`：后台公共控制器。按侧边栏所属 tabId 维护绑定集合，按目标 tabId 保存页面；多个绑定可共享同一个页面上下文。
- `background.ts`：注册浏览器生命周期事件、扩展专用 Port 和内容脚本采集请求。只针对主框架。
- `content.ts` / `capture.ts`：由现有 `entrypoints/content.ts` 加载。接到请求后执行有限就绪等待，返回完整主文档 HTML。
- `client.ts` / `modules/page-context/PageContextProvider.tsx`：侧边栏根层连接，位于路由、问答组件之外。公共状态不依赖问答组件挂载。

后续页面在 `PageContextProvider` 内使用 `usePageContext()`：`snapshot` 为不含 HTML 的元数据，`read(tabId)` 按需读取该绑定页面的 `LocalPageContext`（含完整 `dom`），`bind(tabIds)` 设置绑定，`refresh()` 手动重新采集。不要把返回对象放进聊天参数、历史、持久化查询缓存、指标或异常日志。

`LocalPageContext` 包含 tabId、windowId、实际 title/url、matchedRuleId、浏览器 documentId、dom、capturedAt、status 和 error。`domLength` 是完整字符串的 UTF-16 字符长度，仅用于调试。没有 DOM 的状态不保留旧 capturedAt。

## 绑定、刷新与内存生命周期

侧边栏通过现有 `sidepanel.html?tabId=...` 确定所属页面；旧版未带 tabId 的入口仅在初始化时兼容查询一次活动页面。此后不跟随窗口焦点或标签激活事件。打开侧边栏立即建立绑定并采集，不等待发送聊天消息。

“本地采集页面”折叠区域可选择多个页面或解除绑定。现有聊天引用的显式增删也更新采集绑定；发送聊天只清空临时聊天引用，采集绑定继续保留。两者分别展示。重新打开侧边栏保留已有绑定（包括显式清空的集合），并刷新采集。目标关闭、解绑或所属页面关闭时释放相应 DOM；其他侧边栏仍引用的页面不会被误清理。

刷新、完整跳转、history 和 Hash 路由变化会清除旧 DOM 并重新判断；不匹配的页面只保留定位信息。采集前后校验主文档 documentId 与实际 URL，并用递增代次排除旧请求。子框架事件不触发采集；没有 MutationObserver 或持续 DOM 监控。

DOM 仅存在扩展后台内存，不使用 chrome.storage、IndexedDB、聊天上下文或服务端通信。侧边栏只订阅元数据，全文只经专用本地 Port 按需读取。面板打开时每 20 秒的元数据心跳维持 MV3 worker；worker 重启后自动重连、恢复内存中的绑定并重新采集。所有面板关闭后 worker 可被浏览器回收，DOM 随之丢失；浏览器或扩展重启不保证保留绑定。内存级保存是本阶段的明确约定。

## 完整性、就绪与失败

HTML 包含 doctype、顶层注释、完整 html 元素及其后代，不截断。iframe 内部文档、Shadow DOM、尚未加载的内容及表单运行时 property 不另行展开。快照包含网页原有的 iframe、script 等标签及其 HTML 属性。

默认就绪条件为：document 完成、应用根元素（`#app` / `#root`，无则 body）有至少 20 个文本字符及 5 个子元素、无可见加载标记、连续 3 次文本与元素数量采样稳定，且至少等待 1.5 秒。每 500ms 检查，最多 24 次；内容脚本暂不可用时最多重试 2 次，采集总超时 15 秒。不会只凭 document complete 判定业务就绪。

这些是首版通用就绪启发式，不能证明某个业务请求全部完成。可在每条规则的 `readiness` 中配置 `rootSelector`、业务专属 `readySelector`、`loadingSelector`、稳定次数和重试窗口。真实内网页面联调时，应根据实际业务元素补充专属条件。

超过 32 MiB 的完整 JSON 消息记录 `TOO_LARGE`，不返回截断 DOM。未就绪、文档变化、文档身份不可用、内容脚本不可用、超时、页面关闭均有独立错误码；失败状态无旧 DOM。HTML 不写入 console、Sentry 或指标链路；调试和绑定区域禁止自动文本采集。

## 调试与验收

开发构建显示“本地页面采集调试”折叠入口；正式构建可在侧边栏 URL 增加 `&pageContextDebug=1`。查看绑定目标、规则、文档标识、状态、失败原因、时间和 DOM 长度，也可手动重新采集。没有新增智能审核页面。

本地自动测试覆盖 URL 精确匹配、两类 `_d` 查询、其他 Hash 路由、普通页面、多标签隔离、刷新、跳转、解绑、关闭、陈旧响应、文档二次校验、内容脚本重试、就绪超时及过大内容。`background.test.ts` 验证扩展消息与生命周期接线，确认元数据订阅不带 HTML，全文只能显式读取。现有聊天请求构造测试作为回归检查。

真实内网验收步骤：

1. 重新加载构建后的扩展并刷新目标页面；分别打开两个前置页面的侧边栏，不发送消息，确认 captured、非零 DOM 长度及实际 documentId。
2. 改变 `_d`，确认仍命中；在同一 HTML 中改为其他 Hash 路由，确认 unmatched、长度为 0。
3. 普通网页只显示定位信息；切换其他窗口/标签焦点不改变原面板绑定。
4. 刷新、完整跳转、Hash 跳转、更换或增加引用、解除绑定及关闭目标页，检查旧 DOM 清除和对应状态；刷新后 documentId 改变。
5. 发送聊天后确认临时引用清空而采集绑定保留；在扩展网络面板确认聊天请求与历史均无 dom 或采集结果，采集本身没有服务端请求。

尚未声称完成真实内网业务页面的浏览器联调。
