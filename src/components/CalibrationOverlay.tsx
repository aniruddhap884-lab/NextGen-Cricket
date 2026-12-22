import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertCircle,
  Keyboard,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  ShieldAlert,
  VideoOff,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { soundEngine } from '../game/audio';
import {
  CalibrationSession,
  drawPoseSkeleton,
  initPoseLandmarker,
  startPoseVideoLoop,
  type CalibrationBaseline,
  type FramingCheck,
} from '../game/poseTracker';
import type { Handedness } from '../game/types';

interface CalibrationOverlayProps {
  handedness?: Handedness;
  onCalibrated: (stream: MediaStream, baseline: CalibrationBaseline) => void;
  onFallback: () => void;
}

type CameraErrorKind = 'permission_denied' | 'not_found' | 'in_use' | 'unsupported' | 'unknown';
type CameraPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown';

function classifyCameraError(err: unknown): { kind: CameraErrorKind; message: string } {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return {
      kind: 'unsupported',
      message: 'This browser or preview window does not expose webcam access.',
    };
  }

  const name =
    err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  const msg =
    err instanceof Error ? err.message : 'Camera permission was declined or unavailable.';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /denied|permission/i.test(msg)) {
    return {
      kind: 'permission_denied',
      message: 'Chrome remembers your earlier Block decision and hides the camera popup until you re-enable it.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      kind: 'not_found',
      message: 'No front-facing camera was detected on this device.',
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      kind: 'in_use',
      message: 'Your camera is currently busy in another app or browser tab.',
    };
  }
  return {
    kind: 'unknown',
    message: msg,
  };
}

const ERROR_HEADINGS: Record<CameraErrorKind, string> = {
  permission_denied: 'Camera Permission Blocked',
  not_found: 'No Camera Detected',
  in_use: 'Camera Is In Use',
  unsupported: 'Camera Unavailable',
  unknown: 'Could Not Start Camera',
};

const ANDROID_CHROME_STEPS = [
  'Tap the sliders or lock icon at the left edge of Chrome’s address bar.',
  'Open Permissions (or Site settings) from the sheet that appears.',
  'Tap Camera and change it from Block to Allow.',
  'Return to this screen — tracking will auto-retry, or tap Retry Camera.',
];

