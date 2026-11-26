/** 管理随项目分发的离线 OCR 资源、工作池和保护开关，不包含任何模型下载逻辑。 */
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { SensitiveModelActionResult, SensitiveModelStatus } from "../../common/ipc";
import { createLogger } from "../logger";
import { Ocr, protectionSettingsDir } from "./ocr";
import { bundledTessdataDir, OCR_LANGUAGES, verifyLocalTessdata } from "./tessdata-source";

const log = createLogger("Sensitive/models");
const READY_TIMEOUT_MS = 30_000;

interface ModelManagerOptions {
  /** 宿主可显式指定只读模型目录，不依赖浏览器的工作目录或用户缓存。 */
  modelDirectory?: string;
  /** 偏好设置独立保存在可写目录，测试可使用临时目录。 */
  settingsDirectory?: string;
}

/** 本地工作池初始化也需要超时边界，避免识别引擎卡住后阻塞整个分析。 */
function settleWithTimeout(task: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    void task.then(() => {
      clearTimeout(timer);
      resolve();
    }, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** 保持每条录制使用的 OCR 状态可信，只有资源校验和工作池预热都成功才报告就绪。 */
export class SensitiveModelManager {
  private current: SensitiveModelStatus = { enabled: true, ocr: "missing", error: null };
  private readonly modelDirectory: string;
  private readonly settingsFile: string;
  private ocr: Ocr | null = null;
  private loadTask: { generation: number; task: Promise<SensitiveModelActionResult> } | null = null;
  private generation = 0;
  private disposed = false;
  private ocrLifecycle: Promise<unknown> = Promise.resolve();
  private settingsChain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly emitStatus: (status: SensitiveModelStatus) => void,
    options: ModelManagerOptions = {},
  ) {
    this.modelDirectory = path.resolve(options.modelDirectory ?? bundledTessdataDir());
    this.settingsFile = path.join(options.settingsDirectory ?? protectionSettingsDir(), "advanced-protection.json");
  }

  /** 启动时只读取本地模型，缺失或损坏由状态和日志报告，绝不尝试网络回退。 */
  initialize(warmup = true): void {
    this.current = { enabled: this.readEnabled(), ocr: "missing", error: null };
    this.emitStatus(this.status());
    if (warmup && this.current.enabled) void this.reloadModels();
  }

  status(): SensitiveModelStatus {
    return { ...this.current };
  }

  isAdvancedEnabled(): boolean {
    return this.current.enabled;
  }

  isAdvancedReady(): boolean {
    return !this.disposed && this.current.enabled && this.current.ocr === "ready" && this.ocr !== null;
  }

  /** 保存保护开关，启用时加载内置资源，关闭时释放工作池但不修改模型文件。 */
  async setAdvanced(enabled: boolean): Promise<SensitiveModelActionResult> {
    if (this.disposed) return { ok: false, error: "OCR 模型管理器已关闭。" };
    const generation = ++this.generation;
    this.update({ enabled, ocr: enabled ? "loading" : "missing", error: null });
    const persisted = await this.persistSettings(enabled);
    if (generation !== this.generation || this.disposed) return persisted;
    if (enabled) void this.reloadModels();
    else await this.releaseOcr(generation);
    return persisted;
  }

  /** 重试仅重新校验和加载本地文件；同一代操作复用任务，避免重复创建工作池。 */
  reloadModels(): Promise<SensitiveModelActionResult> {
    if (this.disposed) return Promise.resolve({ ok: false, error: "OCR 模型管理器已关闭。" });
    if (!this.current.enabled) return Promise.resolve({ ok: false, error: "高级保护已关闭。" });
    if (this.loadTask?.generation === this.generation) return this.loadTask.task;
    const generation = this.generation;
    const task = this.loadLocalModels(generation);
    this.loadTask = { generation, task };
    void task.finally(() => {
      if (this.loadTask?.task === task) this.loadTask = null;
    });
    return task;
  }

  getOcr(): Ocr | null {
    return this.isAdvancedReady() ? this.ocr : null;
  }

  /** 分析只等待本地预热；错误状态立即返回，由截图工具暂缓发送图片。 */
  async ensureReady(timeoutMs = READY_TIMEOUT_MS): Promise<boolean> {
    if (!this.current.enabled || this.disposed) return false;
    if (this.isAdvancedReady()) return true;
    if (this.current.ocr === "error") return false;
    await settleWithTimeout(this.reloadModels(), timeoutMs);
    return this.isAdvancedReady();
  }

  /** 先失效未完成的加载，再串行释放引擎，防止退出后迟到的任务重新发布工作池。 */
  async dispose(): Promise<void> {
    this.disposed = true;
    ++this.generation;
    await this.releaseOcr();
  }

  /** 资源检查先于引擎创建，避免不完整或被修改的文件进入 WASM 解析器。 */
  private async loadLocalModels(generation: number): Promise<SensitiveModelActionResult> {
    let stage = "校验内置中英文语言数据";
    this.update({ ocr: "loading", error: null });
    try {
      verifyLocalTessdata(this.modelDirectory);
      stage = "初始化并预热本地 OCR 工作池";
      await this.buildAndWarmOcr(generation);
      if (generation !== this.generation || !this.current.enabled || this.disposed) {
        return { ok: false, error: "本地 OCR 加载已取消。" };
      }
      this.update({ ocr: "ready", error: null });
      log.info("内置中英文 OCR 已就绪，全程使用本地资源", {
        function: "SensitiveModelManager.loadLocalModels", directory: this.modelDirectory,
        languages: OCR_LANGUAGES, generation,
      });
      return { ok: true };
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error);
      log.error("内置 OCR 加载失败，不尝试联网下载", {
        function: "SensitiveModelManager.loadLocalModels", directory: this.modelDirectory,
        languages: OCR_LANGUAGES, generation, stage,
        exceptionType: error instanceof Error ? error.name : typeof error,
      }, error);
      if (generation === this.generation && !this.disposed) {
        this.update({ ocr: "error", error: description });
      }
      return { ok: false, error: description };
    }
  }

  /** 独立创建边界用于验证生命周期；生产引擎固定从已校验的本地目录加载。 */
  protected createOcr(): Ocr {
    return new Ocr({ langPath: this.modelDirectory });
  }

  /** 工作池必须完整预热后才替换旧实例，期间切换开关则释放迟到实例。 */
  private buildAndWarmOcr(generation: number): Promise<void> {
    return this.runOcrLifecycle(async () => {
      if (generation !== this.generation || !this.current.enabled || this.disposed) return;
      const next = this.createOcr();
      try {
        await next.warm();
      } catch (error) {
        await next.terminate();
        throw error;
      }
      if (generation !== this.generation || !this.current.enabled || this.disposed) {
        await next.terminate();
        return;
      }
      const previous = this.ocr;
      this.ocr = next;
      if (previous) await previous.terminate();
    });
  }

  /** 关闭保护与再次启用发生交错时，旧操作不得释放新操作的工作池。 */
  private releaseOcr(generation?: number): Promise<void> {
    return this.runOcrLifecycle(async () => {
      if (generation !== undefined && generation !== this.generation) return;
      const ocr = this.ocr;
      this.ocr = null;
      if (ocr) await ocr.terminate();
    });
  }

  /** 将创建和释放串行化，上一操作失败也不阻塞后续清理或重试。 */
  private runOcrLifecycle<T>(run: () => Promise<T>): Promise<T> {
    const task = this.ocrLifecycle.then(run, run);
    this.ocrLifecycle = task.then(() => undefined, () => undefined);
    return task;
  }

  private readEnabled(): boolean {
    try {
      const settings = JSON.parse(readFileSync(this.settingsFile, "utf8"));
      return settings?.enabled !== false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        log.warn("读取保护设置失败，默认启用保护", {
          function: "SensitiveModelManager.readEnabled", file: this.settingsFile, error,
        });
      }
      return true;
    }
  }

  /** 原子写入用户偏好，写入顺序与提交顺序一致，不改动项目模型资源。 */
  private persistSettings(enabled: boolean): Promise<SensitiveModelActionResult> {
    const task = this.settingsChain.then(async () => {
      await mkdir(path.dirname(this.settingsFile), { recursive: true });
      const temp = `${this.settingsFile}.tmp.${process.pid}.${Date.now()}`;
      try {
        await writeFile(temp, JSON.stringify({ enabled }, null, 2));
        await rename(temp, this.settingsFile);
      } finally {
        await rm(temp, { force: true });
      }
    });
    this.settingsChain = task.then(() => undefined, () => undefined);
    return task.then(() => ({ ok: true }), (error) => {
      log.error("保存高级保护设置失败", {
        function: "SensitiveModelManager.persistSettings", file: this.settingsFile, enabled, error,
      });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    });
  }

  private update(patch: Partial<SensitiveModelStatus>): void {
    this.current = { ...this.current, ...patch };
    this.emitStatus(this.status());
  }
}
