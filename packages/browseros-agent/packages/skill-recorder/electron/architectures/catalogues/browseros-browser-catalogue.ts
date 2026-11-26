import { BROWSER_SKILL_ARCHITECTURE } from "../../../common/architecture-registry";
import { defineCatalogueProvider } from "../catalogue-provider";

const BROWSER_SKILL_CATALOGUE = `
# 目标：BrowserOS 浏览器智能体

SKILL.md 由自动化中心交给 BrowserOS 浏览器智能体执行。将录制还原为可在真实浏览器中重复的网页操作。正文说明如何观察页面、执行操作并验证结果。

- 根据下方实时提供的工具说明与参数为网页步骤选取工具。步骤和 allowed-tools 只使用清单中的名称，参数和动作值以实际工具定义为准。
- 确定要操作的标签页，再使用当前页面快照中的元素引用交互。按可见标签、角色或附近文字定位。把录制中的选择器当作定位线索，每次从当前页面获取引用。
- 按页面条件等待并检查操作结果。提取数据时选择当前工具支持的页面读取方式，多步或重复流程可使用实际提供的浏览器编排能力。下载时使用网页上的下载入口，上传使用用户明确提供的文件。
- 按网站页面的可见流程保持正确的标签页及浏览器会话。使用页面控件完成交互，并根据页面反馈判断结果。认证由网站页面处理。
- 需要登录时，利用当前页面可验证的登录状态。需要账号密码、验证码、滑块或其他人工认证时，告知用户在哪个标签页完成相应操作并等待；用户完成后重新检查页面，再继续后续步骤。不得在聊天中索取凭据，也不得在文档、固定值或工具示例中保留凭据和验证码。仅在页面有可信成功迹象时报告登录成功。
- F1/F2 标记表示采集当前界面或循环获取列表数据。若工具清单含本次录制的回放工具，使用它执行已有回放并检查结果，避免再逐项执行回放覆盖的操作。其他采集任务根据录制中的抓取条件和数据范围编排。
`.trim();

export default defineCatalogueProvider({
  architecture: BROWSER_SKILL_ARCHITECTURE,
  skill: { version: "3", content: BROWSER_SKILL_CATALOGUE },
});
