// Video capture preload — CommonJS, runs in the hidden capture window's isolated
// world. It has both Web APIs (navigator.mediaDevices, MediaRecorder) and
// ipcRenderer, so it does the whole capture here and streams webm chunks back
// to the main process, which writes them to disk. Channel names mirror
// electron/video/recorder.ts.
const { ipcRenderer } = require("electron");

/** @type {MediaRecorder | null} */
let recorder = null;
/** @type {MediaStream | null} */
let stream = null;
// Serialises chunk sends so the final blob (dispatched just before `stop`) is
// fully forwarded before we tell main the recording stopped — otherwise the
// last cluster is lost and the webm ends prematurely.
let sendChain = Promise.resolve();
/** @type {ReadableStreamDefaultReader | null} */
let frameReader = null;
/** @type {Promise<void> | null} */
let frameEncoding = null;
/** @type {Promise<void> | null} */
let frameDrain = null;
/** @type {ReturnType<typeof setInterval> | null} */
let frameTimer = null;
/** @type {OffscreenCanvas | HTMLCanvasElement | null} */
let frameCanvas = null;
/** @type {OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null} */
let frameContext = null;
/** @type {OffscreenCanvas | HTMLCanvasElement | null} */
let hashCanvas = null;
/** @type {OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null} */
let hashContext = null;
/** @type {HTMLVideoElement | null} */
let previewVideo = null;
let capturingFrames = false;
let frameReady = false;
let recordingStarted = false;
let startEpoch = 0;
let startMonotonic = 0;
let requestedStopEpoch = 0;
/** @type {number | null} */
let pauseStartedAt = null;
let pausedDurationMs = 0;
/** @type {number | null} */
let firstFrameTimestampUs = null;
let firstFrameEpoch = 0;
let lastFrameHash = "";
let lastFrameEmitAt = 0;
let frameErrorReported = false;

const FRAME_HEARTBEAT_MS = 5000;
const FRAME_START_TIMEOUT_MS = 5000;
const FRAME_DRAIN_TIMEOUT_MS = 350;
const FRAME_DEDUPE_DISTANCE = 8;
const FRAME_JPEG_QUALITY = 0.78;

function reportFrameError(error) {
  if (frameErrorReported) return;
  frameErrorReported = true;
  ipcRenderer.send(
    "video:frame-error",
    error instanceof Error ? error.message : String(error),
  );
}

function currentEpoch() {
  return recordingStarted
    ? startEpoch + (performance.now() - startMonotonic)
    : Date.now();
}

function activeDuration(epoch) {
  return Math.max(0, (pauseStartedAt ?? epoch) - startEpoch - pausedDurationMs);
}

function createCanvas(width, height) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function ensureCanvases(width, height) {
  if (!frameCanvas || frameCanvas.width !== width || frameCanvas.height !== height) {
    frameCanvas = createCanvas(width, height);
    frameContext = frameCanvas.getContext("2d", { alpha: false });
  }
  if (!hashCanvas) {
    hashCanvas = createCanvas(9, 8);
    hashContext = hashCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  }
  if (!frameContext || !hashContext) throw new Error("Could not create frame capture canvases.");
}

function dhash() {
  if (!frameCanvas || !hashContext) return "";
  hashContext.drawImage(frameCanvas, 0, 0, 9, 8);
  const pixels = hashContext.getImageData(0, 0, 9, 8).data;
  let bits = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = (row * 9 + col) * 4;
      const right = left + 4;
      const leftLuma = pixels[left] * 0.299 + pixels[left + 1] * 0.587 + pixels[left + 2] * 0.114;
      const rightLuma = pixels[right] * 0.299 + pixels[right + 1] * 0.587 + pixels[right + 2] * 0.114;
      bits += leftLuma < rightLuma ? "1" : "0";
    }
  }
  let hex = "";
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Number.MAX_SAFE_INTEGER;
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    let value = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (value) {
      distance += value & 1;
      value >>= 1;
    }
  }
  return distance;
}

function canvasToJpeg(canvas) {
  if ("convertToBlob" in canvas) {
    return canvas.convertToBlob({ type: "image/jpeg", quality: FRAME_JPEG_QUALITY });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("JPEG encoding returned no data.")),
      "image/jpeg",
      FRAME_JPEG_QUALITY,
    );
  });
}

