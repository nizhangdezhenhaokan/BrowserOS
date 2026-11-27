import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { FULL_CAPTURE } from "../../../common/config";
import type { RecEvent, SessionMeta } from "../../../common/types";
import { RecorderController } from "../../../electron/recorder/controller";

test("录屏保存后完成后处理，不再暴露旁白状态", async () => {
  await withSessionsRoot(async () => {
    const videoCalls: string[] = [];
    let processed = 0;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE }),
      buildCollectors: () => [],
      createVideoRecorder: () => ({
        start: async () => { videoCalls.push("start"); },
        stop: async () => { videoCalls.push("stop"); },
      }),
      deleteSession: async () => undefined,
      postProcess: async () => {
        processed++;
      },
    });

    const started = await controller.start();
    assert.equal(started.ok, true);
    assert.equal("microphone" in controller.status(), false);
    assert.equal("narrationLanguage" in controller.status(), false);

    const stopped = await controller.stop();
    assert.equal(stopped.ok, true);
    assert.equal(controller.status().state, "idle");
    assert.equal(controller.status().transition, "none");
    assert.equal(controller.status().lastSession?.id, started.sessionId);
    assert.deepEqual(controller.status().lastFinish, {
      sessionId: started.sessionId,
      outcome: "saved",
    });
    assert.deepEqual(videoCalls, ["start", "stop"]);

    await controller.whenProcessed();
    assert.equal(processed, 1);
  });
});

test("selected screen source is passed to the video recorder", async () => {
  await withSessionsRoot(async () => {
    let selectedSourceId: string | undefined;
    let selectedDisplayId: string | undefined;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE }),
      buildCollectors: () => [],
      createVideoRecorder: () => ({
        start: async (_dir, sourceId, displayId) => {
          selectedSourceId = sourceId;
          selectedDisplayId = displayId;
        },
        stop: async () => null,
      }),
      deleteSession: async () => undefined,
    });

    assert.equal(
      (
        await controller.start({
          screenSourceId: "screen:2:0",
          screenDisplayId: "202",
        })
      ).ok,
      true,
    );
    assert.equal(selectedSourceId, "screen:2:0");
    assert.equal(selectedDisplayId, "202");
    assert.equal((await controller.stop()).ok, true);
  });
});

test("browser capture uses only the bound native window and browser events", async () => {
  await withSessionsRoot(async () => {
    let nativeWindowId: number | undefined;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE }),
      buildCollectors: (config) => {
        assert.deepEqual(Object.entries(config).filter(([, enabled]) => enabled), [["video", true]]);
        return [];
      },
      createVideoRecorder: () => ({
        start: async (_dir, screen, display, windowId) => {
          assert.equal(screen, undefined);
          assert.equal(display, undefined);
          nativeWindowId = windowId;
        },
        stop: async () => null,
      }),
    });
    const events: RecEvent[] = [];
    controller.onRecordedEvent((event) => events.push(event));
    const initialUrl = "https://example.test/start";
    assert.equal((await controller.start({ browserWindow: { id: 8, nativeId: 3248, initialUrl } })).ok, true);
    assert.equal(nativeWindowId, 3248);
    assert.equal(controller.activeSession()?.windowId, 8);
    controller.recordBrowserAction({ action: "click", url: "https://example.test/", tab: 2, selector: "#inside" });
    controller.recordBrowserAction({ operation: "hover", tab: 2, selector: "#inside" });
    controller.recordBrowserAction({ operation: "check", tab: 2, selector: "#checkbox" });
    assert.equal((await controller.stop()).ok, true);
    assert.deepEqual(events.map(({ type }) => type), ["session.start", "browser.action", "browser.action", "browser.action", "session.stop"]);
    assert.deepEqual(events[1].payload, { action: "navigate", url: initialUrl, initial: true });
    assert.deepEqual(events[3].payload, { action: "check", tab: 2, selector: "#checkbox" });
  });
});

