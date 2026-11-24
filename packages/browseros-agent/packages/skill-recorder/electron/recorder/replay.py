"""执行录制好的浏览器步骤，按列表或会计处详情格式保存当次的数据。"""

import asyncio
from contextlib import redirect_stdout
import importlib
import json
import logging
import os
from pathlib import Path
import sys
import traceback
from uuid import uuid4


LOG = logging.getLogger("skill_replay")
TIMEOUT = 15000

# 在页面内筛选可见数据并读取当前表单值，不读取隐私控件的实际值。
READ_PAGE = """body => {
    const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden";
    const text = node => node.innerText?.trim() || "";
    const sensitive = /password|passcode|otp|token|secret|密码|口令|验证码|令牌|密钥/i;
    const fields = {};
    for (const node of body.querySelectorAll("input,select,textarea")) {
        if (!visible(node) || ["hidden","file","submit","button"].includes(node.type)) continue;
        const label = [...(node.labels || [])].map(text).join(" ") || node.getAttribute("aria-label") ||
            node.placeholder || node.name || node.id;
        if (!label) continue;
        fields[label] = node.type === "password" || sensitive.test(label + " " + node.name)
            ? "[已脱敏]" : ["checkbox","radio"].includes(node.type)
                ? node.checked : node.tagName === "SELECT"
                    ? [...node.selectedOptions].map(text).join("、") : node.value;
    }
    return {title: document.title, fields, tables: [...body.querySelectorAll("table")].filter(visible)
        .map(table => [...table.rows].filter(visible).map(row => [...row.cells].map(text)))};
}"""


def installation(root):
    """定位客户端自带浏览器和会计处转换器，兼容技能从外部目录手动运行。"""
    candidates = [
        root.parent.parent,
        Path(sys.executable).resolve().parent.parent,
        Path(os.environ.get("LOCALAPPDATA", "")) / "BrowserOS" / "Application",
    ]
    for folder in candidates:
        if (folder / "chrome.exe").is_file():
            return folder
    raise FileNotFoundError("未找到 GensideAI 的浏览器安装目录。")


def write_json(file, data):
    """完成写入后再替换，避免失败的回放留下不完整的 JSON。"""
    temporary = file.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(file)


def read_inputs(root, events):
    """输入值只在回放时加载，不进入录制或生成的技能文档。"""
    file = root / "inputs.json"
    values = json.loads(file.read_text(encoding="utf-8-sig")) if file.exists() else {}
    count = 0
    for event in events:
        if event["action"] != "fill":
            continue
        count += 1
        name = f"input_{count}"
        if not isinstance(values.get(name), str):
            raise ValueError(f"回放前请在技能目录的 inputs.json 配置 {name}。")
        event["input"] = values[name]


async def capture_detail(page, scope, folder):
    """调用随客户端发布的会计处转换器，普通表单也使用同一外层结构。"""
    await scope.locator("body").wait_for(state="visible")
    if await scope.get_by_text("基本信息", exact=True).count() or await scope.get_by_text("单据基本信息", exact=True).count():
        engine = importlib.import_module("finance_batch.full_chain_engine")
        converter = importlib.import_module("finance_batch.app.converter")
        from argparse import Namespace

        options = Namespace(
            timeout_ms=TIMEOUT, min_markdown_chars=20, wait_after_ms=1000,
            full_page=False, include_selector=[], exclude_selector=[],
            include_workflow_trace=True,
        )
        result = await engine.convert_open_page_to_markdown(page, options)
        data = await asyncio.to_thread(
            converter.build_finance_json, result["markdown"], source_html=result["raw_html"],
            llm_mode="off", attachment_link="",
        )
        number = result["metadata"].get("live_document_number")
        if number:
            data["单据基本信息"]["单据编号"] = str(number)
        data.pop("附件下载链接", None)
        data.pop("审批轨迹", None)
        data["流程轨迹"] = result["metadata"].get("workflow_trace", [])
    else:
        content = await scope.locator("body").evaluate(READ_PAGE)
        fields = content["fields"]
        data = {
            "单据基本信息": {"单据编号": fields.get("单据编号", ""), "页面标题": content["title"]},
            "基本信息": fields,
            "表格": content["tables"],
            "流程轨迹": [],
        }
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / "final_page.json"
    write_json(file, data)
    return file