async function maybeEmitFrame(tMs, force = false) {
  if (!recordingStarted || pauseStartedAt !== null || !frameReady || !frameCanvas || frameEncoding) return;
  const hash = dhash();
  const heartbeatDue = performance.now() - lastFrameEmitAt >= FRAME_HEARTBEAT_MS;
  if (!force && !heartbeatDue && hamming(hash, lastFrameHash) <= FRAME_DEDUPE_DISTANCE) return;

  const pauseDuration = pausedDurationMs;
  const canvas = frameCanvas;
  frameEncoding = (async () => {
    const blob = await canvasToJpeg(canvas);
    const data = new Uint8Array(await blob.arrayBuffer());
    if (!recordingStarted || pauseStartedAt !== null || pauseDuration !== pausedDurationMs) return;
    const roundedEpoch = Math.round(tMs);
    ipcRenderer.send("video:frame", {
      data,
      tMs: roundedEpoch,
      offsetMs: Math.round(activeDuration(roundedEpoch)),
      width: canvas.width,
      height: canvas.height,
    });
    lastFrameHash = hash;
    lastFrameEmitAt = performance.now();
  })();
  try {
    await frameEncoding;
  } finally {
    frameEncoding = null;
  }
}

async function drawFrame(source, width, height, timestampUs) {
  if (!capturingFrames || pauseStartedAt !== null || width <= 0 || height <= 0) return;
  ensureCanvases(width, height);
  frameContext.drawImage(source, 0, 0, width, height);
  frameReady = true;
  if (!recordingStarted) return;

  let tMs = currentEpoch();
  if (Number.isFinite(timestampUs)) {
    if (firstFrameTimestampUs == null) {
      firstFrameTimestampUs = timestampUs;
      firstFrameEpoch = tMs;
    }
    tMs = firstFrameEpoch + (timestampUs - firstFrameTimestampUs) / 1000;
  }
  await maybeEmitFrame(tMs);
}

function pumpTrack(track) {
  const Processor = globalThis.MediaStreamTrackProcessor;
  if (typeof Processor !== "function" || typeof OffscreenCanvas === "undefined") return false;

  const processor = new Processor({ track });
  const reader = processor.readable.getReader();
  frameReader = reader;
  void (async () => {
    while (capturingFrames) {
      const { done, value: frame } = await reader.read();
      if (done || !frame) break;
      try {
        await drawFrame(
          frame,
          frame.displayWidth || frame.codedWidth,
          frame.displayHeight || frame.codedHeight,
          frame.timestamp,
        );
      } finally {
        frame.close();
      }
    }
  })().catch((err) => {
    if (capturingFrames) reportFrameError(err);
  });
  return true;
}

async function startTimerFallback(track) {
  const video = document.createElement("video");
  previewVideo = video;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  await withTimeout(
    video.play(),
    FRAME_START_TIMEOUT_MS,
    "Timed out starting fallback snapshot capture.",
  );
  if (!capturingFrames || previewVideo !== video) {
    video.pause();
    video.srcObject = null;
    return;
  }
  frameTimer = setInterval(() => {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    void drawFrame(video, video.videoWidth, video.videoHeight, null)
      .catch(reportFrameError);
  }, 1000);
}

async function startFrameCapture(track) {
  capturingFrames = true;
  frameTimer = setInterval(() => {
    if (frameReady) void maybeEmitFrame(currentEpoch(), true).catch(reportFrameError);
  }, FRAME_HEARTBEAT_MS);
  if (!pumpTrack(track)) {
    clearInterval(frameTimer);
    frameTimer = null;
    await startTimerFallback(track);
  }
}

function stopFrameCapture() {
  if (frameDrain) return frameDrain;
  capturingFrames = false;
  if (frameTimer) clearInterval(frameTimer);
  frameTimer = null;
  const reader = frameReader;
  frameReader = null;
  // Cancelling a stalled frame reader must not prevent the encoder from closing.
  if (reader) void reader.cancel().catch(() => undefined);
  if (previewVideo) {
    previewVideo.pause();
    previewVideo.srcObject = null;
  }
  previewVideo = null;
  const lastFrame = frameEncoding ?? maybeEmitFrame(requestedStopEpoch || currentEpoch(), true);
  frameDrain = withTimeout(lastFrame, FRAME_DRAIN_TIMEOUT_MS, "Timed out finishing the last snapshot.")
    .catch(reportFrameError);
  return frameDrain;
}

