import {
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type SaveDialogOptions,
  type WebContents,
} from "electron";
import os from "node:os";
import path from "node:path";

import type {
  AnalysisEditInput,
  AnalysisFeedbackInput,
  AnalyzeResult,
  DebugBundleResult,
  DeleteSessionResult,
  ScreenSettingsResult,
  SkillBuildInput,
  SkillCreateResult,
  SkillPlacement,
  SkillPlanResult,
  SkillPreviewResult,
} from "../common/ipc";
import { IPC } from "../common/ipc";
import type { SensitiveReport } from "../common/sensitive";
import type { SkillPlan } from "../common/skill";
import { buildDebugInfo, writeDebugBundle } from "./debug-bundle";
import { Describer, loadPersistedAnalysis } from "./describer/describer";
import type { RedactionContext } from "./describer/tools";
import { AiError, aiErrorDiagnostic } from "./ai/errors";
import { runDoctor } from "./doctor";
import { createLogger } from "./logger";
import type { RecorderController } from "./recorder/controller";
import type { ScreenSourceService } from "./video/sources";
import { isValidSessionId } from "./recorder/session-store";
import {
  INACTIVE_FRAME_REDACTOR,
  OcrFrameRedactor,
  WITHHOLD_FRAME_REDACTOR,
} from "./sensitive/frame-redact";
import type { SensitiveModelManager } from "./sensitive/model-manager";
import { buildRedactor, loadSensitiveReport, saveSensitiveReport, scanSession } from "./sensitive/scanner";
import { deleteSession, listSessions } from "./sessions";
import { loadPersistedSkill, SkillBuilder, SkillPreviewExpiredError } from "./skillbuilder/builder";
import { saveBrowserSkill } from "./browser-skills";

const log = createLogger("IPC");

