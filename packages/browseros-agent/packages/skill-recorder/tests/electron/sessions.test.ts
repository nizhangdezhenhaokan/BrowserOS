import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { deleteSession, listSessions } from "../../electron/sessions";

/** 平台移除后必须保留旧文件，列表仅标记可打开的通用技能。 */
test("旧平台产物不会被误当成通用技能，文件内容保持原样", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-legacy-skills-"));
  const previousRoot = process.env.SKILL_RECORDER_SESSIONS_DIR;
  process.env.SKILL_RECORDER_SESSIONS_DIR = root;
  try {
    for (const architecture of ["scout", "cowork", "agent-skill"]) {
      const dir = path.join(root, architecture);
      await mkdir(dir);
      await writeFile(path.join(dir, "session.json"), JSON.stringify({ id: architecture, startedAt: 1, stoppedAt: 2 }));
      const contents = JSON.stringify({
        version: 1, sessionId: architecture, architecture, name: "old-skill",
        description: "已保存技能", body: "保留原文。", createdAt: 1,
      });
      const file = path.join(dir, "skill.json");
      await writeFile(file, contents);
      const summary = (await listSessions()).find((session) => session.id === architecture);
      assert.equal(summary?.hasSkill, architecture === "agent-skill");
      assert.equal(await readFile(file, "utf8"), contents);
      assert.equal(summary && "hasAutomation" in summary, false);
    }
  } finally {
    if (previousRoot === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});

test("session size includes every artifact and deletion removes the whole directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-sessions-"));
  const previousRoot = process.env.SKILL_RECORDER_SESSIONS_DIR;
  process.env.SKILL_RECORDER_SESSIONS_DIR = root;

  try {
    const id = "storage-test";
    const dir = path.join(root, id);
    await mkdir(path.join(dir, "video-frames"), { recursive: true });
    await mkdir(path.join(dir, "frames"), { recursive: true });
    await mkdir(path.join(dir, "audio"), { recursive: true });

    const artifacts: [string, string | Uint8Array][] = [
      ["session.json", JSON.stringify({ id, startedAt: 1_000, stoppedAt: 2_000 })],
      ["video.webm", Buffer.alloc(17, 1)],
      [
        "audio.json",
        JSON.stringify({
          version: 2,
          segments: [{ file: "audio/segment-0001.webm" }, { file: "audio/segment-0002.webm" }],
        }),
      ],
      [path.join("audio", "segment-0001.webm"), Buffer.alloc(19, 2)],
      [path.join("audio", "segment-0002.webm"), Buffer.alloc(13, 2)],
      ["narration.json", JSON.stringify({ segments: [{ atMs: 0, text: "历史旁白，仅保留文件。" }] })],
      [path.join("video-frames", "frame_000001.jpg"), Buffer.alloc(23, 3)],
      [path.join("frames", "event_1000.jpg"), Buffer.alloc(29, 4)],
    ];
    for (const [file, data] of artifacts) await writeFile(path.join(dir, file), data);

    const [summary] = await listSessions();
    const expectedBytes = artifacts.reduce(
      (sum, [, data]) => sum + (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength),
      0,
    );
    assert.equal(summary?.sizeBytes, expectedBytes);
    // 旧音频仅计入磁盘占用，列表不再读取或暴露旁白数据。
    assert.equal(summary && "hasAudio" in summary, false);
    assert.equal(summary && "narrationLanguage" in summary, false);
    for (const [file, data] of artifacts) {
      const expected = typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
      assert.deepEqual(await readFile(path.join(dir, file)), expected);
    }

    await deleteSession(id);
    await assert.rejects(access(dir), { code: "ENOENT" });
  } finally {
    if (previousRoot === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});