function cleanup() {
  try {
    if (stream) for (const track of stream.getTracks()) track.stop();
  } catch {
    // ignore
  }
  stream = null;
  recorder = null;
  frameCanvas = null;
  frameContext = null;
  hashCanvas = null;
  hashContext = null;
  frameReady = false;
  capturingFrames = false;
  recordingStarted = false;
  requestedStopEpoch = 0;
  pauseStartedAt = null;
  pausedDurationMs = 0;
  firstFrameTimestampUs = null;
  lastFrameHash = "";
  lastFrameEmitAt = 0;
  frameErrorReported = false;
}

function notifyStopped(epoch = requestedStopEpoch || currentEpoch()) {
  const durationMs = recordingStarted ? activeDuration(epoch) : undefined;
  ipcRenderer.send("video:stopped", epoch, durationMs);
  cleanup();
}

ipcRenderer.on("video:start", async (_event, opts) => {
  const { sourceId, fps, bitsPerSecond, maxWidth, maxHeight } = opts;
  try {
    sendChain = Promise.resolve();
    // Electron desktop capture uses the legacy mandatory-constraints form.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: "desktop",
          chromeMediaSourceId: sourceId,
          maxFrameRate: fps,
          maxWidth,
          maxHeight,
        },
      },
    });

    // VP8 encodes with noticeably less CPU than VP9 and, at 1 fps, the file-size
    // difference is negligible — we favour keeping the machine responsive.
    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
      ? "video/webm;codecs=vp8"
      : "video/webm;codecs=vp9";
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitsPerSecond });
    const [track] = stream.getVideoTracks();
    if (!track) throw new Error("Desktop capture returned no video track.");
    recorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      // Preserve order and completion; Uint8Array survives IPC structured clone.
      sendChain = sendChain.then(async () => {
        const buf = await e.data.arrayBuffer();
        ipcRenderer.send("video:chunk", new Uint8Array(buf));
      });
    };
    recorder.onstop = () => {
      // Wait for every queued chunk and snapshot before acknowledging stop.
      Promise.all([sendChain, stopFrameCapture()]).then(() => {
        notifyStopped();
      }).catch((err) => {
        ipcRenderer.send("video:error", err instanceof Error ? err.message : String(err));
        notifyStopped();
      });
    };
    recorder.onerror = (e) => {
      ipcRenderer.send("video:error", String((e && e.error) || e));
    };

    // Emit a chunk every second so long sessions stream to disk incrementally.
    recorder.start(1000);
    // The stream is live and start() set the state synchronously. The start
    // event can wait for encoded data from the low-frame-rate capture source.
    startMonotonic = performance.now();
    startEpoch = performance.timeOrigin + startMonotonic;
    recordingStarted = true;
    ipcRenderer.send("video:started", startEpoch);
    void startFrameCapture(track).catch((err) => {
      reportFrameError(err);
      void stopFrameCapture().catch(reportFrameError);
    });
  } catch (err) {
    await stopFrameCapture();
    cleanup();
    ipcRenderer.send("video:error", err instanceof Error ? err.message : String(err));
  }
});

ipcRenderer.on("video:set-paused", (_event, { id, paused, expiresAt }) => {
  try {
    if (Date.now() >= expiresAt) throw new Error("录制指令已超时，请重试。");
    if (!recorder || recorder.state === "inactive") {
      throw new Error("当前浏览器窗口已无法录制。");
    }
    if (paused && recorder.state === "recording") {
      recorder.pause();
      pauseStartedAt = currentEpoch();
    } else if (!paused && recorder.state === "paused") {
      recorder.resume();
      if (pauseStartedAt !== null) pausedDurationMs += currentEpoch() - pauseStartedAt;
      pauseStartedAt = null;
      frameReady = false;
      firstFrameTimestampUs = null;
      lastFrameHash = "";
    }
    // pause() and resume() change state synchronously. Encoder events are
    // dispatched later and need not block the panel or subsequent commands.
    ipcRenderer.send("video:pause-changed", { id });
  } catch (error) {
    ipcRenderer.send("video:pause-changed", {
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

function withTimeout(promise, timeoutMs, message) {
  let timeout;
  const expired = new Promise((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timeout));
}

ipcRenderer.on("video:stop", async () => {
  try {
    if (recorder && recorder.state !== "inactive") {
      requestedStopEpoch = currentEpoch();
      recorder.stop();
      void stopFrameCapture();
    } else {
      await stopFrameCapture();
      notifyStopped();
    }
  } catch (err) {
    const stopEpoch = requestedStopEpoch || currentEpoch();
    await stopFrameCapture().catch(() => undefined);
    ipcRenderer.send("video:error", err instanceof Error ? err.message : String(err));
    notifyStopped(stopEpoch);
  }
});