/** Wire the renderer-facing invoke channels to the recorder, describer, builders + doctor. */
export function registerIpc(
  recorder: RecorderController,
  describer: Describer,
  builder: SkillBuilder,
  screens: ScreenSourceService,
  sensitiveModels: SensitiveModelManager,
  isRecordingStartPending: () => boolean,
  canForceTerminalFinish: (sender: WebContents) => boolean,
): void {
  ipcMain.handle(IPC.stop, (event, forceTerminal?: boolean) => {
    if (forceTerminal === true && !canForceTerminalFinish(event.sender)) {
      return { ok: false, error: "Terminal interruption confirmation is unavailable." };
    }
    return recorder.stop(forceTerminal === true);
  });
  ipcMain.handle(IPC.discard, (event, forceTerminal?: boolean) => {
    if (forceTerminal === true && !canForceTerminalFinish(event.sender)) {
      return { ok: false, error: "Terminal interruption confirmation is unavailable." };
    }
    return recorder.discard(forceTerminal === true);
  });
  ipcMain.handle(IPC.screenSettings, () => screens.refresh());
  ipcMain.handle(
    IPC.screenSource,
    async (_event, sourceId: string): Promise<ScreenSettingsResult> => {
      if (typeof sourceId !== "string" || !sourceId) {
        return {
          ok: false,
          status: screens.settings(),
          error: "Invalid screen selection.",
        };
      }
      if (recorder.state === "recording") {
        return {
          ok: false,
          status: screens.settings(),
          error: "Choose the next recording's screen after this recording ends.",
        };
      }
      return screens.selectSource(sourceId);
    },
  );
  ipcMain.handle(IPC.status, () => recorder.status());
  ipcMain.handle(IPC.marker, (_event, note: string) => recorder.marker(note));
  ipcMain.handle(IPC.doctor, () => runDoctor());
  const resolveSessionId = (sessionId?: string): string | null => {
    if (sessionId) return sessionId;
    const dir = recorder.lastSessionDir();
    return dir ? path.basename(dir) : null;
  };

  ipcMain.handle(IPC.sensitiveModelStatus, () => sensitiveModels.status());
  ipcMain.handle(IPC.sensitiveSetAdvanced, (_event, enabled: boolean) => {
    if (typeof enabled !== "boolean") return { ok: false, error: "Invalid preference." };
    return sensitiveModels.setAdvanced(enabled);
  });
  ipcMain.handle(IPC.sensitiveReloadModels, () => sensitiveModels.reloadModels());

  /**
   * Run the on-device pre-send scan and build the redaction context threaded into
   * the describer. Gated by the single protection opt-out (on by default): when it
   * is on, the text layers (secretlint + structured PII, which need no model) mask
   * the outgoing text and the frame-OCR layer blurs on-screen matches once its model
   * is ready; when the user has opted out, nothing is scanned and raw text + frames
   * are sent. Non-blocking: a scan failure still lets analysis run — text goes out
   * unmasked but frames are withheld so an error can't leak on-screen secrets.
   */
  const buildRedaction = async (
    sessionId: string,
  ): Promise<{ redaction: RedactionContext; report?: SensitiveReport }> => {
    // Protection is a single opt-out covering BOTH layers: masking secrets/PII in the
    // outgoing text AND blurring them in screen images. On by default; when the user
    // turns it off they've accepted sending the recording unredacted (better analysis
    // fidelity, no safety net), so we scan nothing and serve raw text + frames.
    if (!sensitiveModels.isAdvancedEnabled()) {
      return { redaction: { redactText: (t) => t, frameRedactor: INACTIVE_FRAME_REDACTOR } };
    }
    try {
      const { report, values } = await scanSession(sessionId);
      const redactText = buildRedactor(values);
      // 等待内置 OCR 的本地预热；文件异常或加载超时则暂缓发送截图，不发起模型下载。
      await sensitiveModels.ensureReady();
      const frameRedactor = new OcrFrameRedactor({ ocr: sensitiveModels.getOcr(), knownValues: values });
      return { redaction: { redactText, frameRedactor }, report };
    } catch (err) {
      log.warn("sensitive scan failed; proceeding without text redaction:", err instanceof Error ? err.message : err);
      // Protection is on but the scan threw: we have no values to mask text with, but we
      // must NOT serve raw frames, so withhold them so a scan error can't leak on-screen
      // secrets.
      return {
        redaction: { redactText: (t) => t, frameRedactor: WITHHOLD_FRAME_REDACTOR },
      };
    }
  };

  /**
   * Fold the frame-blur tally (known only after the describer has pulled frames)
   * into the pre-send text report, and decide whether there's anything worth
   * surfacing. Returns undefined when protection was off/failed or nothing was
   * hidden, so the UI shows a review only when it has something to say.
   */
  const summarizeProtection = (
    report: SensitiveReport | undefined,
    redaction: RedactionContext,
  ): SensitiveReport | undefined => {
    if (!report) return undefined;
    const { framesBlurred, regionsBlurred } = redaction.frameRedactor?.stats ?? {
      framesBlurred: 0,
      regionsBlurred: 0,
    };
    const images = regionsBlurred > 0 ? { framesBlurred, regionsBlurred } : undefined;
    if (report.totalFindings === 0 && !images) return undefined;
    return images ? { ...report, images } : report;
  };

  ipcMain.handle(
    IPC.analyze,
    async (_event, sessionId?: string): Promise<AnalyzeResult> => {
      const id = resolveSessionId(sessionId);
      if (!id) return { ok: false, error: "No completed session to analyze yet." };
      if (!isValidSessionId(id)) return { ok: false, error: "Unknown session." };
      let protection: Awaited<ReturnType<typeof buildRedaction>> | undefined;
      try {
        // 先登记分析再准备脱敏，避免取消发生在准备阶段时仍继续发起模型请求。
        const analysis = await describer.analyze(id, async (signal) => {
          signal.throwIfAborted();
          protection = await buildRedaction(id);
          signal.throwIfAborted();
          return protection.redaction;
        });
        if (!protection) throw new Error("分析保护上下文未建立。");
        const review = summarizeProtection(protection.report, protection.redaction);
        saveSensitiveReport(id, review);
        return { ok: true, analysis, review };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        log.warn("分析失败", { function: "IPC.analyze", sessionId: id, ...aiErrorDiagnostic(err) });
        return { ok: false, error, errorCode: err instanceof AiError ? err.code : "OPERATION_FAILED" };
      }
    },
  );

  ipcMain.handle(
    IPC.analyzeFeedback,
    async (_event, input: AnalysisFeedbackInput): Promise<AnalyzeResult> => {
      if (!isValidSessionId(input?.sessionId)) return { ok: false, error: "Unknown session." };
      let protection: Awaited<ReturnType<typeof buildRedaction>> | undefined;
      try {
        const analysis = await describer.feedback(
          input.sessionId,
          { overall: input.overall, steps: input.steps ?? [] },
          async (signal) => {
            protection = await buildRedaction(input.sessionId);
            signal.throwIfAborted();
            return protection.redaction;
          },
        );
        if (!protection) throw new Error("反馈保护上下文未建立。");
        const review = summarizeProtection(protection.report, protection.redaction);
        saveSensitiveReport(input.sessionId, review);
        return { ok: true, analysis, review };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        log.warn("反馈分析失败", { function: "IPC.analyzeFeedback", sessionId: input.sessionId, ...aiErrorDiagnostic(err) });
        return { ok: false, error, errorCode: err instanceof AiError ? err.code : "OPERATION_FAILED" };
      }
    },
  );

  ipcMain.handle(IPC.getAnalysis, (_event, sessionId: string) =>
    isValidSessionId(sessionId) ? loadPersistedAnalysis(sessionId) : null,
  );

  ipcMain.handle(IPC.sensitiveGetReport, (_event, sessionId: string) =>
    isValidSessionId(sessionId) ? loadSensitiveReport(sessionId) : null,
  );

  ipcMain.handle(IPC.updateAnalysis, async (_event, input: AnalysisEditInput): Promise<AnalyzeResult> => {
    if (!isValidSessionId(input?.sessionId)) return { ok: false, error: "Unknown session." };
    try {
      const analysis = await describer.edit(input.sessionId, {
        title: input.title,
        intent: input.intent,
        steps: input.steps,
      });
      return { ok: true, analysis };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.warn("update failed:", error);
      return { ok: false, error, errorCode: err instanceof AiError ? err.code : "OPERATION_FAILED" };
    }
  });

  ipcMain.handle(IPC.cancelAnalysis, async (_event, sessionId: string) => {
    if (isValidSessionId(sessionId)) await describer.cancel(sessionId);
    return { ok: true };
  });

  ipcMain.handle(IPC.listSessions, () => listSessions());

  ipcMain.handle(IPC.deleteSession, async (_event, sessionId: string): Promise<DeleteSessionResult> => {
    if (!isValidSessionId(sessionId)) return { ok: false, error: "Unknown session." };
    if (recorder.status().sessionId === sessionId) {
      return { ok: false, error: "You can't delete a recording while it's still in progress." };
    }
    if (describer.isAnalyzing(sessionId)) {
      return { ok: false, error: "This recording is being analyzed. Cancel that first, then delete." };
    }
    if (builder.isBuilding(sessionId)) {
      return { ok: false, error: "This recording is being turned into a skill. Cancel that first, then delete." };
    }
    try {
      await describer.forget(sessionId); // release any idle agent holding the folder
      await builder.forget(sessionId);
      await deleteSession(sessionId);
      recorder.forgetSession(sessionId); // clear the "last completed" pointer if it was this one
      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.warn("delete failed:", error);
      return { ok: false, error };
    }
  });

  ipcMain.handle(
    IPC.exportDebugBundle,
    async (event, sessionId: string): Promise<DebugBundleResult> => {
      if (!isValidSessionId(sessionId)) return { ok: false, error: "Unknown session." };
      // The session folder is still being written while it records; refuse to zip
      // a moving target. Analyzing/building are read-only, so those are allowed.
      if (recorder.status().sessionId === sessionId) {
        return {
          ok: false,
          error: "You can't download details while this recording is still in progress.",
        };
      }
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const opts: SaveDialogOptions = {
        title: "下载录制记录详细资料",
        defaultPath: path.join(
          os.homedir(),
          "Downloads",
          `skill-recorder-debug-${sessionId}.zip`,
        ),
        filters: [{ name: "ZIP 压缩包", extensions: ["zip"] }],
      };
      const result = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts);
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      try {
        await writeDebugBundle(sessionId, result.filePath, await buildDebugInfo(sessionId));
        shell.showItemInFolder(result.filePath); // hand the file to the user to attach
        return { ok: true, path: result.filePath };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        log.warn("debug bundle failed:", error);
        return { ok: false, error };
      }
    },
  );

  ipcMain.handle(IPC.buildSkill, async (_event, input: SkillBuildInput): Promise<SkillPlanResult> => {
    if (!isValidSessionId(input?.sessionId)) return { ok: false, error: "Unknown session." };
    try {
      const plan = await builder.build(input);
      return { ok: true, plan };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.warn("build skill failed:", { function: "IPC.build-skill-failed", ...aiErrorDiagnostic(err) });
      return { ok: false, error, errorCode: err instanceof AiError ? err.code : "OPERATION_FAILED" };
    }
  });

  ipcMain.handle(
    IPC.prepareSkill,
    async (_event, sessionId: string, plan: SkillPlan): Promise<SkillPreviewResult> => {
      if (!isValidSessionId(sessionId)) return { ok: false, error: "Unknown session." };
      try {
        return { ok: true, preview: await builder.prepare(sessionId, plan) };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        log.warn("prepare skill failed:", { function: "IPC.prepare-skill-failed", ...aiErrorDiagnostic(err) });
        return { ok: false, error, errorCode: err instanceof AiError ? err.code : "OPERATION_FAILED" };
      }
    },
  );

  ipcMain.handle(IPC.discardSkillPreview, (_event, sessionId: string, previewId?: string) => {
    if (!isValidSessionId(sessionId)) return { ok: false, error: "Unknown session." };
    if (previewId !== undefined && typeof previewId !== "string") {
      return { ok: false, error: "Invalid skill preview." };
    }
    builder.discardPreview(sessionId, previewId);
    return { ok: true };
  });

  ipcMain.handle(
    IPC.createSkill,
    async (
      event,
      sessionId: string,
      plan?: SkillPlan,
      placement: SkillPlacement = "export",
      previewId?: string,
    ): Promise<SkillCreateResult> => {
      if (!isValidSessionId(sessionId)) return { ok: false, error: "Unknown session." };
      if (placement !== "export") {
        return { ok: false, error: "Unknown skill placement." };
      }
      if (previewId !== undefined && typeof previewId !== "string") {
        return { ok: false, error: "Invalid skill preview." };
      }
      if (!previewId) return { ok: false, previewExpired: true, error: "请先审阅 SKILL.md，再确认保存到浏览器技能库。" };
      try {
        const placed = await builder.create(sessionId, plan, { kind: "export", save: saveBrowserSkill }, previewId);
        if (!placed) return { ok: false, canceled: true };
        const { skill, path: file } = placed;
        return { ok: true, skill, path: file, placement };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        log.warn("create skill failed:", { function: "IPC.create-skill-failed", ...aiErrorDiagnostic(err) });
        return {
          ok: false, error, previewExpired: err instanceof SkillPreviewExpiredError,
          errorCode: err instanceof AiError ? err.code : err instanceof SkillPreviewExpiredError ? "PREVIEW_EXPIRED" : "OPERATION_FAILED",
        };
      }
    },
  );

  ipcMain.handle(IPC.getSkill, (_event, sessionId: string) =>
    isValidSessionId(sessionId) ? loadPersistedSkill(sessionId) : null,
  );

  ipcMain.handle(IPC.cancelSkill, async (_event, sessionId: string) => {
    if (isValidSessionId(sessionId)) await builder.cancel(sessionId);
    return { ok: true };
  });

  ipcMain.handle(IPC.revealSkill, (_event, sessionId: string) => {
    if (!isValidSessionId(sessionId)) return { ok: false };
    const skill = loadPersistedSkill(sessionId);
    if (skill?.exportedPath) shell.showItemInFolder(skill.exportedPath);
    return { ok: true };
  });

}
