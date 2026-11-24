import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(
  new URL("../../electron/video/capture-preload.cjs", import.meta.url),
  "utf8",
);

test("capture controls respond without encoder notifications or a responsive snapshot reader", async () => {
  const commands = new EventEmitter();
  const replies = new EventEmitter();
  const track = { stop() {} };
  const chunk = Uint8Array.of(42);
  let cancelled = false;
  let activeRecorder;
  class MediaRecorder extends EventTarget {
    static isTypeSupported() { return true; }
    state = "inactive";
    start() {
      activeRecorder = this;
      this.state = "recording";
    }
    pause() { this.state = "paused"; }
    resume() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable({ data: new Blob([chunk]) });
        this.onstop();
      });
    }
  }
  class MediaStreamTrackProcessor {
    readable = {
      getReader: () => ({
        read: () => new Promise(() => {}),
        cancel: () => {
          cancelled = true;
          return new Promise(() => {});
        },
      }),
    };
  }
  runInNewContext(source, {
    require: () => ({
      ipcRenderer: {
        on: commands.on.bind(commands),
        send: replies.emit.bind(replies),
      },
    }),
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }) } },
    MediaRecorder,
    MediaStreamTrackProcessor,
    OffscreenCanvas: class {},
    performance,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  });

  function waitFor(channel) {
    return once(replies, channel, { signal: AbortSignal.timeout(1000) });
  }

  const started = waitFor("video:started");
  commands.emit("video:start", {}, { sourceId: "window:1:0", fps: 1 });
  assert.equal(typeof (await started)[0], "number");

  for (const [id, paused] of [[1, true], [2, false], [3, true]]) {
    const changed = waitFor("video:pause-changed");
    commands.emit("video:set-paused", {}, { id, paused, expiresAt: Date.now() + 1000 });
    const [response] = await changed;
    assert.equal(response.id, id);
    assert.equal(response.error, undefined);
    assert.equal(activeRecorder.state, paused ? "paused" : "recording");
  }

  const expired = waitFor("video:pause-changed");
  commands.emit("video:set-paused", {}, { id: 4, paused: false, expiresAt: Date.now() - 1000 });
  assert.ok((await expired)[0].error);
  assert.equal(activeRecorder.state, "paused");

  const stopped = waitFor("video:stopped");
  const videoChunk = waitFor("video:chunk");
  commands.emit("video:stop");
  assert.equal((await videoChunk)[0][0], chunk[0]);
  const [, elapsed] = await stopped;
  assert.ok(elapsed >= 0);
  assert.equal(cancelled, true);
});
