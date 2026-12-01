# Skill Recorder — Evals

Repeatable evals for the part of the system with real variance: the multi-turn
**API-backed describer** that turns captured signals into an *overall intent* + an
*ordered list of steps*. Each eval feeds the describer a fixed, synthetic
recording and scores its analysis against a rubric.

## Why fixture-based (not live capture)

The evals are **deterministic and video-less on purpose**. Live capture (driving
real apps, recording the screen) is flaky and slow, and it's not the part we're
trying to measure. By materializing a fixed event stream we isolate the describer
so a run is repeatable and fast (~15–25s per scenario), and a failure points at
the model/instructions, not at capture flakiness. The events are authored to
mirror what the real collectors emit for the same task, so a scenario is a
faithful stand-in for a real recording. Matching **mock pages** live in
`evals/mocks/` for when you *do* want a real end-to-end capture (see below).

## Run

```bash
npm run eval                       # all scenarios
npm run eval:terminal              # recorded-terminal command/output scenarios
npm run eval -- --only=web-to-spreadsheet
npm run eval -- --judge            # also run the semantic LLM judge
npm run eval -- --keep             # print the temp sessions dir (artifacts kept)
npm run eval -- --model=<model-id> # override the describer model
```

分析器和可选语义评分器均从 AI 浏览器读取当前模型配置，不再读取项目中的 `ai-config.json`。浏览器配置不可用时明确报错，不回退本地文件。`--model` 仍可在评测中显式覆盖模型名称，服务地址和认证信息沿用浏览器配置。

以上模型评测需要浏览器父进程提供私有 IPC 配置通道。当前直接在终端运行 `npm run eval` 尚未接入该通道，因此不能仅靠启动浏览器或添加本地配置文件运行；评测启动器的 IPC 接入需另行完成。普通离线回归可使用 `npm test`。

任一场景失败时退出码非零。完整结果写入 `evals/results/<timestamp>.json`（已被 Git 忽略）。

Under the hood the runner uses Node's TypeScript support
(`--experimental-transform-types`) plus a tiny resolution hook
(`evals/register.mjs` → `evals/hooks.mjs`) that (1) resolves the project's
extensionless imports to `.ts` and (2) swaps the one `electron` import for a
headless stub (`evals/electron-stub.mjs`). No bundler, runs the real app source.

## How a run works

For each scenario the harness:

1. **Materializes** a synthetic session (`session.json` + `events.jsonl`) into an
   isolated temp sessions root (via the `SKILL_RECORDER_SESSIONS_DIR` override, so
   your real sessions are never touched).
2. Runs the **real pipeline** — `processSession()` builds `bundle.json` +
   `description.md` exactly as the app does after Stop.
3. Runs the **real describer** — `new Describer().analyze(id)`, the same agent the
   app uses (reads the timeline/events, pulls frames only if ambiguous, calls
   `submit_analysis`).
4. **Scores** the analysis against the scenario's rubric.

## Scoring

`scoring.ts` is deterministic and LLM-free — the primary pass/fail signal:

- **intent keywords** — the intent sentence names the right subject.
- **step count** — within an expected range (catches over/under-segmentation).
- **expected apps** — the right applications appear.
- **ordered actions** — key actions appear as an ordered subsequence across steps
  (validates the reconstructed order, e.g. *open page → copy → into spreadsheet*).
- **must-mention** — specific copied values/entities are surfaced.
- **forbidden noise** — recorder bracketing (the Skill Recorder app), permission
  dialogs, and tracking-param hops must **not** appear as steps. Scoped to step
  titles/apps + intent, so the agent isn't penalized for *explaining* that it
  correctly ignored noise.

A forbidden-noise hit fails the scenario outright; otherwise pass = ≥80% of checks.

`--judge` adds an optional second opinion: a separate API-backed judge grades
faithfulness 0–5 against the scenario's ground truth (`judge.ts`). Off by default
to keep runs deterministic.

## Scenarios

Business, repeatable knowledge-work patterns (`evals/scenarios/`):

