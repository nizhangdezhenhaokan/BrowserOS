/** 生成可重复的合成录制，供回归和真实模型验证使用，不读取用户的历史录制。 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

import { buildBundle } from "../../common/bundle";
import type { RecEvent, SessionMeta } from "../../common/types";

export async function createAnalysisFixture(root: string, id = "synthetic-analysis"): Promise<string> {
  const directory = path.join(root, id);
  await mkdir(path.join(directory, "video-frames"), { recursive: true });
  await mkdir(path.join(directory, "frames"), { recursive: true });
  const meta: SessionMeta = {
    id, startedAt: 1000, stoppedAt: 5000, platform: process.platform, appVersion: "test",
  };
  const events: RecEvent[] = [{
    seq: 1, t: 0, epoch: 1000, type: "app.activate", source: "synthetic",
    payload: { app: "Color Viewer", title: "查看颜色示例" },
  }, {
    seq: 2, t: 1000, epoch: 2000, type: "clipboard.change", source: "synthetic",
    payload: { text: "合成任务编号 DEMO-12345" },
  }];
  const pixels = Buffer.alloc(300 * 100 * 3);
  const colors = [[255, 0, 0], [0, 0, 255], [0, 255, 0]];
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 300; x++) pixels.set(colors[Math.floor(x / 100)], (y * 300 + x) * 3);
  }
  await sharp(pixels, { raw: { width: 300, height: 100, channels: 3 } }).jpeg().toFile(path.join(directory, "video-frames", "sample.jpg"));
  const files: [string, unknown][] = [
    ["session.json", meta], ["bundle.json", buildBundle({ meta, events })],
    ["video.json", { startEpoch: 1000, durationMs: 4000, framesFile: "captured-frames.json" }],
    ["captured-frames.json", { version: 1, format: "jpeg", frames: [{
      file: "video-frames/sample.jpg", tMs: 2000, offsetMs: 1000, width: 300, height: 100,
    }] }],
  ];
  for (const [file, value] of files) await writeFile(path.join(directory, file), JSON.stringify(value), "utf8");
  await writeFile(path.join(directory, "events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n") + "\n", "utf8");
  return directory;
}
