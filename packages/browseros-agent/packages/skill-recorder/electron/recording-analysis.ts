import type { SensitiveReport } from "../common/sensitive";
import type { Describer } from "./describer/describer";
import type { RedactionContext } from "./describer/tools";
import { createLogger } from "./logger";
import {
  INACTIVE_FRAME_REDACTOR,
  OcrFrameRedactor,
  WITHHOLD_FRAME_REDACTOR,
} from "./sensitive/frame-redact";
import type { SensitiveModelManager } from "./sensitive/model-manager";
import { buildRedactor, saveSensitiveReport, scanSession } from "./sensitive/scanner";

const log = createLogger("RecordingAnalysis");

export async function buildRecordingRedaction(
  sensitiveModels: SensitiveModelManager,
  sessionId: string,
  browserRecording = false,
): Promise<{ redaction: RedactionContext; report?: SensitiveReport }> {
  if (!sensitiveModels.isAdvancedEnabled()) {
    return { redaction: { redactText: (text) => text, frameRedactor: INACTIVE_FRAME_REDACTOR } };
  }
  try {
    const { report, values } = await scanSession(sessionId);
    const redactText = buildRedactor(values);
    await sensitiveModels.ensureReady();
    const frameRedactor = new OcrFrameRedactor({ ocr: sensitiveModels.getOcr(), knownValues: values });
    return { redaction: { redactText, frameRedactor }, report };
  } catch (error) {
    log.warn("录制脱敏失败", error instanceof Error ? error.message : error);
    if (browserRecording) throw new Error("无法脱敏录制内容，请重试。");
    return { redaction: { redactText: (text) => text, frameRedactor: WITHHOLD_FRAME_REDACTOR } };
  }
}

export function saveRecordingReview(
  sessionId: string,
  { redaction, report }: Awaited<ReturnType<typeof buildRecordingRedaction>>,
): SensitiveReport | undefined {
  let review: SensitiveReport | undefined;
  if (report) {
    const stats = redaction.frameRedactor?.stats;
    if (stats && stats.regionsBlurred > 0) {
      const { framesBlurred, regionsBlurred } = stats;
      review = { ...report, images: { framesBlurred, regionsBlurred } };
    } else if (report.totalFindings > 0) {
      review = report;
    }
  }
  saveSensitiveReport(sessionId, review);
  return review;
}

export async function analyzeRecording(
  describer: Describer,
  sensitiveModels: SensitiveModelManager,
  sessionId: string,
  browserRecording = false,
) {
  let protection: Awaited<ReturnType<typeof buildRecordingRedaction>> | undefined;
  const analysis = await describer.analyze(sessionId, async (signal) => {
    signal.throwIfAborted();
    protection = await buildRecordingRedaction(sensitiveModels, sessionId, browserRecording);
    signal.throwIfAborted();
    return protection.redaction;
  }, browserRecording ? "browser" : undefined);
  if (!protection) throw new Error("分析保护上下文未建立。");
  return { analysis, review: saveRecordingReview(sessionId, protection) };
}