export function CalibrationOverlay({
  handedness = 'RHB',
  onCalibrated,
  onFallback,
}: CalibrationOverlayProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopStopRef = useRef<(() => void) | null>(null);
  const calibSessionRef = useRef<CalibrationSession>(new CalibrationSession());
  const lockedRef = useRef(false);
  const manualRetryRef = useRef(false);
  const handednessRef = useRef<Handedness>(handedness);
  const onCalibratedRef = useRef(onCalibrated);
  handednessRef.current = handedness;
  onCalibratedRef.current = onCalibrated;

  const [status, setStatus] = useState<'loading' | 'active' | 'error'>('loading');
  const [errorKind, setErrorKind] = useState<CameraErrorKind>('unknown');
  const [errorMsg, setErrorMsg] = useState('');
  const [permissionState, setPermissionState] = useState<CameraPermissionState>('unknown');
  const [retryCount, setRetryCount] = useState(0);
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [showSystemTip, setShowSystemTip] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0); // 0..1
  const [check, setCheck] = useState<FramingCheck>({
    step: 'permission',
    hasPose: false,
    fpsReady: false,
    centered: false,
    upperBodyVisible: false,
    handsVisible: false,
    holdingStill: false,
    hint: 'Camera চালু করে batting tracking ব্যবহার করুন…',
    allReady: false,
    qualityScore: 0,
  });

  const stopStreamAndLoop = useCallback(() => {
    if (loopStopRef.current) {
      loopStopRef.current();
      loopStopRef.current = null;
    }
    if (!lockedRef.current && streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const triggerRetry = useCallback((isManual: boolean) => {
    manualRetryRef.current = isManual;
    setRetryFeedback(null);
    setIsChecking(true);
    setStatus('loading');
    setRetryCount((c) => c + 1);
  }, []);

  const queryPermission = useCallback(async (): Promise<CameraPermissionState> => {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
      return 'unknown';
    }
    try {
      const res = await navigator.permissions.query({ name: 'camera' as PermissionName });
      if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
        return res.state;
      }
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }, []);

  // Main camera + pose landmarker lifecycle (re-runs on retryCount change)
  useEffect(() => {
    let cancelled = false;
    const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();

    async function start() {
      calibSessionRef.current.reset();
      lockedRef.current = false;
      setHoldProgress(0);

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Webcam access is unavailable in this browser.');
        }

        const isMobile =
          /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;

        const withTimeout = <T,>(promise: Promise<T>, label: string): Promise<T> =>
          new Promise<T>((resolve, reject) => {
            const tid = setTimeout(() => {
              activeTimeouts.delete(tid);
              reject(new Error(`${label} timed out. Check camera permission or network, or skip to Swipe/Buttons.`));
            }, 14000);
            activeTimeouts.add(tid);
            promise
              .then((val) => {
                clearTimeout(tid);
                activeTimeouts.delete(tid);
                resolve(val);
              })
              .catch((e) => {
                clearTimeout(tid);
                activeTimeouts.delete(tid);
                reject(e);
              });
          });

        const requestStream = async (): Promise<MediaStream> => {
          try {
            return await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: 'user',
                width: isMobile ? { ideal: 320, max: 360 } : { ideal: 480, max: 640 },
                height: isMobile ? { ideal: 240, max: 270 } : { ideal: 360, max: 480 },
                frameRate: { ideal: 30, min: 15 },
              },
              audio: false,
            });
          } catch (constraintErr) {
            const errName =
              constraintErr && typeof constraintErr === 'object' && 'name' in constraintErr
                ? String((constraintErr as { name: unknown }).name)
                : '';
            if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
              try {
                return await navigator.mediaDevices.getUserMedia({
                  video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } },
                  audio: false,
                });
              } catch {
                return navigator.mediaDevices.getUserMedia({
                  video: true,
                  audio: false,
                });
              }
            }
            throw constraintErr;
          }
        };

        const stream = await withTimeout(requestStream(), 'Camera access');

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await withTimeout(videoRef.current.play(), 'Camera video playback');
        }

        const landmarker = await withTimeout(initPoseLandmarker(), 'Body pose tracker');
        if (cancelled || !videoRef.current) return;

        setPermissionState('granted');
        setRetryFeedback(null);
        setIsChecking(false);
        manualRetryRef.current = false;
        setStatus('active');

        let calibCanvasCtx: CanvasRenderingContext2D | null = null;
        let lastCalibUiMs = 0;
        let lastUiHint = '';
        let lastUiProgress = -1;
        let lastUiAllReady = false;

        const loopHandle = startPoseVideoLoop(
          videoRef.current,
          landmarker,
          (results, stats) => {
            if (cancelled || lockedRef.current) return;
            const video = videoRef.current;
            const canvas = canvasRef.current;
            if (!video || !canvas) return;

            const targetW = Math.min(320, video.videoWidth || 320);
            const targetH = Math.min(240, video.videoHeight || 240);
            if (canvas.width !== targetW || canvas.height !== targetH) {
              canvas.width = targetW;
              canvas.height = targetH;
              calibCanvasCtx = canvas.getContext('2d');
            } else if (!calibCanvasCtx) {
              calibCanvasCtx = canvas.getContext('2d');
            }

            const lm = results.landmarks?.[0] ?? null;
            const evalRes = calibSessionRef.current.update(
              lm,
              stats.timestampMs,
              video.videoWidth,
              video.videoHeight,
              handednessRef.current,
              true
            );

            const uiNow = stats.timestampMs;
            const progressChanged = Math.abs(evalRes.progress - lastUiProgress) >= 0.035;
            if (
              uiNow - lastCalibUiMs >= 80 ||
              evalRes.check.hint !== lastUiHint ||
              evalRes.check.allReady !== lastUiAllReady ||
              progressChanged
            ) {
              lastCalibUiMs = uiNow;
              lastUiHint = evalRes.check.hint;
              lastUiAllReady = evalRes.check.allReady;
              lastUiProgress = evalRes.progress;
              setCheck(evalRes.check);
              setHoldProgress(evalRes.progress);
            }

            if (calibCanvasCtx) {
              drawPoseSkeleton(
                calibCanvasCtx,
                canvas.width,
                canvas.height,
                lm,
                [],
                evalRes.check.handsVisible && evalRes.check.centered ? '#78FF06' : '#38BDF8',
                false,
                true
              );
            }

            if (evalRes.completedBaseline) {
              lockedRef.current = true;
              loopHandle.stop();
              loopStopRef.current = null;
              soundEngine.playCalibLock();
              onCalibratedRef.current(stream, evalRes.completedBaseline);
            }
          },
          45,
          (errMsg) => {
            console.warn('[Calibration] Pose frame error:', errMsg);
          }
        );
        loopStopRef.current = loopHandle.stop;
      } catch (err) {
        if (cancelled) return;
        const classified = classifyCameraError(err);
        const perm = await queryPermission();
        if (cancelled) return;

        setPermissionState(perm === 'unknown' && classified.kind === 'permission_denied' ? 'denied' : perm);
        setErrorKind(classified.kind);
        setErrorMsg(classified.message);
        setIsChecking(false);
        setStatus('error');

        if (manualRetryRef.current) {
          manualRetryRef.current = false;
          setRetryFeedback(
            classified.kind === 'permission_denied'
              ? 'Still blocked — allow Camera in Chrome site settings first, or tap Reload Page.'
              : 'Still unable to access camera. Check the note above and try again.'
          );
        }
      }
    }

    start();

    return () => {
      cancelled = true;
      for (const tid of activeTimeouts) {
        clearTimeout(tid);
      }
      activeTimeouts.clear();
      stopStreamAndLoop();
    };
  }, [queryPermission, retryCount, stopStreamAndLoop]);

  // Real-time permission watcher (Permissions API onchange + tab visibilitychange auto-retry)
  useEffect(() => {
    let active = true;
    let permStatus: PermissionStatus | null = null;

    const handlePermissionChange = () => {
      if (!active || !permStatus) return;
      const next = permStatus.state;
      if (next === 'granted' || next === 'denied' || next === 'prompt') {
        setPermissionState(next);
      }
      if (next === 'granted' && status === 'error') {
        triggerRetry(false);
      }
    };

    const initWatcher = async () => {
      if (typeof navigator === 'undefined' || !navigator.permissions?.query) return;
      try {
        const res = await navigator.permissions.query({ name: 'camera' as PermissionName });
        if (!active) return;
        permStatus = res;
        if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
          setPermissionState(res.state);
        }
        res.addEventListener('change', handlePermissionChange);
      } catch {
        // Older mobile browsers may not support camera permission queries
      }
    };

    const handleVisibility = async () => {
      if (!active || document.visibilityState !== 'visible' || status !== 'error') return;
      const perm = await queryPermission();
      if (!active) return;
      if (perm !== 'unknown') setPermissionState(perm);
      if (perm === 'granted') {
        triggerRetry(false);
      }
    };

    initWatcher();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      if (permStatus) permStatus.removeEventListener('change', handlePermissionChange);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [queryPermission, status, triggerRetry]);

  const ringCirc = 2 * Math.PI * 52;
  const ringOffset = ringCirc * (1 - holdProgress);

  const errorIcon =
    errorKind === 'permission_denied' ? (
      <ShieldAlert className="w-9 h-9 text-amber-400 shrink-0" />
    ) : errorKind === 'not_found' ? (
      <VideoOff className="w-9 h-9 text-amber-400 shrink-0" />
    ) : (
      <AlertCircle className="w-9 h-9 text-amber-400 shrink-0" />
    );

  const statusText =
    permissionState === 'denied'
      ? 'Permission status: Blocked'
      : permissionState === 'granted'
        ? 'Permission status: Allowed'
        : permissionState === 'prompt'
          ? 'Permission status: Ask every time'
          : 'Auto-retry active when you return';

  return (
    <div className="fixed inset-0 z-50 bg-[#070C16]/96 flex items-center justify-center pt-safe pb-safe px-safe overflow-y-auto">
      <div className="w-full max-w-3xl max-h-[calc(var(--app-height,100dvh)-1.5rem)] flex flex-col rounded-2xl border border-white/12 bg-[#0D1628] overflow-y-auto shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Camera className="w-5 h-5 text-[#78FF06] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-2xl leading-none text-white">Stance Calibration</h2>
              <p className="text-[11px] text-slate-400 leading-snug">
                Processed locally on device · Never uploaded
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopStreamAndLoop();
              onFallback();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[42px] rounded-lg border border-white/15 bg-white/5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Keyboard className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Skip Calibration (Swipe / Buttons)</span>
            <span className="sm:hidden">Skip</span>
          </button>
        </div>

        {/* Camera Stage / Scrollable Error Recovery */}
        <div
          className={`relative bg-black ${
            status === 'error'
              ? 'overflow-y-auto bg-[#090F1B]'
              : 'aspect-[4/3] sm:aspect-[16/10] overflow-hidden'
          }`}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover -scale-x-100 opacity-85 ${
              status === 'error' ? 'hidden' : 'block'
            }`}
          />
          <canvas
            ref={canvasRef}
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none ${
              status === 'error' ? 'hidden' : 'block'
            }`}
          />

          {/* Subtle Human Framing Guide */}
          {status === 'active' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className={`w-[38%] h-[78%] rounded-[48%] border-2 border-dashed transition-colors ${
                  check.allReady ? 'border-[#78FF06]' : 'border-white/35'
                }`}
              />
            </div>
          )}

          {/* Hold-Stance Countdown Ring */}
          {status === 'active' && holdProgress > 0.03 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative w-32 h-32 flex items-center justify-center bg-[#090F1B]/72 rounded-full">
                <svg width="120" height="120" className="-rotate-90">
                  <circle
                    cx="60"
                    cy="60"
                    r="52"
                    fill="none"
                    stroke="rgba(255,255,255,0.18)"
                    strokeWidth="6"
                  />
                  <circle
                    cx="60"
                    cy="60"
                    r="52"
                    fill="none"
                    stroke="#78FF06"
                    strokeWidth="6"
                    strokeDasharray={ringCirc}
                    strokeDashoffset={ringOffset}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="absolute font-display text-3xl text-[#78FF06] tabular-nums">
                  {Math.round(holdProgress * 100)}%
                </span>
              </div>
            </div>
          )}

          {/* Loading State */}
          {status === 'loading' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center bg-[#090F1B]/92">
              <div className="w-10 h-10 rounded-full border-2 border-white/20 border-t-[#78FF06] animate-spin" />
              <p className="text-sm font-medium text-slate-200">
                {isChecking ? 'Checking camera permission…' : 'Camera চালু করে batting tracking শুরু হচ্ছে…'}
              </p>
              <p className="text-xs text-slate-400 max-w-sm">
                ফ্রেমে কেবল আপনার batting stance ও হাতের গতি মাপা হয়; কোনো ভিডিও আপলোড বা ফেস রিকগনিশন করা হয় না।
              </p>
              <button
                type="button"
                onClick={() => {
                  stopStreamAndLoop();
                  onFallback();
                }}
                className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg border border-white/15 bg-white/8 text-xs font-semibold text-white hover:bg-white/15 transition-colors cursor-pointer"
              >
                <Keyboard className="w-3.5 h-3.5" />
                Skip Calibration &amp; Use Swipe / Buttons
              </button>
            </div>
          )}

          {/* Error Recovery State (Android Chrome Guide + Auto-Retry) */}
          {status === 'error' && (
            <div className="p-5 sm:p-7 flex flex-col gap-5 bg-[#090F1B]">
              {/* Heading + Status Line */}
              <div className="flex items-start gap-3.5">
                {errorIcon}
                <div className="min-w-0">
                  <h3 className="font-display text-3xl leading-none text-white">
                    {ERROR_HEADINGS[errorKind]}
                  </h3>
                  <p className="text-sm text-slate-300 mt-1.5 leading-relaxed max-w-xl">
                    {errorMsg}
                  </p>
                  <p className="text-xs font-mono-num text-slate-400 mt-2">
                    {statusText}
                    {errorKind === 'permission_denied' ? ' · Auto-retries when allowed' : ''}
                  </p>
                </div>
              </div>

              {/* Android Chrome Step-by-Step Recovery Guide */}
              {errorKind === 'permission_denied' && (
                <div className="rounded-xl border border-white/10 bg-[#0D1628] p-4 sm:p-5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <SlidersHorizontal className="w-4 h-4 text-[#78FF06] shrink-0" />
                    <span>How to re-enable camera in Android Chrome</span>
                  </div>

                  <ol className="divide-y divide-white/8">
                    {ANDROID_CHROME_STEPS.map((step, idx) => (
                      <li key={step} className="py-2.5 first:pt-1 last:pb-0 flex items-start gap-3">
                        <span className="font-mono-num text-xs font-bold text-[#78FF06] w-5 shrink-0 pt-0.5 tabular-nums">
                          0{idx + 1}.
                        </span>
                        <span className="text-sm text-slate-200 leading-snug">{step}</span>
                      </li>
                    ))}
                  </ol>

                  <div className="pt-2 border-t border-white/8">
                    <button
                      type="button"
                      onClick={() => setShowSystemTip((v) => !v)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
                    >
                      {showSystemTip ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      <span>Still blocked? Check Android phone settings</span>
                    </button>
                    {showSystemTip && (
                      <p className="text-xs text-slate-400 leading-relaxed mt-2">
                        Open Android <strong className="text-slate-200">Settings</strong> →{' '}
                        <strong className="text-slate-200">Apps</strong> →{' '}
                        <strong className="text-slate-200">Chrome</strong> →{' '}
                        <strong className="text-slate-200">Permissions</strong> →{' '}
                        <strong className="text-slate-200">Camera</strong> and choose{' '}
                        <strong className="text-slate-200">Allow only while using the app</strong>. If you are inside an embedded app viewer, open this page directly in Chrome.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Contextual hint for non-permission errors */}
              {errorKind === 'in_use' && (
                <div className="rounded-xl border border-white/10 bg-[#0D1628] p-4 text-sm text-slate-300 leading-relaxed">
                  Close any other app or tab using your front camera (video call, camera app, or another browser window), then tap <strong className="text-white">Retry Camera</strong>.
                </div>
              )}

              {errorKind === 'not_found' && (
                <div className="rounded-xl border border-white/10 bg-[#0D1628] p-4 text-sm text-slate-300 leading-relaxed">
                  Make sure your device has a working front camera and is not disabled by a hardware switch or privacy cover. You can still play full matches with keyboard or touch controls.
                </div>
              )}

              {/* Inline retry feedback message */}
              {retryFeedback && (
                <p className="text-xs font-medium text-amber-300 leading-snug" role="status">
                  {retryFeedback}
                </p>
              )}

              {/* Action Buttons (Mobile-friendly >=48px targets) */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                {errorKind !== 'unsupported' && (
                  <button
                    type="button"
                    onClick={() => triggerRetry(true)}
                    disabled={isChecking}
                    className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 py-2.5 rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-sm hover:brightness-105 disabled:opacity-60 transition-all cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-4 h-4 shrink-0 ${isChecking ? 'animate-spin' : ''}`} />
                    <span>Retry Camera</span>
                  </button>
                )}

                {errorKind === 'permission_denied' && (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 text-white font-semibold text-sm hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCw className="w-4 h-4 shrink-0" />
                    <span>Reload Page</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    stopStreamAndLoop();
                    onFallback();
                  }}
                  className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2.5 rounded-lg border border-white/12 text-slate-300 hover:text-white hover:bg-white/5 font-medium text-sm transition-colors cursor-pointer whitespace-nowrap sm:ml-auto"
                >
                  <Keyboard className="w-4 h-4 shrink-0" />
                  <span>Skip · Play With Swipe / Buttons</span>
                </button>
              </div>
            </div>
          )}

          {/* Live Instruction Bar */}
          {status === 'active' && (
            <div className="absolute inset-x-0 bottom-4 flex justify-center px-4 pointer-events-none">
              <div
                className={`px-4 py-2 rounded-lg text-sm font-semibold border ${
                  check.allReady
                    ? 'bg-[#0B2314]/90 border-[#78FF06] text-[#78FF06]'
                    : 'bg-[#090F1B]/86 border-white/15 text-white'
                }`}
              >
                {check.hint}
              </div>
            </div>
          )}
        </div>

        {/* Camera Placement Setup Guide + 4-Step Calibration Progress */}
        {status !== 'error' && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10 border-t border-white/10 bg-[#090F1B]/75 text-[11px] shrink-0">
              {[
                { label: 'Distance', val: '5–7 ft (1.5–2.2m)' },
                { label: 'Height', val: 'Chest / Waist (3–4 ft)' },
                { label: 'Angle', val: 'Straight (0–10° tilt)' },
                { label: 'Lighting', val: 'Bright front light' },
              ].map((spec) => (
                <div key={spec.label} className="px-3 py-2 flex items-center justify-between sm:block">
                  <span className="text-slate-400">{spec.label}</span>
                  <span className="font-mono-num font-semibold text-slate-100 sm:block">{spec.val}</span>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-4 divide-x divide-white/10 border-t border-white/10 text-[11px] sm:text-xs shrink-0">
              {[
                { label: 'Camera', ok: check.fpsReady },
                { label: 'Upper Body', ok: check.upperBodyVisible && check.centered },
                { label: 'Both Hands', ok: check.handsVisible },
                { label: 'Stance Lock', ok: holdProgress > 0.25 && check.holdingStill },
              ].map((item) => (
                <div key={item.label} className="py-2.5 px-1.5 sm:px-3 flex items-center justify-center gap-1 sm:gap-1.5">
                  <CheckCircle2
                    className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${item.ok ? 'text-[#78FF06]' : 'text-slate-600'}`}
                  />
                  <span className={`truncate ${item.ok ? 'text-white font-medium' : 'text-slate-400'}`}>
                    {item.label}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