class Replay:
    """将录制的标签页和框架匹配到本次回放中的网页。"""

    def __init__(self, context, first, page):
        self.context = context
        self.tabs = {first["tab"]: page}

    async def scope(self, event):
        page = self.tabs.get(event["tab"])
        if page is None or page.is_closed():
            for _ in range(30):
                candidates = [item for item in self.context.pages if item not in self.tabs.values()]
                if len(candidates) == 1:
                    page = candidates[0]
                    self.tabs[event["tab"]] = page
                    break
                await asyncio.sleep(0.1)
            else:
                raise RuntimeError("无法将录制的弹出页与本次回放匹配。")
        if not event.get("frame"):
            return page, page
        recorded = event["frame"].split("?", 1)[0].split("#", 1)[0]
        for _ in range(30):
            frames = [frame for frame in page.frames if frame != page.main_frame
                      and frame.url.split("?", 1)[0].split("#", 1)[0] == recorded]
            if len(frames) == 1:
                return page, frames[0]
            await asyncio.sleep(0.1)
        raise RuntimeError("无法唯一识别录制中的嵌入页面。")

    async def play(self, events, output, files, override=None):
        for event in events:
            page, scope = await self.scope(event)
            action = event["action"]
            if action == "mark":
                if event["kind"] == "detail":
                    folder = output / f"page_{len(files) + 1:03d}"
                    files.append(await capture_detail(page, scope, folder))
                continue
            target = override[1] if override and event is override[0] else scope.locator(event["selector"])
            if action == "click":
                await target.click()
            elif action == "fill":
                await target.fill(event["input"])
            elif action == "select":
                await target.select_option(event["value"])
            elif action == "press":
                await target.press(event["key"])

    async def list_data(self, event, output):
        _, scope = await self.scope(event)
        spec = event.get("list")
        root = scope.locator(spec["root"] if spec else "table:visible").first
        rows = root.locator(":scope > " + spec["row"] if spec else "tbody tr")
        await root.wait_for()
        records = await rows.evaluate_all("""rows => rows.filter(row => row.getClientRects().length)
            .map(row => row.cells ? [...row.cells].map(cell => cell.innerText.trim()) : [row.innerText.trim()])""")
        columns = await root.evaluate("""root => [...(root.closest('table') || root)
            .querySelectorAll('thead th,[role=columnheader]')].map(cell => cell.innerText.trim())""")
        output.mkdir(parents=True, exist_ok=True)
        file = output / "list.json"
        write_json(file, {"列名": columns, "记录": records})
        return file

    async def next_list_page(self, scope, rows, expected=None):
        """正常遍历和返回恢复共用翻页等待，恢复时须核对目标页的完整记录。"""
        previous = tuple(await rows.all_inner_texts())
        button = scope.locator(
            'a[rel=next], button[aria-label="Next"], '
            'button[aria-label="下一页"], button:has-text("下一页")'
        ).filter(visible=True).first
        if (
            not await button.count()
            or await button.is_disabled()
            or await button.get_attribute("aria-disabled") == "true"
        ):
            return False
        await button.click()
        for _ in range(30):
            current = tuple(await rows.all_inner_texts())
            if current and current != previous and (
                expected is None or current == expected
            ):
                return True
            await asyncio.sleep(0.2)
        raise RuntimeError(
            "next_list_page 翻页后未获得预期列表，"
            f"原记录数={len(previous)}，预期记录数="
            f"{len(expected) if expected is not None else '待确定'}。"
        )

    async def batch(self, events, mark, output):
        """用示例的行内选择器处理每一行，每次返回原列表后再打开下一行。"""
        first_detail = next(index for index, event in enumerate(events)
                            if event["action"] == "mark" and event["kind"] == "detail")
        example = next((event for event in events[:first_detail]
                        if event["action"] == "click" and event.get("list", {}).get("open")
                        and event["tab"] == mark["tab"] and event.get("frame") == mark.get("frame")), None)
        if example is None:
            raise ValueError("列表标记后缺少点击打开示例记录的动作。")
        page, scope = await self.scope(mark)
        spec = example["list"]
        root = scope.locator(spec["root"])
        rows = root.locator(":scope > " + spec["row"]).filter(visible=True)
        await rows.first.wait_for()
        files = []
        ordinal = 0
        page_signatures = []
        while await rows.count():
            signature = tuple(await rows.all_inner_texts())
            if signature in page_signatures:
                raise RuntimeError("返回了已处理的列表页，已停止以避免重复采集。")
            page_signatures.append(signature)
            page_number = len(page_signatures)
            LOG.info(
                "batch 开始处理列表页，page=%s，row_count=%s，output=%s",
                page_number, len(signature), output,
            )
            for index, _ in enumerate(signature):
                ordinal += 1
                list_url = page.url
                before = set(self.context.pages)
                target = rows.nth(index).locator(spec["open"])
                item = []
                await self.play(events, output / f"item_{ordinal:05d}", item, (example, target))
                files.extend(item)
                LOG.info(
                    "batch 详情已保存，page=%s，row=%s，total=%s，files=%s",
                    page_number, index + 1, ordinal, item,
                )
                for opened in self.context.pages:
                    if opened not in before:
                        await opened.close()
                if not await root.is_visible():
                    await page.go_back(wait_until="domcontentloaded")
                if not await root.is_visible():
                    await page.goto(list_url, wait_until="domcontentloaded")
                await rows.first.wait_for()
                current = tuple(await rows.all_inner_texts())
                if current != signature:
                    # 页面返回可能重置分页，只有命中已访问页才允许逐页恢复。
                    if current not in page_signatures:
                        raise RuntimeError(
                            "返回后列表记录已变化，无法确认下一条。"
                            f"page={page_number}，row={index + 1}，"
                            f"expected_rows={len(signature)}，actual_rows={len(current)}。"
                        )
                    restored_index = page_signatures.index(current)
                    LOG.info(
                        "batch 恢复返回后的分页，current_page=%s，target_page=%s",
                        restored_index + 1, page_number,
                    )
                    for expected in page_signatures[restored_index + 1:]:
                        if not await self.next_list_page(scope, rows, expected):
                            raise RuntimeError(
                                "batch 恢复分页时缺少可用的下一页按钮，"
                                f"target_page={page_number}，row={index + 1}。"
                            )
            if not await self.next_list_page(scope, rows):
                break
        return files