test("embedded recording pauses without a native video or unrelated collectors", async () => {
  await withSessionsRoot(async () => {
    const controller = new RecorderController({
      resolveConfig: () => FULL_CAPTURE,
      buildCollectors: (config) => {
        assert.ok(Object.values(config).every((enabled) => !enabled));
        return [];
      },
      createVideoRecorder: () => assert.fail("Embedded recording must not start window video"),
    });
    const events: RecEvent[] = [];
    controller.onRecordedEvent((event) => events.push(event));
    const initialUrl = "https://example.test/start";
    const embeddedId = "5f114e34-4408-4d22-bc59-7b0fedbb3cdb";
    assert.ok((await controller.start({ browserWindow: { id: 8, embeddedId, initialUrl } })).ok);
    assert.equal(controller.activeSession()?.embeddedId, embeddedId);
    assert.ok((await controller.setPaused(true)).ok);
    controller.recordBrowserAction({ operation: "create_tab", tab: 1 });
    assert.ok((await controller.setPaused(false)).ok);
    controller.recordBrowserAction({ action: "click", url: initialUrl, tab: 2, selector: "#recorded" });
    assert.ok((await controller.stop()).ok);
    assert.deepEqual(events.map(({ type }) => type), ["session.start", "browser.action", "browser.action", "session.stop"]);
    assert.deepEqual(events[1].payload, { action: "navigate", url: initialUrl, initial: true });
    assert.equal(events[2].payload.tab, 2);
  });
});

test("browser recording stops counting while the video is being saved", async () => {
  await withSessionsRoot(async () => {
    let releaseVideo!: () => void;
    let finishingVideo!: () => void;
    const saving = new Promise<void>((resolve) => { finishingVideo = resolve; });
    const saved = new Promise<void>((resolve) => { releaseVideo = resolve; });
    const controller = new RecorderController({
      resolveConfig: () => FULL_CAPTURE,
      buildCollectors: () => [],
      createVideoRecorder: () => ({
        start: async () => undefined,
        stop: () => {
          finishingVideo();
          return saved;
        },
      }),
    });
    assert.ok((await controller.start({ browserWindow: { id: 8, nativeId: 3248 } })).ok);
    const stop = controller.stop();
    await saving;
    const elapsed = controller.recordingClock()?.elapsedMs;
    try {
      assert.ok(elapsed !== undefined);
      await delay(30);
      assert.equal(controller.recordingClock()?.elapsedMs, elapsed);
    } finally {
      releaseVideo();
    }
    const result = await stop;
    assert.ok(result.ok && result.sessionDir);
    const meta = JSON.parse(await readFile(path.join(result.sessionDir, "session.json"), "utf8")) as SessionMeta;
    assert.equal(meta.durationMs, Math.round(elapsed));
  });
});

test("pausing freezes browser capture and the clock, and stopping while paused saves the session", async () => {
  await withSessionsRoot(async () => {
    const videoCalls: string[] = [];
    const processed: string[] = [];
    const controller = new RecorderController({
      resolveConfig: () => FULL_CAPTURE,
      buildCollectors: () => [],
      createVideoRecorder: () => ({
        start: async () => { videoCalls.push("start"); },
        setPaused: async (paused) => { videoCalls.push(paused ? "pause" : "resume"); },
        stop: async () => { videoCalls.push("stop"); },
      }),
      postProcess: async (dir) => { processed.push(dir); },
    });
    const click = (selector: string) => controller.recordBrowserAction({
      action: "click", url: "https://example.test/", tab: 2, selector,
    });
    const started = await controller.start({ browserWindow: { id: 8, nativeId: 3248 } });
    assert.ok(started.ok);
    click("#before");

    assert.deepEqual(await controller.setPaused(true), { ok: true });
    const firstPause = controller.recordingClock();
    assert.equal(firstPause?.paused, true);
    assert.equal(firstPause.startedAt, null);
    await delay(30);
    click("#ignored");
    assert.equal(controller.marker("ignored").ok, false);
    assert.deepEqual(controller.recordingClock(), firstPause);

    assert.deepEqual(await controller.setPaused(false), { ok: true });
    const resumed = controller.recordingClock();
    assert.equal(resumed?.paused, false);
    assert.ok(resumed.startedAt);
    assert.ok(resumed.elapsedMs >= firstPause.elapsedMs);
    assert.equal(controller.activeSession()?.id, started.sessionId);
    click("#after");

    assert.deepEqual(await controller.setPaused(true), { ok: true });
    const lastPause = controller.recordingClock();
    assert.ok(lastPause);
    await delay(30);
    const saved = await controller.stop();
    assert.equal(saved.ok, true);
    assert.equal(saved.sessionId, started.sessionId);
    assert.ok(saved.sessionDir);
    await controller.whenProcessed();
    assert.deepEqual(processed, [saved.sessionDir]);
    assert.deepEqual(videoCalls, ["start", "pause", "resume", "pause", "stop"]);
    const events = (await readFile(path.join(saved.sessionDir, "events.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line) as RecEvent);
    assert.deepEqual(events.filter((event) => event.type === "browser.action").map((event) => event.payload.selector), ["#before", "#after"]);
    assert.equal(events.at(-1)?.t, lastPause.elapsedMs);
    const meta = JSON.parse(await readFile(path.join(saved.sessionDir, "session.json"), "utf8")) as SessionMeta;
    assert.equal(meta.durationMs, Math.round(lastPause.elapsedMs));
  });
});

test("discard removes the active session and skips post-processing", async () => {
  await withSessionsRoot(async (root) => {
    let processed = 0;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      deleteSession: async (id) => rm(path.join(root, id), { recursive: true }),
      postProcess: async () => {
        processed++;
      },
    });

    const started = await controller.start();
    assert.equal(started.ok, true);
    const id = started.sessionId;
    assert.ok(id);

    const discarded = await controller.discard();
    assert.equal(discarded.ok, true);
    assert.equal(discarded.sessionId, id);
    assert.equal(controller.status().state, "idle");
    assert.equal(controller.status().lastSession, null);
    assert.deepEqual(controller.status().lastFinish, {
      sessionId: id,
      outcome: "discarded",
    });
    assert.equal(processed, 0);
    await assert.rejects(access(path.join(root, id)), { code: "ENOENT" });
  });
});

test("stop requires confirmation before interrupting a busy recorded terminal", async () => {
  await withSessionsRoot(async () => {
    let finishCalls = 0;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      terminalBusy: () => ({ busy: true, command: "npm test" }),
      finishTerminal: async () => {
        finishCalls += 1;
      },
      deleteSession: async () => undefined,
    });

    assert.equal((await controller.start()).ok, true);
    assert.deepEqual(await controller.stop(), {
      ok: false,
      requiresTerminalConfirmation: true,
      terminalCommand: "npm test",
    });
    assert.equal(controller.status().state, "recording");
    assert.equal(controller.status().transition, "none");
    assert.equal(finishCalls, 0);

    assert.equal((await controller.stop(true)).ok, true);
    assert.equal(controller.status().state, "idle");
    assert.equal(finishCalls, 1);
  });
});