| id | task |
|----|------|
| `web-to-spreadsheet` | Copy pricing figures from a web page into a spreadsheet |
| `invoice-extract` | Extract invoice rows from a web table into a spreadsheet |
| `research-compile` | Research two articles and compile quotes into a note |
| `directory-lookup` | Collect contact details from a directory into a spreadsheet |
| `irrelevant-detour` | Research habit articles with a mid-task off-task recipe detour the intent rules out (Chrome + TextEdit) |
| `expense-report` | Reconcile card charges against receipts and file an expense report (Chrome + Preview + Expensify) |
| `release-notes` | Compile release notes from merged PRs, then version + deploy (Terminal + GitHub + editor) |
| `lead-to-crm` | Qualify inbound leads and enter them into the CRM (Mail + LinkedIn + Salesforce) |
| `windows-deploy` | Deploy a web app to Azure and log the live URL, on Windows (Edge + Windows Terminal/pwsh + Excel) |
| `terminal-output-required` | Diagnose a failing test by querying indexed terminal output |
| `terminal-failure-recovery` | Distinguish a failed deployment from the successful retry |
| `terminal-sensitive-output` | Use terminal results without leaking a captured token |

The last three are longer, multi-app **business processes** — they loop over several
records, mix a native app with the browser and/or terminal, and end in a submit /
deploy / commit step — stress-testing segmentation and app attribution beyond the
simple copy→paste flows.

`irrelevant-detour` guards a different judgment: a **confident intent must exclude
off-task activity**. Its stream is a clean habit-research flow with a brief hop to a
cooking-recipe page (a different host, so it segments into its own step) that has no
copy and no follow-up. Because the overall intent is unambiguous, the describer must
recognize the recipe detour as irrelevant and drop it — the rubric fails outright if
`recipe`/`allrecipes`/`cookie`/`chocolate` surfaces as a step title/app or in the intent.

Each also exercises the describer's judgment: **pastes are inferred** (a paste
emits no event), **recorder start/stop bracketing is dropped**, **tracking
params are merged**, and **off-task detours the intent rules out are excluded**.

## Add a scenario

Create `evals/scenarios/<id>.ts` exporting a `Scenario`, and add it to
`evals/scenarios/index.ts`. Build the event stream with the helpers in
`scenario.ts` (`recorder`, `visit`, `appActivate`, `clipboard`, `terminal`,
`marker`), and describe a good result in `rubric`. Keep `truth` accurate — it's
what the `--judge` grades against.

```ts
export const myScenario: Scenario = {
  id: "my-task",
  title: "…",
  truth: "What the user actually did, in plain language.",
  build: () => [ recorder(0), ...visit(1500, "Google Chrome", url, title), clipboard(4000, "…"), recorder(8000) ],
  rubric: { intentKeywordsAny: [["…"]], expectedApps: ["chrome"], orderedActions: [["…"]], forbidden: ["skill recorder"] },
};
```

## 通用技能生成评估（`evals/skillbuilder/`）

使用固定、已确认的分析和最小有效时间线评估真实 `SkillBuilder`，将分析质量与技能泛化质量分开检查。所有场景都使用 `agent-skill` 通用能力目录。

```powershell
npm run eval:skill
```

当前保留价格跟踪和 GitHub 问题整理两个场景，检查固定值提取、占位符有效性、计算与操作步骤划分，以及文件、CLI、HTTP API 等可移植能力的选择。价格跟踪不再要求宿主内置的电子表格技能；执行环境需具备相应的数据处理工具。

这些评估使用 AI 浏览器提供的真实模型配置，按服务商规则计费；同样需要上文所述的私有 IPC 配置通道，当前独立终端命令尚未接通。普通回归测试请使用 `npm test` 或 `npm run test:ai`。专用目标的能力评估、自动化构建评估和 `eval:builder` 命令已移除。

## Sensitive detection + redaction evals (`evals/sensitive/`)