async def run(root, data, output):
    from playwright.async_api import async_playwright

    events = data["events"]
    read_inputs(root, events)
    install = installation(root)
    sys.path.insert(0, str(install / "CollectionService"))
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            executable_path=str(install / "chrome.exe"),
            args=["--disable-browseros-server", "--disable-browseros-extensions"],
        )
        try:
            context = await browser.new_context(locale="zh-CN")
            context.set_default_timeout(TIMEOUT)
            page = await context.new_page()
            await page.goto(events[0]["url"], wait_until="domcontentloaded")
            replay = Replay(context, events[0], page)
            list_index = next((index for index, event in enumerate(events)
                               if event["action"] == "mark" and event["kind"] == "list"), None)
            files = []
            if list_index is None:
                await replay.play(events, output, files)
                return files
            await replay.play(events[:list_index], output, files)
            tail = events[list_index + 1:]
            if any(event["action"] == "mark" and event["kind"] == "detail" for event in tail):
                return await replay.batch(tail, events[list_index], output)
            return [await replay.list_data(events[list_index], output)]
        finally:
            await browser.close()


def main():
    """手动运行读取同目录计划；应用运行时通过标准输入发送已验证的计划。"""
    if "__file__" in globals():
        script = Path(__file__).resolve()
        root = script.parent.parent
        data = json.loads(script.with_suffix(".json").read_text(encoding="utf-8"))
    else:
        request = json.load(sys.stdin)
        root = Path(request["root"])
        data = request["replay"]
    output = root / "runs" / uuid4().hex
    output.mkdir(parents=True)
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s %(message)s",
        handlers=[logging.FileHandler(output / "replay.log", encoding="utf-8")],
    )
    try:
        with (output / "replay.log").open("a", encoding="utf-8") as log_stream:
            with redirect_stdout(log_stream):
                files = asyncio.run(run(root, data, output))
    except Exception as error:
        message = str(error)
        diagnostic = "".join(traceback.format_exception(type(error), error, error.__traceback__))
        # Playwright 的异常可能包含输入值，日志和工具回执都统一替换。
        values = {event["input"] for event in data["events"] if event.get("input")}
        for value in sorted(values, key=len, reverse=True):
            for spelling in {value, json.dumps(value, ensure_ascii=False)[1:-1], repr(value)[1:-1]}:
                message = message.replace(spelling, "[已脱敏]")
                diagnostic = diagnostic.replace(spelling, "[已脱敏]")
        LOG.error("回放失败，阶段：浏览器操作或页面转换，异常类型：%s\n%s", type(error).__name__, diagnostic)
        print(json.dumps({"error": message, "log": str(output / "replay.log")}, ensure_ascii=False))
        return 1
    print(json.dumps({"files": [str(file) for file in files]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