test("terminal finalization failure keeps the recording active and is retryable", async () => {
  await withSessionsRoot(async () => {
    let failTerminal = true;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      terminalBusy: () => ({ busy: false, command: null }),
      finishTerminal: async () => {
        if (failTerminal) throw new Error("Transcript flush failed.");
      },
      deleteSession: async () => undefined,
    });

    assert.equal((await controller.start()).ok, true);
    const failed = await controller.stop();
    assert.equal(failed.ok, false);
    assert.match(failed.error ?? "", /transcript flush failed/i);
    assert.equal(controller.status().state, "recording");
    assert.equal(controller.status().transition, "none");

    failTerminal = false;
    assert.equal((await controller.stop()).ok, true);
    assert.equal(controller.status().state, "idle");
  });
});

test("discard keeps session files until busy-terminal confirmation is forced", async () => {
  await withSessionsRoot(async (root) => {
    let deleted = false;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      terminalBusy: () => ({ busy: true, command: null }),
      finishTerminal: async () => undefined,
      deleteSession: async (id) => {
        deleted = true;
        await rm(path.join(root, id), { recursive: true });
      },
    });

    const started = await controller.start();
    assert.equal(started.ok, true);
    const blocked = await controller.discard();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.requiresTerminalConfirmation, true);
    assert.equal(deleted, false);
    assert.ok(started.sessionId);
    await access(path.join(root, started.sessionId));

    assert.equal((await controller.discard(true)).ok, true);
    assert.equal(deleted, true);
    await assert.rejects(access(path.join(root, started.sessionId)), { code: "ENOENT" });
  });
});

test("failed discard retains and post-processes the finalized session", async () => {
  await withSessionsRoot(async () => {
    let processed = 0;
    let releaseProcessing: () => void = () => undefined;
    const processingGate = new Promise<void>((resolve) => {
      releaseProcessing = resolve;
    });
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      deleteSession: async () => {
        throw new Error("Access denied.");
      },
      postProcess: async () => {
        processed++;
        await processingGate;
      },
    });

    const started = await controller.start();
    assert.equal(started.ok, true);

    const discarded = await controller.discard();
    assert.equal(discarded.ok, false);
    assert.match(discarded.error ?? "", /could not be discarded.*access denied/i);
    assert.deepEqual(controller.status().lastFinish, {
      sessionId: started.sessionId,
      outcome: "saved",
    });
    assert.deepEqual(controller.status().lastSession, {
      id: started.sessionId,
      processed: false,
    });

    assert.equal(processed, 1);
    const drained = controller.whenProcessed();
    releaseProcessing();
    await drained;
    assert.deepEqual(controller.status().lastSession, {
      id: started.sessionId,
      processed: true,
    });
  });
});