Guards the **on-device sanitization pipeline** that runs before anything is sent to
the configured model service on Analyze: the two detection layers (secretlint secrets · our
in-repo structured-PII regex) and the two redaction seams (masking outgoing
**text** channels, and OCR + blur of on-screen values in **frames** under Advanced
protection).

```bash
npm run eval:sensitive                 # all cases (text + frames)
npm run eval:sensitive -- --only=jwt,frame-card-split
npm run eval:sensitive -- --verbose    # also print the redacted text / blur summary
```

Unlike the describer/builder harnesses this one is **fully deterministic — no LLM,
no model weights, no network** (exit code non-zero on any failure). secretlint and
our regex run for real; the frame layer supplies OCR words + boxes directly (no
tesseract/sharp) so the box-mapping is exercised offline.

**Corpus.**
- `corpus.ts` — one outgoing text string per case with two ground-truth lists:
  `mustRedact` (values that must be masked — recall) and `mustKeep` (ordinary text
  that must survive — precision). Covers every secret type, each structured-PII
  detector **and its validators** (Luhn-invalid card / invalid Chinese ID checksum are *not*
  flagged), a check that personal names are **not** redacted (the names layer was
  dropped), multi-detector strings, and clean prose/URLs/hashes.
- `frames.ts` — synthetic OCR word layouts with the sensitive words flagged. Covers
  a secret/email on screen, a card split across four OCR tokens (all four blur), a
  session value known from clean text blurred across OCR words (cross-feed), and a
  clean frame (nothing blurred).

**Rubric** (`score.ts`): a text case runs the real detectors → `redactText` and
checks every `mustRedact` value is gone from the output while every `mustKeep`
value survives (clean cases must yield zero findings). A frame case runs the real
`sensitiveFrameBoxes` and checks exactly the sensitive words' boxes are selected.
The summary reports aggregate **recall** (sensitive detail masked/blurred) and
**precision** (ordinary content kept).

### Opt-in real-image OCR eval (`ocr-images.ts`)

The deterministic frame eval above feeds *synthetic* OCR words, so it can't catch
the real leak vector: Tesseract **misreading** on-screen text badly enough that a
value is never detected (and the frame ships unblurred). This separate, **non-hermetic**
harness closes that gap end-to-end — it renders text to actual JPEGs with `sharp`,
runs the **real `Ocr` engine** + the shared detectors via `sensitiveFrameBoxes`, and
checks each sensitive line gets a blur box while clean lines are left alone.

```bash
npm run eval:sensitive:ocr             # renders text → JPEG, real Tesseract (English)
npm run eval:sensitive:ocr -- --keep   # also print each case's recognized OCR text
```

It is **not** part of `eval:sensitive`: it needs the local Tesseract WASM core,
`sharp`, system fonts and the bundled Chinese/English files in
`electron/assets/tessdata/`. It never downloads models. Missing or corrupt model
files fail validation; missing fonts or an unusable local engine cause a skip.
Scoring is layout-based and OCR-jitter tolerant: each line is
rendered in its own fixed-height band, recall = "a blur box lands on a sensitive
line", precision = "no box lands on a clean line". Cases cover a GitHub token, a
credit card + email, a known-value cross-feed, and a Latin email amid Japanese text
read with Chinese/English traineddata. 当前使用中英文混合 OCR，并增加中国身份证、手机、固定电话、银行卡和中文凭据标签的真实图片样本。

## Mock pages (`evals/mocks/`)

Static, self-contained HTML fixtures matching the scenarios (`pricing.html`,
`invoices.html`, `directory.html`, `article-habits.html`, `article-focus.html`;
open `index.html` as a launcher). They're **safe** — nothing submits or sends.

Use them for an optional **real** end-to-end capture: open a page in a browser,
copy a value, paste it into TextEdit/Numbers *while the recorder is running*, then
Stop and Analyze. This never performs an irreversible action (no emails, no
messages, no saving over files). The synthetic scenarios reference the same
pages/values, so a live capture should reconstruct the same intent + steps.
