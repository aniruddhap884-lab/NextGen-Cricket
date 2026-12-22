import { FilesetResolver, PoseLandmarker, type PoseLandmarkerResult } from '@mediapipe/tasks-vision';

/**
 * Version-pinned, performance-tuned MediaPipe Tasks Vision runtime & model loader.
 *
 * Key optimizations:
 * - Defaults to the lightweight float16 PoseLandmarker Lite model (5.7 MB) on both
 *   desktop and mobile to cut inference time ~40% while keeping full 33-landmark accuracy.
 * - On mobile/Android WebView, defaults to CPU delegate first to avoid WebGL context
 *   contention and synchronous gl.finish() stalls against Three.js WebGLRenderer.
 * - On desktop Chrome, starts with GPU delegate (lite) and monitors rolling inference EMA;
 *   if GPU stalls due to WebGL contention, callers can switch smoothly to CPU via
 *   reinitPoseLandmarkerCpu().
 * - Uses adaptive EMA back-pressure + phase-aware dynamic scheduling so outdated frames
 *   are dropped cleanly and idle/paused game phases spend 0ms on pose inference.
 */
const PINNED_VISION_VERSION = '1.5.0';
const LOCAL_WASM_ROOT = '/mediapipe/wasm';
const PINNED_CDN_WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${PINNED_VISION_VERSION}/wasm`;

const LOCAL_LITE_MODEL = '/mediapipe/models/pose_landmarker_lite.task';
const LOCAL_FULL_MODEL = '/mediapipe/models/pose_landmarker_full.task';
const PINNED_CDN_LITE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const PINNED_CDN_FULL_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

let sharedLandmarker: PoseLandmarker | null = null;
let initPromise: Promise<PoseLandmarker> | null = null;
let activeRuntimeLabel = 'uninitialized';
let activeDelegate: 'GPU' | 'CPU' | 'UNKNOWN' = 'UNKNOWN';
let landmarkerInitStatus: 'uninitialized' | 'loading' | 'ready' | 'error' = 'uninitialized';
let lastInitError: string | null = null;
let lastInferenceError: string | null = null;
let emaInferenceMs = 0;

// Global monotonic clock shared across ALL PoseLandmarker.detectForVideo calls
// so switching from Calibration <video> to gameplay PiP <video> never sends a backward timestamp.
let globalLastTimestampMs = 0;
let globalLoopSeq = 0;
let activeLoopSeq = 0;
let tfliteLogFilterInstalled = false;

/**
 * MediaPipe's Emscripten WASM runtime writes benign C++ stderr notices such as
 * "INFO: Created TensorFlow Lite XNNPACK delegate for CPU." via console.error.
 * Reroute only those harmless informational lines to console.info while leaving
 * every real error untouched.
 */
export function installTfliteInfoConsoleFilter(): void {
  if (tfliteLogFilterInstalled || typeof console === 'undefined') return;
  tfliteLogFilterInstalled = true;

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const first = args[0];
    if (
      typeof first === 'string' &&
      /^(INFO:\s*(Created|Initialized) TensorFlow Lite|Created TensorFlow Lite XNNPACK delegate|I\d{4}\s+[\d:.]+.*xnnpack)/i.test(
        first.trim()
      )
    ) {
      console.info(...args);
      return;
    }
    origError(...args);
  };
}

installTfliteInfoConsoleFilter();

// Cache capability check once (MediaPipe Tasks Vision DOM loaders remain on main thread
// for reliable cross-platform Android WebView + Chrome WebGL support).
export const OFF_MAIN_THREAD_CANVAS_SUPPORTED =
  typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';

export function getActivePoseRuntimeLabel(): string {
  return activeRuntimeLabel;
}

export function getPoseRuntimeStatus() {
  return {
    initStatus: landmarkerInitStatus,
    runtimeLabel: activeRuntimeLabel,
    delegate: activeDelegate,
    lastInitError,
    lastInferenceError,
    emaInferenceMs: Math.round(emaInferenceMs * 10) / 10,
    offscreenCanvasSupported: OFF_MAIN_THREAD_CANVAS_SUPPORTED,
  };
}

export function nextMonotonicPoseTimestamp(candidateMs?: number): number {
  const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const base =
    typeof candidateMs === 'number' && Number.isFinite(candidateMs) && candidateMs > 0
      ? Math.max(perfNow, candidateMs)
      : perfNow;
  const safeTs = base > globalLastTimestampMs ? base : globalLastTimestampMs + 1;
  globalLastTimestampMs = safeTs;
  return safeTs;
}

async function resolveVisionFileset(): Promise<{ vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>; usingLocalWasm: boolean }> {
  try {
    const vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_ROOT);
    return { vision, usingLocalWasm: true };
  } catch (localWasmErr) {
    console.warn('[poseRuntime] Local WASM load failed, falling back to pinned CDN:', localWasmErr);
    const vision = await FilesetResolver.forVisionTasks(PINNED_CDN_WASM_ROOT);
    return { vision, usingLocalWasm: false };
  }
}

export async function initPoseLandmarker(): Promise<PoseLandmarker> {
  if (sharedLandmarker) return sharedLandmarker;
  if (initPromise) return initPromise;

  landmarkerInitStatus = 'loading';
  lastInitError = null;
  emaInferenceMs = 0;

  initPromise = (async () => {
    const { vision, usingLocalWasm } = await resolveVisionFileset();

    const isMobileDevice =
      typeof navigator !== 'undefined' &&
      (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1);

    // On mobile / Android WebView, avoid GPU delegate contention against Three.js WebGLRenderer
    // by starting with the fast local Lite CPU delegate. On desktop Chrome, try local Lite GPU
    // first (lighter than Full model), with smooth automatic CPU fallback if needed.
    const attempts: { url: string; delegate: 'GPU' | 'CPU'; tag: string }[] = isMobileDevice
      ? [
          { url: LOCAL_LITE_MODEL, delegate: 'CPU', tag: 'local-lite-cpu' },
          { url: LOCAL_LITE_MODEL, delegate: 'GPU', tag: 'local-lite-gpu' },
          { url: LOCAL_FULL_MODEL, delegate: 'CPU', tag: 'local-full-cpu' },
          { url: PINNED_CDN_LITE_MODEL, delegate: 'CPU', tag: 'pinned-lite-cpu' },
        ]
      : [
          { url: LOCAL_LITE_MODEL, delegate: 'GPU', tag: 'local-lite-gpu' },
          { url: LOCAL_LITE_MODEL, delegate: 'CPU', tag: 'local-lite-cpu' },
          { url: LOCAL_FULL_MODEL, delegate: 'GPU', tag: 'local-full-gpu' },
          { url: PINNED_CDN_LITE_MODEL, delegate: 'CPU', tag: 'pinned-lite-cpu' },
        ];

    let lastErr: unknown = null;
    for (const cfg of attempts) {
      try {
        sharedLandmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: cfg.url, delegate: cfg.delegate },
          runningMode: 'VIDEO',
          numPoses: 1,
          minPoseDetectionConfidence: 0.35,
          minPosePresenceConfidence: 0.35,
          minTrackingConfidence: 0.3,
        });
        activeRuntimeLabel = `${usingLocalWasm ? 'local-wasm' : 'pinned-wasm'}·${cfg.tag}`;
        activeDelegate = cfg.delegate;
        landmarkerInitStatus = 'ready';
        lastInitError = null;
        return sharedLandmarker;
      } catch (err) {
        lastErr = err;
        console.warn(`[poseRuntime] Init attempt failed (${cfg.tag}):`, err);
      }
    }
    const finalErr = lastErr instanceof Error ? lastErr : new Error('Unable to initialize pose landmarker.');
    lastInitError = finalErr.message;
    landmarkerInitStatus = 'error';
    throw finalErr;
  })().catch((err) => {
    initPromise = null;
    if (landmarkerInitStatus !== 'error') {
      landmarkerInitStatus = 'error';
      lastInitError = err instanceof Error ? err.message : String(err);
    }
    throw err;
  });

  return initPromise;
}

/**
 * Forces a clean switch to the CPU delegate if GPU delegate fails or contends
 * heavily with Three.js WebGL rendering during live detectForVideo() calls.
 */
export async function reinitPoseLandmarkerCpu(): Promise<PoseLandmarker> {
  if (sharedLandmarker && activeDelegate === 'CPU') return sharedLandmarker;
  if (sharedLandmarker) {
    try {
      sharedLandmarker.close();
    } catch {
      // Ignore cleanup errors on broken GPU context
    }
    sharedLandmarker = null;
  }
  initPromise = null;
  landmarkerInitStatus = 'loading';
  lastInitError = null;
  emaInferenceMs = 0;

  const { vision, usingLocalWasm } = await resolveVisionFileset();

  const cpuAttempts = [
    { url: LOCAL_LITE_MODEL, tag: 'local-lite-cpu' },
    { url: LOCAL_FULL_MODEL, tag: 'local-full-cpu' },
    { url: PINNED_CDN_LITE_MODEL, tag: 'pinned-lite-cpu' },
  ];

  let lastErr: unknown = null;
  for (const cfg of cpuAttempts) {
    try {
      sharedLandmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: cfg.url, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.35,
        minPosePresenceConfidence: 0.35,
        minTrackingConfidence: 0.3,
      });
      activeRuntimeLabel = `${usingLocalWasm ? 'local-wasm' : 'pinned-wasm'}·${cfg.tag}`;
      activeDelegate = 'CPU';
      landmarkerInitStatus = 'ready';
      lastInitError = null;
      return sharedLandmarker;
    } catch (err) {
      lastErr = err;
    }
  }
  const finalErr = lastErr instanceof Error ? lastErr : new Error('CPU pose fallback failed.');
  lastInitError = finalErr.message;
  landmarkerInitStatus = 'error';
  throw finalErr;
}

export interface VideoPoseLoopStats {
  timestampMs: number;
  inferenceMs: number;
  emaInferenceMs: number;
  targetIntervalMs: number;
  frameAgeMs: number;
  droppedFrames: number;
  lastError: string | null;
  loopSessionId: number;
}

export interface PoseLoopHandle {
  stop: () => void;
  sessionId: number;
}

type VfcMeta = {
  mediaTime?: number;
  presentedFrames?: number;
};

type VfcVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: VfcMeta) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

/**
 * Controlled, adaptive single-frame camera inference loop decoupled from React renders.
 *
 * Guarantees:
 * - Strictly monotonic timestamps across video elements & Android WebView resets
 * - Never queues outdated frames; drops frames whenever inference is busy or under back-pressure
 * - Phase-aware pacing via optional `getDynamicIntervalMs()` (return null to skip completely)
 * - Adaptive EMA pacing prevents MediaPipe from starving Three.js RAF on slower hardware
 * - Cancels prior sessions automatically when a new loop starts
 */
export function startPoseVideoLoop(
  video: HTMLVideoElement,
  landmarker: PoseLandmarker,
  onFrameResult: (result: PoseLandmarkerResult, stats: VideoPoseLoopStats) => void,
  minIntervalMs = 34,
  onError?: (errMessage: string) => void,
  getDynamicIntervalMs?: () => number | null
): PoseLoopHandle {
  const mySessionId = ++globalLoopSeq;
  activeLoopSeq = mySessionId;

  let active = true;
  let lastVideoTime = -1;
  let lastPresentedFrames = -1;
  let lastProcessedWallMs = 0;
  let lastSeenFrameTs = 0;
  let droppedFrames = 0;
  let vfcId: number | null = null;
  let rafId: number | null = null;
  let watchTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveErrors = 0;
  let inFlight = false;
  let localEmaMs = 0;

  const isStillCurrent = () => active && activeLoopSeq === mySessionId;

  const processFrame = (meta?: VfcMeta) => {
    if (!isStillCurrent() || inFlight) return;
    if (
      !video ||
      video.ended ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return;
    }

    // Phase-aware gating: skip inference completely during paused / break / locked screens
    const requestedInterval = getDynamicIntervalMs ? getDynamicIntervalMs() : minIntervalMs;
    if (requestedInterval === null) {
      return;
    }

    const wallNow = performance.now();

    // Deduplicate identical video frames cleanly across Chrome & Android WebView
    const currentMediaTime = Number.isFinite(video.currentTime) ? video.currentTime : -1;
    const presentedFrames = typeof meta?.presentedFrames === 'number' ? meta.presentedFrames : -1;

    if (presentedFrames >= 0) {
      if (presentedFrames === lastPresentedFrames) return;
      lastPresentedFrames = presentedFrames;
    } else if (currentMediaTime > 0) {
      if (currentMediaTime === lastVideoTime) return;
      lastVideoTime = currentMediaTime;
    }

    // Adaptive back-pressure: stay responsive during active swing windows (<=65ms)
    // and give Three.js maximum headroom during idle/ready/result phases.
    const isHighPriority = requestedInterval <= 65;
    const adaptiveFloor =
      localEmaMs > 0
        ? isHighPriority
          ? Math.min(110, localEmaMs * 1.4)
          : Math.min(180, localEmaMs * 2.05)
        : 0;
    const targetIntervalMs = Math.max(requestedInterval, adaptiveFloor);

    if (lastProcessedWallMs > 0 && wallNow - lastProcessedWallMs < targetIntervalMs) {
      droppedFrames += 1;
      return;
    }

    const ts = nextMonotonicPoseTimestamp(wallNow);
    const frameAgeMs = lastSeenFrameTs > 0 ? Math.max(0, ts - lastSeenFrameTs) : 0;
    lastSeenFrameTs = ts;
    lastProcessedWallMs = wallNow;

    inFlight = true;
    const t0 = performance.now();
    try {
      const result = landmarker.detectForVideo(video, ts);
      const inferenceMs = Math.max(0.1, performance.now() - t0);
      localEmaMs = localEmaMs === 0 ? inferenceMs : localEmaMs * 0.78 + inferenceMs * 0.22;
      emaInferenceMs = localEmaMs;
      consecutiveErrors = 0;
      lastInferenceError = null;

      onFrameResult(result, {
        timestampMs: ts,
        inferenceMs,
        emaInferenceMs: localEmaMs,
        targetIntervalMs,
        frameAgeMs,
        droppedFrames,
        lastError: null,
        loopSessionId: mySessionId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastInferenceError = msg;
      consecutiveErrors += 1;
      if (consecutiveErrors <= 3 || consecutiveErrors % 30 === 0) {
        console.warn(`[poseRuntime] detectForVideo error (session #${mySessionId}, count=${consecutiveErrors}):`, msg);
      }
      if (/timestamp|monotonic/i.test(msg)) {
        globalLastTimestampMs = Math.max(globalLastTimestampMs, ts) + 34;
      }
      onError?.(msg);
    } finally {
      inFlight = false;
    }
  };

  const clearScheduled = () => {
    const vfcVideo = video as VfcVideo;
    if (vfcId !== null && typeof vfcVideo.cancelVideoFrameCallback === 'function') {
      try {
        vfcVideo.cancelVideoFrameCallback(vfcId);
      } catch {
        // Ignore if element was detached
      }
      vfcId = null;
    }
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (watchTimer !== null) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
  };

  const vfcVideo = video as VfcVideo;
  const supportsVfc = typeof vfcVideo.requestVideoFrameCallback === 'function';

  const scheduleNextRaf = () => {
    if (!isStillCurrent() || rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!isStillCurrent()) return;
      try {
        processFrame();
      } finally {
        if (isStillCurrent()) {
          scheduleNextRaf();
        }
      }
    });
  };

  if (supportsVfc) {
    let lastVfcWallMs = performance.now();
    const onVfc = (_now: number, meta: VfcMeta) => {
      vfcId = null;
      if (!isStillCurrent()) return;
      lastVfcWallMs = performance.now();
      try {
        processFrame(meta);
      } finally {
        if (isStillCurrent() && vfcVideo.requestVideoFrameCallback) {
          vfcId = vfcVideo.requestVideoFrameCallback(onVfc);
        }
      }
    };
    vfcId = vfcVideo.requestVideoFrameCallback!(onVfc);

    // Gentle watchdog: Android WebView sometimes pauses requestVideoFrameCallback when switching layouts/PiP.
    const armWatchdog = () => {
      if (!isStillCurrent()) return;
      watchTimer = setTimeout(() => {
        watchTimer = null;
        if (!isStillCurrent()) return;
        if (performance.now() - lastVfcWallMs > 480) {
          processFrame();
          if (vfcId === null && vfcVideo.requestVideoFrameCallback) {
            vfcId = vfcVideo.requestVideoFrameCallback(onVfc);
          }
        }
        armWatchdog();
      }, 420);
    };
    armWatchdog();
  } else {
    scheduleNextRaf();
  }

  return {
    sessionId: mySessionId,
    stop: () => {
      active = false;
      clearScheduled();
    },
  };
}