test("shutdown rejects queued and future recording starts", async () => {
  await withSessionsRoot(async () => {
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      deleteSession: async () => undefined,
    });

    controller.beginShutdown();
    const result = await controller.start();
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /shutting down/i);
    assert.equal(controller.status().state, "idle");
  });
});

test("discard outcome is not confused with an earlier saved session", async () => {
  await withSessionsRoot(async (root) => {
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      deleteSession: async (id) => rm(path.join(root, id), { recursive: true }),
    });

    const saved = await controller.start();
    assert.equal(saved.ok, true);
    assert.equal((await controller.stop()).ok, true);

    const discarded = await controller.start();
    assert.equal(discarded.ok, true);
    assert.equal((await controller.discard()).ok, true);
    assert.equal(controller.status().lastSession?.id, saved.sessionId);
    assert.deepEqual(controller.status().lastFinish, {
      sessionId: discarded.sessionId,
      outcome: "discarded",
    });
  });
});

// 录制启动和停止仍应串行，避免视频未就绪就关闭会话。
test("停止会等待进行中的视频启动", async () => {
  await withSessionsRoot(async () => {
    let releaseStart: () => void = () => undefined;
    let enteredStart: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { releaseStart = resolve; });
    const entered = new Promise<void>((resolve) => { enteredStart = resolve; });
    const calls: string[] = [];
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE }),
      buildCollectors: () => [],
      createVideoRecorder: () => ({
        start: async () => {
          calls.push("start");
          enteredStart();
          await gate;
          calls.push("ready");
        },
        stop: async () => { calls.push("stop"); },
      }),
    });
    const starting = controller.start();
    await entered;
    const stopping = controller.stop();
    assert.deepEqual(calls, ["start"]);
    releaseStart();
    assert.equal((await starting).ok, true);
    assert.equal((await stopping).ok, true);
    assert.deepEqual(calls, ["start", "ready", "stop"]);
    assert.equal(controller.status().state, "idle");
  });
});

test("stop recovers to idle when finalizing the session fails", async () => {
  await withSessionsRoot(async (root) => {
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => [],
      deleteSession: async () => undefined,
    });

    const started = await controller.start();
    assert.equal(started.ok, true);
    const id = started.sessionId;
    assert.ok(id);

    // Force finalize() to throw the way a real disk failure would: replace the
    // metadata file with a directory so writeMeta()'s writeFileSync hits EISDIR.
    // A regression here leaves the state machine wedged in "stopping" forever.
    await rm(path.join(root, id, "session.json"), { force: true });
    await mkdir(path.join(root, id, "session.json"));

    const stopped = await controller.stop();
    assert.equal(stopped.ok, false);
    assert.match(stopped.error ?? "", /finaliz/i);
    assert.equal(controller.status().state, "idle");
    assert.equal(controller.status().transition, "none");

    // The recorder must accept a brand-new recording afterwards (not stay wedged).
    const restarted = await controller.start();
    assert.equal(restarted.ok, true);
    assert.equal(controller.status().state, "recording");
    assert.equal((await controller.stop()).ok, true);
  });
});

test("start recovers to idle when collector setup throws", async () => {
  await withSessionsRoot(async () => {
    let attempts = 0;
    const controller = new RecorderController({
      resolveConfig: () => ({ ...FULL_CAPTURE, video: false }),
      buildCollectors: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("collector build failed");
        return [];
      },
      deleteSession: async () => undefined,
    });

    // The throw lands after the store is attached and the transition is "starting";
    // a regression leaves the machine reporting "recording" with no way to recover.
    const first = await controller.start();
    assert.equal(first.ok, false);
    assert.match(first.error ?? "", /collector build failed/i);
    assert.equal(controller.status().state, "idle");
    assert.equal(controller.status().transition, "none");

    const second = await controller.start();
    assert.equal(second.ok, true);
    assert.equal(controller.status().state, "recording");
    assert.equal((await controller.stop()).ok, true);
  });
});

async function withSessionsRoot(
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "skill-recorder-controller-"));
  const previousRoot = process.env.SKILL_RECORDER_SESSIONS_DIR;
  process.env.SKILL_RECORDER_SESSIONS_DIR = root;
  try {
    await run(root);
  } finally {
    if (previousRoot === undefined) delete process.env.SKILL_RECORDER_SESSIONS_DIR;
    else process.env.SKILL_RECORDER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
}
