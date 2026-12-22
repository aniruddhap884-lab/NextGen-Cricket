import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pause,
  Volume2,
  VolumeX,
  Play,
  RotateCcw,
  Home,
  Flame,
  Crosshair,
  Flag,
  Camera,
  RefreshCw,
  AlertTriangle,
  Radar,
  Trophy,
} from 'lucide-react';
import { soundEngine } from '../game/audio';
import {
  MIN_SWING_FLIGHT_PROGRESS,
  createEmptyShotDebugInfo,
  getShotResolutionProgress,
  predictBallContactTimeMs,
  type ShotExecutionDebugInfo,
} from '../game/battingPipeline';
import { loadBowlerSprites } from '../game/bowlerSprites';
import {
  bowlingScreenZ,
  getPitchGeom,
  projectPitch,
  renderFrame,
  screenToPitch,
  type Particle,
  type RenderState,
  type StumpDebris,
} from '../game/canvasRenderer';
import { createCricket3DScene, type Cricket3DController } from '../game/cricket3DScene';
import { projectAllFieldersForView } from '../game/field/fieldProjection';
import { FIELD_DIMENSIONS, buildSharedFieldState } from '../game/field/fieldState';
import type { SceneDebugSnapshot } from '../game/field/fieldValidation';
import {
  FIELD_PRESETS,
  SHOTS,
  formatOvers,
  getShotDef,
  getStadium,
  getTeam,
} from '../game/data';
import {
  applyBallOutcome,
  createInningsState,
  getEffectiveMaxWickets,
  mapSwipeToShot,
  resolveMatchOutcome,
  resolveUmpireSignal,
  type BatterStats,
  type InningsState,
} from '../game/matchEngine';
import {
  buildPlayerDelivery,
  classifyLength,
  classifyLine,
  evaluateShot,
  generateDelivery,
  simulateBotShot,
} from '../game/physics';
import {
  BowlingMotionDetector,
  DebouncedQualityMonitor,
  SwingMotionDetector,
  TrackingDiagnosticsTracker,
  drawPoseSkeleton,
  getActivePoseRuntimeLabel,
  getPoseRuntimeStatus,
  initPoseLandmarker,
  reinitPoseLandmarkerCpu,
  shouldTriggerRecalibration,
  startPoseVideoLoop,
  type BattingCommand,
  type CalibrationBaseline,
  type TrackingDiagnosticsSnapshot,
} from '../game/poseTracker';
import type {
  BallRecord,
  BowlingSide,
  BowlingStyle,
  ControlMode,
  DeliveryKind,
  DeliverySpec,
  FieldPresetId,
  Handedness,
  InningsRole,
  MatchConfig,
  MatchResultSummary,
  SettingsState,
  ShotIntentClass,
  ShotOutcome,
  ShotZone,
  UmpireSignal,
} from '../game/types';
import { CalibrationOverlay } from './CalibrationOverlay';
import { WagonWheel } from './WagonWheel';

interface MatchViewProps {
  config: MatchConfig;
  settings: SettingsState;
  cameraEnabled: boolean;
  onUpdateSettings: (patch: Partial<SettingsState>) => void;
  onComplete: (result: MatchResultSummary) => void;
  onExit: () => void;
  onRestart: () => void;
}

const BOWL_DELIVERIES: { kind: DeliveryKind; label: string; style: BowlingStyle }[] = [
  { kind: 'fast', label: 'Seam Up', style: 'fast' },
  { kind: 'inswing', label: 'Inswing', style: 'fast' },
  { kind: 'outswing', label: 'Outswing', style: 'fast' },
  { kind: 'yorker', label: 'Yorker', style: 'fast' },
  { kind: 'bouncer', label: 'Bouncer', style: 'fast' },
  { kind: 'off_spin', label: 'Off-Break', style: 'spin' },
  { kind: 'leg_spin', label: 'Leg-Break', style: 'spin' },
  { kind: 'googly', label: 'Googly', style: 'spin' },
];

function triggerHaptic(pattern: number | number[]) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore on unsupported browsers
  }
}

/**
 * Translates real bowling speed (kph) into thrilling yet playable POV flight duration.
 */
function computeFlightDuration(d: DeliverySpec | null, difficulty: SettingsState['difficulty']): number {
  if (!d) return 0.62;
  const diffScale = difficulty === 'legend' ? 0.86 : difficulty === 'pro' ? 1.0 : 1.16;
  if (d.style === 'spin') {
    const spinBase = 0.96 - ((d.speedKph - 80) / 24) * 0.14;
    return Math.max(0.68, spinBase * diffScale);
  }
  const fastBase = 0.68 - ((d.speedKph - 125) / 30) * 0.16;
  return Math.max(0.46, Math.min(0.76, fastBase * diffScale));
}

function getShotDirectionLabel(radarAngle: number, handedness: SettingsState['handedness']): string {
  const abs = Math.abs(radarAngle);
  if (abs <= 16) return 'DOWN THE GROUND';
  const offSide = handedness === 'RHB' ? radarAngle > 0 : radarAngle < 0;
  if (offSide) {
    if (abs <= 58) return 'EXTRA COVER';
    if (abs <= 105) return 'DEEP POINT';
    return 'THIRD MAN';
  }
  if (abs <= 58) return 'MID-WICKET';
  if (abs <= 105) return 'SQUARE LEG';
  return 'FINE LEG';
}

export function MatchView({
  config,
  settings,
  cameraEnabled,
  onUpdateSettings,
  onComplete,
  onExit,
  onRestart,
}: MatchViewProps) {
  const stadium = getStadium(config.stadiumId);
  const playerTeam = getTeam(config.playerTeamId);
  const opponentTeam = getTeam(config.opponentTeamId);
  const effectiveMaxWkts = getEffectiveMaxWickets(config.wicketsLimit);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const threeMountRef = useRef<HTMLDivElement | null>(null);
  const threeCtrlRef = useRef<Cricket3DController | null>(null);
  const renderStateRef = useRef<RenderState | null>(null);
  const [threeAvailable, setThreeAvailable] = useState(true);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);

  // Camera & Pose Tracking refs
  const camStreamRef = useRef<MediaStream | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baselineRef = useRef<CalibrationBaseline | null>(null);
  const detectorRef = useRef<SwingMotionDetector>(new SwingMotionDetector());
  const bowlDetectorRef = useRef<BowlingMotionDetector>(new BowlingMotionDetector());
  const qualityMonitorRef = useRef<DebouncedQualityMonitor>(new DebouncedQualityMonitor());
  const diagTrackerRef = useRef<TrackingDiagnosticsTracker>(new TrackingDiagnosticsTracker());
  const cameraReleaseQualityRef = useRef<number | null>(null);
  const lastPaceUiTsRef = useRef<number>(0);
  const lastConfUiTsRef = useRef<number>(0);
  const lastDiagUiTsRef = useRef<number>(0);
  const bowlPaceBarRef = useRef<HTMLDivElement | null>(null);
  const bowlKphTextRef = useRef<HTMLSpanElement | null>(null);
  const bowlPromptKphRef = useRef<HTMLSpanElement | null>(null);
  const swingPowerBarRef = useRef<HTMLDivElement | null>(null);
  const swingPhaseTextRef = useRef<HTMLSpanElement | null>(null);
  const pipCanvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const pipCanvasElRef = useRef<HTMLCanvasElement | null>(null);
  const lastBarPctRef = useRef<number>(-1);
  const lastBarColorRef = useRef<string>('');
  const lastPhaseLabelRef = useRef<string>('');
  const lastPhaseColorRef = useRef<string>('');
  const celebratedMilestonesRef = useRef<Set<string>>(new Set());
  const boundaryStreakRef = useRef<{ boundaries: number; sixes: number; wickets: number }>({
    boundaries: 0,
    sixes: 0,
    wickets: 0,
  });
  const showPipRef = useRef<boolean>(true);
  const cameraActiveRef = useRef<boolean>(false);
  const lastKphRef = useRef<number>(112);
  const lastHighPaceRef = useRef<boolean>(false);
  const cameraPermRef = useRef<string>('unknown');
  const cameraLastErrRef = useRef<string | null>(null);
  const poseRafRef = useRef<number | null>(null);
  const stopPoseLoopRef = useRef<(() => void) | null>(null);
  const poseSessionRef = useRef<number>(0);
  const hitstopRef = useRef<number>(0);
  const outOfFrameMsRef = useRef<number>(0);
  const lostTrackingMsRef = useRef<number>(0);
  const flightTrackingLostRef = useRef<boolean>(false);
  const recoverInFrameMsRef = useRef<number>(0);
  const outPausedUiRef = useRef<boolean>(false);
  const ballSeqRef = useRef<number>(1);
  const resolvedBallSeqRef = useRef<number>(0);
  const showDebugOverlayRef = useRef<boolean>(false);
  const cameraInvertXRef = useRef<boolean>(Boolean(settings.cameraInvertX));
  const lastSwingDxRef = useRef<number | null>(null);
  const flightStartMsRef = useRef<number>(0);
  const lastPoseCallbackWallMsRef = useRef<number>(0);
  const cpuFallbackInFlightRef = useRef<boolean>(false);
  const predictedContactTimeMsRef = useRef<number>(0);
  const shotDebugRef = useRef<ShotExecutionDebugInfo>(createEmptyShotDebugInfo(1));

  // Touch Swipe Batting & Pitch Drag-to-Aim refs
  const swipeRef = useRef<{ pointerId: number; x: number; y: number; t: number; fired: boolean } | null>(null);
  const aimDragPointerRef = useRef<number | null>(null);
  const bowlingRunupRef = useRef<number>(0);

  const initialControlMode: ControlMode = cameraEnabled
    ? 'camera'
    : settings.controlMode === 'buttons'
      ? 'buttons'
      : 'swipe';

  const [controlMode, setControlMode] = useState<ControlMode>(initialControlMode);
  const controlModeRef = useRef<ControlMode>(initialControlMode);
  controlModeRef.current = controlMode;
  const [showCalibration, setShowCalibration] = useState(initialControlMode === 'camera');
  const [cameraActive, setCameraActive] = useState(false);
  const [showPip, setShowPip] = useState(true);
  const [showFieldRadar, setShowFieldRadar] = useState(false);
  const [showDebugOverlay, setShowDebugOverlay] = useState(false);
  const [sceneDebugSnap, setSceneDebugSnap] = useState<SceneDebugSnapshot | null>(null);
  const [diagSnapshot, setDiagSnapshot] = useState<TrackingDiagnosticsSnapshot | null>(null);
  const [shotDebugSnap, setShotDebugSnap] = useState<ShotExecutionDebugInfo>(() =>
    createEmptyShotDebugInfo(1)
  );
  const [recalSuggestedMsg, setRecalSuggestedMsg] = useState<string | null>(null);
  const [lastCamSwing, setLastCamSwing] = useState<string | null>(null);
  const [camSwingFlash, setCamSwingFlash] = useState<string | null>(null);
  const [milestoneBanner, setMilestoneBanner] = useState<{
    kind: 'fifty' | 'hundred' | 'streak';
    title: string;
    subtitle: string;
  } | null>(null);
  const [lastCamBowl, setLastCamBowl] = useState<string | null>(null);
  const [camHighPace, setCamHighPace] = useState(false);
  const [camHealth, setCamHealth] = useState<'GOOD' | 'LOW' | 'LOST'>('LOST');
  const [camHint, setCamHint] = useState<string>('Ready — keep your stance');
  const [outOfPositionBanner, setOutOfPositionBanner] = useState<{
    active: boolean;
    command: string;
  }>({ active: false, command: '' });

  // Unified cricket innings engine state (single source of truth)
  const inningsStateRef = useRef<InningsState>(
    createInningsState(config.role === 'batting' ? playerTeam.short : opponentTeam.short)
  );
  const [strikerUi, setStrikerUi] = useState<BatterStats>(() => inningsStateRef.current.striker);
  const [nonStrikerUi, setNonStrikerUi] = useState<BatterStats>(() => inningsStateRef.current.nonStriker);
  const [extrasUi, setExtrasUi] = useState(0);
  const [inningsEndReason, setInningsEndReason] = useState<InningsState['endReason']>(null);

  // React UI state
  const [role, setRole] = useState<InningsRole>(config.role);
  const [inningsNum, setInningsNum] = useState<1 | 2>(1);
  const [inningsBreak, setInningsBreak] = useState<{
    title: string;
    firstScore: string;
    endLabel: string;
    target: number;
    nextRole: InningsRole;
  } | null>(null);
  const [paused, setPaused] = useState(false);

  const [playerRuns, setPlayerRuns] = useState(0);
  const [playerWickets, setPlayerWickets] = useState(0);
  const [playerBalls, setPlayerBalls] = useState(0);

  const [opponentRuns, setOpponentRuns] = useState(0);
  const [opponentWickets, setOpponentWickets] = useState(0);
  const [opponentBalls, setOpponentBalls] = useState(0);

  const [targetRuns, setTargetRuns] = useState<number | null>(config.targetRuns ?? null);
  const [ballLog, setBallLog] = useState<BallRecord[]>([]);
  const [fieldPreset, setFieldPreset] = useState<FieldPresetId>(config.fieldPreset);
  const [lofted, setLofted] = useState(false);
  const [netsFilter, setNetsFilter] = useState<'mixed' | 'fast' | 'spin'>(config.netsFilter ?? 'mixed');

  const [currentDelivery, setCurrentDelivery] = useState<DeliverySpec | null>(null);
  const [lastOutcome, setLastOutcome] = useState<ShotOutcome | null>(null);
  const [commentary, setCommentary] = useState<string>(
    config.mode === 'nets'
      ? 'Nets session ready. Swing, swipe on pitch, or tap shot buttons!'
      : `${stadium.name} · ${stadium.pitchLabel}. Match underway!`
  );
  const timingMarkerRef = useRef<HTMLDivElement | null>(null);
  const releaseNeedleRef = useRef<HTMLDivElement | null>(null);
  const [phaseUi, setPhaseUi] = useState<RenderState['phase']>(
    config.role === 'batting' ? 'ready' : 'bowling_target'
  );

  // Bowling UI state
  const [bowlingSide, setBowlingSide] = useState<BowlingSide>('over');
  const [selectedBowlKind, setSelectedBowlKind] = useState<DeliveryKind>('yorker');
  const [bowlReleaseSweetSpot, setBowlReleaseSweetSpot] = useState(false);
  const [bowlCueText, setBowlCueText] = useState<'BOWL!' | null>(null);
  const [showBowlTelemetry, setShowBowlTelemetry] = useState(false);
  const [bowlAimTag, setBowlAimTag] = useState('YORKER · OFF STUMP');
  const releaseDirRef = useRef<1 | -1>(1);
  const releaseValRef = useRef<number>(0.15);

  const simRef = useRef<{
    phase: RenderState['phase'];
    phaseTimer: number;
    phaseDuration: number;
    delivery: DeliverySpec | null;
    outcome: ShotOutcome | null;
    pendingResolution: {
      deliveryId: number;
      outcome: ShotOutcome;
      delivery: DeliverySpec;
      resolveAtProg: number;
    } | null;
    shotTriggered: boolean;
    ballResolved: boolean;
    inningsLocked: boolean;
    inningsTransitioned: boolean;
    activeShotZone: ShotZone | null;
    activeLofted: boolean;
    swingAnim: number;
    bouncePlayed: boolean;
    footstepIdx: number;
    umpireSignal: RenderState['umpireSignal'];
    umpireAnim: number;
    shake: number;
    flashAlpha: number;
    particles: Particle[];
    stumpDebris: StumpDebris[];
    stumpsBroken: boolean;
    targetX: number;
    targetZ: number;
    hoverX: number | null;
    hoverZ: number | null;
    pendingFinish: boolean;
    playerRuns: number;
    playerWickets: number;
    playerBalls: number;
    opponentRuns: number;
    opponentWickets: number;
    opponentBalls: number;
    targetRuns: number | null;
    role: InningsRole;
    inningsNum: 1 | 2;
    ballLog: BallRecord[];
    bowlingSide: BowlingSide;
    selectedBowlKind: DeliveryKind;
    netsFilter: 'mixed' | 'fast' | 'spin';
    fieldPreset: FieldPresetId;
    lofted: boolean;
    paused: boolean;
    calibrating: boolean;
    inningsBreak: boolean;
    outOfPosition: boolean;
    handedness: SettingsState['handedness'];
    opponentHandedness: Handedness;
    difficulty: SettingsState['difficulty'];
    showBounceRing: boolean;
  }>({
    phase: config.role === 'batting' ? 'ready' : 'bowling_target',
    phaseTimer: 0,
    phaseDuration: 0.9,
    delivery: null,
    outcome: null,
    pendingResolution: null,
    shotTriggered: false,
    ballResolved: false,
    inningsLocked: false,
    inningsTransitioned: false,
    activeShotZone: null,
    activeLofted: false,
    swingAnim: 0,
    bouncePlayed: false,
    footstepIdx: 0,
    umpireSignal: 'idle',
    umpireAnim: 0,
    shake: 0,
    flashAlpha: 0,
    particles: [],
    stumpDebris: [],
    stumpsBroken: false,
    targetX: 0.14,
    targetZ: 0.88,
    hoverX: null,
    hoverZ: null,
    pendingFinish: false,
    playerRuns: 0,
    playerWickets: 0,
    playerBalls: 0,
    opponentRuns: 0,
    opponentWickets: 0,
    opponentBalls: 0,
    targetRuns: config.targetRuns ?? null,
    role: config.role,
    inningsNum: 1,
    ballLog: [],
    bowlingSide: 'over',
    selectedBowlKind: 'yorker',
    netsFilter: config.netsFilter ?? 'mixed',
    fieldPreset: config.fieldPreset,
    lofted: false,
    paused: false,
    calibrating: initialControlMode === 'camera',
    inningsBreak: false,
    outOfPosition: false,
    handedness: settings.handedness,
    opponentHandedness: inningsStateRef.current.striker.handedness,
    difficulty: settings.difficulty,
    showBounceRing: settings.showBounceRing,
  });

  const stopCameraResources = useCallback(() => {
    poseSessionRef.current += 1;
    if (stopPoseLoopRef.current) {
      stopPoseLoopRef.current();
      stopPoseLoopRef.current = null;
    }
    if (poseRafRef.current !== null) {
      cancelAnimationFrame(poseRafRef.current);
      poseRafRef.current = null;
    }
    if (camStreamRef.current) {
      camStreamRef.current.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
    }
    if (pipVideoRef.current) {
      pipVideoRef.current.srcObject = null;
    }
    outPausedUiRef.current = false;
    simRef.current.outOfPosition = false;
    cameraActiveRef.current = false;
    cpuFallbackInFlightRef.current = false;
    lastPoseCallbackWallMsRef.current = 0;
    lastHighPaceRef.current = false;
    setCamHighPace(false);
    setOutOfPositionBanner({ active: false, command: '' });
    setCameraActive(false);
  }, []);

  // Load 2D fallback assets only when WebGL 3D is unavailable
  useEffect(() => {
    if (threeAvailable) return;
    loadBowlerSprites();
    const img = new Image();
    img.src = stadium.image;
    bgImgRef.current = img;
  }, [stadium.image, threeAvailable]);

  useEffect(() => {
    simRef.current.handedness = settings.handedness;
    simRef.current.difficulty = settings.difficulty;
    simRef.current.showBounceRing = settings.showBounceRing;
    cameraInvertXRef.current = Boolean(settings.cameraInvertX);
    soundEngine.configure(settings.soundEnabled, settings.crowdEnabled);
  }, [settings]);

  useEffect(() => {
    simRef.current.fieldPreset = fieldPreset;
  }, [fieldPreset]);

  useEffect(() => {
    simRef.current.lofted = lofted;
  }, [lofted]);

  useEffect(() => {
    simRef.current.bowlingSide = bowlingSide;
  }, [bowlingSide]);

  useEffect(() => {
    simRef.current.selectedBowlKind = selectedBowlKind;
  }, [selectedBowlKind]);

  useEffect(() => {
    simRef.current.netsFilter = netsFilter;
  }, [netsFilter]);

  useEffect(() => {
    simRef.current.paused = paused;
  }, [paused]);

  useEffect(() => {
    simRef.current.calibrating = showCalibration;
  }, [showCalibration]);

  useEffect(() => {
    simRef.current.inningsBreak = Boolean(inningsBreak);
  }, [inningsBreak]);

  useEffect(() => {
    showDebugOverlayRef.current = showDebugOverlay;
    if (!showDebugOverlay) {
      setSceneDebugSnap(null);
      return;
    }
    const refreshDebug = () => {
      const snap = threeCtrlRef.current?.getDebugSnapshot?.() ?? null;
      setSceneDebugSnap(snap);
      setShotDebugSnap(shotDebugRef.current);
    };
    refreshDebug();
    const timer = window.setInterval(refreshDebug, 200);
    return () => window.clearInterval(timer);
  }, [showDebugOverlay]);

  // Ambient stadium crowd audio + cleanup camera tracks & animations on unmount / pagehide
  useEffect(() => {
    soundEngine.configure(settings.soundEnabled, settings.crowdEnabled);
    soundEngine.startAmbientCrowd();
    const handlePageHide = () => {
      stopCameraResources();
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      simRef.current.inningsLocked = true;
      simRef.current.umpireSignal = 'idle';
      simRef.current.umpireAnim = 0;
      soundEngine.stopAmbientCrowd();
      stopCameraResources();
    };
  }, [stopCameraResources]);

  const spawnBurst = useCallback((x: number, y: number, color: string, count: number, speed = 170) => {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = (0.35 + Math.random() * 0.85) * speed;
      simRef.current.particles.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 40,
        life: 0.42 + Math.random() * 0.4,
        maxLife: 0.82,
        size: 2.2 + Math.random() * 3.2,
        color,
      });
    }
  }, []);

  const shatterStumps = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const g = getPitchGeom(canvas.clientWidth, canvas.clientHeight);
    const p = projectPitch(g, 0, 0.99);
    simRef.current.stumpsBroken = true;
    simRef.current.stumpDebris = [
      { x: p.px - 10, y: p.py - 56, vx: -135, vy: -210, rot: 0, vrot: -10, w: 18, h: 4.5, color: '#FF5722' },
      { x: p.px + 10, y: p.py - 56, vx: 165, vy: -185, rot: 0.4, vrot: 12, w: 18, h: 4.5, color: '#FF5722' },
      { x: p.px + 2, y: p.py - 40, vx: 95, vy: -155, rot: 0.2, vrot: 8, w: 6, h: 38, color: '#F3D299' },
    ];
    spawnBurst(p.px, p.py - 40, '#FDE68A', 16, 180);
  }, [spawnBurst]);

  const finishMatch = useCallback(
    (
      finalPlayerRuns: number,
      finalPlayerWkts: number,
      finalPlayerBalls: number,
      finalOppRuns: number,
      finalOppWkts: number,
      finalOppBalls: number,
      log: BallRecord[]
    ) => {
      if (simRef.current.pendingFinish) return;
      simRef.current.pendingFinish = true;
      simRef.current.inningsLocked = true;
      swipeRef.current = null;

      const summary = resolveMatchOutcome(
        config,
        playerTeam.name,
        opponentTeam.name,
        finalPlayerRuns,
        finalPlayerWkts,
        finalPlayerBalls,
        finalOppRuns,
        finalOppWkts,
        finalOppBalls,
        simRef.current.role,
        simRef.current.inningsNum,
        log
      );

      if (summary.didWin) {
        soundEngine.playCrowdCheer('win');
      }

      onComplete(summary);
    },
    [config, onComplete, opponentTeam.name, playerTeam.name]
  );

  const commitOutcome = useCallback(
    (outcome: ShotOutcome, delivery: DeliverySpec) => {
      const s = simRef.current;
      // Atomic single-resolution, sequence-deduped & innings-completion guard:
      // prevents duplicate dismissals, repeated umpire signals, or extra runs after all-out / target chased.
      if (
        s.ballResolved ||
        s.inningsLocked ||
        s.pendingFinish ||
        resolvedBallSeqRef.current === ballSeqRef.current
      ) {
        return;
      }
      resolvedBallSeqRef.current = ballSeqRef.current;
      s.ballResolved = true;
      s.shotTriggered = true;
      s.pendingResolution = null;
      swipeRef.current = null;

      const prevStriker = inningsStateRef.current.striker;
      const activeMaxOvers = config.mode === 'nets' ? 99 : config.overs;
      const activeTeamShort = s.role === 'batting' ? playerTeam.short : opponentTeam.short;
      const res = applyBallOutcome(
        inningsStateRef.current,
        outcome,
        delivery,
        s.role,
        activeTeamShort,
        activeMaxOvers,
        config.wicketsLimit,
        s.targetRuns
      );
      if (!res.recorded || !res.record) return;
      inningsStateRef.current = res.next;

      const normalizedOutcome: ShotOutcome =
        res.record.dismissal === null && outcome.dismissal !== null
          ? { ...outcome, dismissal: null }
          : outcome;

      // Single source of truth for umpire presentation derived strictly from resolved outcome
      const nextUmpireSignal: UmpireSignal = resolveUmpireSignal(normalizedOutcome);

      s.outcome = normalizedOutcome;
      s.phase = 'result';
      s.phaseTimer = 0;
      s.umpireSignal = nextUmpireSignal;
      s.umpireAnim = 0;

      // Detect authentic cricket batting milestones (50, 100) and hot streaks
      let nextMilestone: { kind: 'fifty' | 'hundred' | 'streak'; title: string; subtitle: string } | null = null;
      const isDead = Boolean(normalizedOutcome.isDeadBall);
      if (!isDead) {
        if (normalizedOutcome.isSix) {
          boundaryStreakRef.current.sixes += 1;
          boundaryStreakRef.current.boundaries += 1;
          boundaryStreakRef.current.wickets = 0;
        } else if (normalizedOutcome.isFour) {
          boundaryStreakRef.current.sixes = 0;
          boundaryStreakRef.current.boundaries += 1;
          boundaryStreakRef.current.wickets = 0;
        } else if (res.record.dismissal) {
          boundaryStreakRef.current.sixes = 0;
          boundaryStreakRef.current.boundaries = 0;
          boundaryStreakRef.current.wickets += 1;
        } else {
          boundaryStreakRef.current.sixes = 0;
          boundaryStreakRef.current.boundaries = 0;
          boundaryStreakRef.current.wickets = 0;
        }
      }

      const canvas = canvasRef.current;
      const g = canvas ? getPitchGeom(canvas.clientWidth, canvas.clientHeight) : null;

      if (s.role === 'batting' && !res.record.dismissal && !isDead) {
        const updatedStriker =
          res.next.striker.name === prevStriker.name
            ? res.next.striker
            : res.next.nonStriker.name === prevStriker.name
              ? res.next.nonStriker
              : null;
        if (updatedStriker) {
          const k50 = `${prevStriker.name}-50`;
          const k100 = `${prevStriker.name}-100`;
          const sr = updatedStriker.balls > 0 ? Math.round((updatedStriker.runs / updatedStriker.balls) * 100) : 0;
          if (
            updatedStriker.runs >= 100 &&
            prevStriker.runs < 100 &&
            !celebratedMilestonesRef.current.has(k100)
          ) {
            celebratedMilestonesRef.current.add(k100);
            nextMilestone = {
              kind: 'hundred',
              title: 'CENTURY! 100*',
              subtitle: `${updatedStriker.name} · ${updatedStriker.runs} (${updatedStriker.balls}) · ${updatedStriker.fours}×4 ${updatedStriker.sixes}×6 · SR ${sr}`,
            };
          } else if (
            updatedStriker.runs >= 50 &&
            prevStriker.runs < 50 &&
            !celebratedMilestonesRef.current.has(k50)
          ) {
            celebratedMilestonesRef.current.add(k50);
            nextMilestone = {
              kind: 'fifty',
              title: 'HALF-CENTURY! 50*',
              subtitle: `${updatedStriker.name} · ${updatedStriker.runs} (${updatedStriker.balls}) · ${updatedStriker.fours}×4 ${updatedStriker.sixes}×6 · SR ${sr}`,
            };
          }
        }
        if (!nextMilestone) {
          if (boundaryStreakRef.current.sixes >= 2) {
            nextMilestone = {
              kind: 'streak',
              title: boundaryStreakRef.current.sixes === 2 ? 'BACK-TO-BACK SIXES!' : `${boundaryStreakRef.current.sixes} SIXES IN A ROW!`,
              subtitle: 'Crowd on their feet!',
            };
          } else if (boundaryStreakRef.current.boundaries >= 3) {
            nextMilestone = {
              kind: 'streak',
              title: `${boundaryStreakRef.current.boundaries} BOUNDARIES IN A ROW!`,
              subtitle: 'Red-hot batting rhythm!',
            };
          }
        }
      } else if (s.role === 'bowling' && boundaryStreakRef.current.wickets >= 2) {
        nextMilestone = {
          kind: 'streak',
          title: boundaryStreakRef.current.wickets >= 3 ? 'HAT-TRICK!' : 'ON A HAT-TRICK!',
          subtitle: `${boundaryStreakRef.current.wickets} wickets in a row!`,
        };
      }
      setMilestoneBanner(nextMilestone);

      if (res.next.inningsEnded) {
        // Lock innings immediately so zero delayed callbacks, camera swings, or button taps can fire!
        s.inningsLocked = true;
        s.phaseDuration = nextMilestone?.kind === 'hundred' ? 3.2 : nextMilestone?.kind === 'fifty' ? 2.8 : normalizedOutcome.isSix ? 2.2 : 1.9;
      } else if (nextMilestone?.kind === 'hundred') {
        s.phaseDuration = 3.5;
      } else if (nextMilestone?.kind === 'fifty') {
        s.phaseDuration = 3.1;
      } else if (s.role === 'bowling') {
        s.phaseDuration = normalizedOutcome.isSix ? 2.65 : normalizedOutcome.dismissal ? 2.5 : 2.45;
      } else {
        s.phaseDuration = normalizedOutcome.isSix ? 2.35 : normalizedOutcome.dismissal ? 2.15 : 2.05;
      }

      if (nextMilestone && (nextMilestone.kind === 'fifty' || nextMilestone.kind === 'hundred')) {
        s.shake = nextMilestone.kind === 'hundred' ? 13 : 9;
        s.flashAlpha = 1;
        hitstopRef.current = 0.055;
        triggerHaptic(nextMilestone.kind === 'hundred' ? [50, 30, 70, 30, 100, 30, 120] : [45, 25, 65, 25, 85]);
        soundEngine.playBatCrack(normalizedOutcome.isSix ? 'lofted' : 'perfect');
        soundEngine.playMilestoneFanfare(nextMilestone.kind);
        if (g) {
          spawnBurst(g.cx, g.botY - 140, '#FFC20F', nextMilestone.kind === 'hundred' ? 40 : 28, 300);
          spawnBurst(g.cx - 80, g.botY - 110, '#78FF06', 22, 240);
          spawnBurst(g.cx + 80, g.botY - 110, '#38BDF8', 22, 240);
        }
      } else if (nextUmpireSignal === 'out') {
        s.shake = normalizedOutcome.dismissal === 'BOWLED' ? 13 : 7;
        if (normalizedOutcome.dismissal === 'BOWLED') {
          hitstopRef.current = 0.055;
          triggerHaptic([80, 40, 120]);
          shatterStumps();
          soundEngine.playBowled();
        } else {
          triggerHaptic([50, 30, 70]);
          soundEngine.playBatCrack('edge');
        }
        soundEngine.playCrowdCheer('wicket');
      } else if (nextUmpireSignal === 'noball') {
        if (normalizedOutcome.distanceM > 0) {
          soundEngine.playBatCrack(normalizedOutcome.isSix ? 'lofted' : 'good');
        }
        triggerHaptic([30, 20, 30]);
      } else if (nextUmpireSignal === 'wide') {
        triggerHaptic(20);
      } else if (nextUmpireSignal === 'six') {
        s.shake = 11;
        s.flashAlpha = 1;
        hitstopRef.current = 0.048;
        triggerHaptic([45, 25, 65, 25, 85]);
        soundEngine.playBatCrack('lofted');
        soundEngine.playCrowdCheer('six');
        if (g) spawnBurst(g.cx, g.botY - 120, '#FFC20F', 28, 260);
      } else if (nextUmpireSignal === 'four') {
        s.shake = 7;
        s.flashAlpha = 0.78;
        hitstopRef.current = 0.036;
        triggerHaptic([32, 20, 48]);
        soundEngine.playBatCrack('perfect');
        soundEngine.playCrowdCheer('four');
        if (g) spawnBurst(g.cx, g.botY - 120, '#78FF06', 22, 220);
      } else if (normalizedOutcome.distanceM > 0) {
        triggerHaptic(22);
        soundEngine.playBatCrack(normalizedOutcome.timing === 'PERFECT' ? 'perfect' : 'good');
      }

      if (s.role === 'batting') {
        s.playerRuns = res.next.runs;
        s.playerWickets = res.next.wickets;
        s.playerBalls = res.next.legalBalls;
        setPlayerRuns(res.next.runs);
        setPlayerWickets(res.next.wickets);
        setPlayerBalls(res.next.legalBalls);
      } else {
        s.opponentRuns = res.next.runs;
        s.opponentWickets = res.next.wickets;
        s.opponentBalls = res.next.legalBalls;
        setOpponentRuns(res.next.runs);
        setOpponentWickets(res.next.wickets);
        setOpponentBalls(res.next.legalBalls);
      }

      s.ballLog = [...s.ballLog, res.record];
      setBallLog(s.ballLog);
      setStrikerUi(res.next.striker);
      setNonStrikerUi(res.next.nonStriker);
      setExtrasUi(res.next.extras);
      setInningsEndReason(res.next.endReason);
      setLastOutcome(normalizedOutcome);
      setCommentary(
        res.next.endReason === 'all_out'
          ? `ALL OUT for ${res.next.runs}! ${normalizedOutcome.commentary}`
          : res.next.endReason === 'target_chased'
            ? `TARGET CHASED! ${normalizedOutcome.commentary}`
            : normalizedOutcome.commentary
      );
      setPhaseUi('result');
    },
    [config.mode, config.overs, config.wicketsLimit, opponentTeam.short, playerTeam.short, shatterStumps, spawnBurst]
  );

  const triggerShot = useCallback(
    (
      zone: ShotZone,
      overrideLofted?: boolean,
      powerScale = 1.0,
      timingDeltaOverride?: number,
      source: 'camera' | 'swipe' | 'button' | 'keyboard' = 'button',
      swingTimestampMs?: number,
      estimatedContactAtMs?: number,
      shotClass?: ShotIntentClass
    ) => {
      const s = simRef.current;
      if (
        s.role !== 'batting' ||
        s.paused ||
        s.calibrating ||
        s.inningsBreak ||
        s.inningsLocked ||
        s.ballResolved ||
        s.shotTriggered ||
        !s.delivery
      ) {
        return;
      }

      // Strictly require live ball flight past early-release margin so a swipe performed
      // during run-up or immediately after release never locks the delivery into an instant OUT.
      if (s.phase !== 'flight') return;
      const expectedFlightSec = Math.max(0.25, s.phaseDuration);
      const curProg = s.phaseTimer / expectedFlightSec;
      if (curProg < MIN_SWING_FLIGHT_PROGRESS) return;

      const isLoft = overrideLofted ?? s.lofted;
      s.shotTriggered = true;
      s.activeShotZone = zone;
      s.activeLofted = isLoft;
      s.swingAnim = 0.01;
      soundEngine.playWhoosh();

      const nowMs = performance.now();
      const swingTs = typeof swingTimestampMs === 'number' ? swingTimestampMs : nowMs;
      const contactLeadMs =
        typeof estimatedContactAtMs === 'number'
          ? Math.max(0, Math.min(90, estimatedContactAtMs - swingTs))
          : 0;

      // Single canonical clock anchored to actual simulation ball flight progress
      // so slow RAF frames, hitstop, or camera inference latency never desync timing vs visuals.
      const contactProg = curProg + contactLeadMs / (expectedFlightSec * 1000);
      const timingOffsetMs = (contactProg - 0.84) * expectedFlightSec * 1000;
      const predictedMs =
        predictedContactTimeMsRef.current > 0
          ? predictedContactTimeMsRef.current
          : predictBallContactTimeMs(nowMs - s.phaseTimer * 1000, expectedFlightSec);

      const scaleMs = Math.max(250, Math.min(560, expectedFlightSec * 460));
      const timingDelta = Math.max(-1, Math.min(1, timingOffsetMs / scaleMs));

      const outcome = evaluateShot(
        s.delivery,
        zone,
        timingDelta,
        isLoft,
        config.stadiumId,
        s.handedness,
        s.difficulty,
        s.fieldPreset,
        powerScale,
        {
          timingOffsetMs,
          flightDurationSec: expectedFlightSec,
          flightProgress: curProg,
          shotClass,
        }
      );

      shotDebugRef.current = {
        deliveryId: ballSeqRef.current,
        source,
        swingDetected: true,
        swingTimestampMs: Math.round(swingTs),
        predictedContactTimeMs: Math.round(predictedMs),
        timingOffsetMs: Math.round(timingOffsetMs),
        timingClassification: outcome.timingClass ?? 'MISSED',
        shotExecuted: true,
        contactResult: outcome.contactResult ?? 'MISS',
        contactReason: (outcome.contactReason as ShotExecutionDebugInfo['contactReason']) ?? null,
        collisionDistance: outcome.collisionDistance ?? null,
        outcomeReason: outcome.outcomeReason ?? null,
        shotLabel: outcome.shotLabel,
        swingDx: source === 'camera' ? lastSwingDxRef.current : null,
        shotAngleDeg: Math.round(outcome.radarAngle),
      };
      lastSwingDxRef.current = null;
      if (showDebugOverlayRef.current) {
        setShotDebugSnap(shotDebugRef.current);
      }

      // Defer outcome/dismissal commitment until the ball physically reaches bat contact (0.84)
      // or the striker's stumps (0.99 on miss) so the delivery always completes its trajectory.
      const resolveAtProg = getShotResolutionProgress(curProg, outcome.contactResult);
      if (curProg < resolveAtProg) {
        s.pendingResolution = {
          deliveryId: ballSeqRef.current,
          outcome,
          delivery: s.delivery,
          resolveAtProg,
        };
      } else {
        commitOutcome(outcome, s.delivery);
      }
    },
    [commitOutcome, config.stadiumId]
  );

  // Unified batting command entrypoint for Camera, Swipe, Buttons, and Keyboard
  const executeBattingCommand = useCallback(
    (cmd: BattingCommand) => {
      if (typeof cmd.deliveryId === 'number' && cmd.deliveryId !== ballSeqRef.current) {
        return;
      }
      triggerShot(
        cmd.zone,
        cmd.lofted,
        cmd.powerScale ?? 1.0,
        cmd.timingDeltaOverride,
        cmd.source,
        cmd.swingTimestampMs,
        cmd.estimatedContactAtMs,
        cmd.shotClass
      );
    },
    [triggerShot]
  );

  const startNextBallOrTransition = useCallback(() => {
    const s = simRef.current;
    if (s.pendingFinish || s.inningsBreak || s.inningsTransitioned) return;

    const cur = inningsStateRef.current;

    if (cur.inningsEnded) {
      if (config.mode !== 'nets' && config.twoInnings && s.inningsNum === 1) {
        s.inningsTransitioned = true;
        s.inningsLocked = true;
        const finishedRole = s.role;
        const nextRole: InningsRole = finishedRole === 'batting' ? 'bowling' : 'batting';
        const firstRuns = cur.runs;
        const firstWkts = cur.wickets;
        const target = firstRuns + 1;

        s.targetRuns = target;
        s.inningsNum = 2;
        s.role = nextRole;
        s.delivery = null;
        s.outcome = null;
        s.shotTriggered = false;
        s.ballResolved = false;
        s.activeShotZone = null;
        s.stumpsBroken = false;
        s.stumpDebris = [];
        s.umpireSignal = 'idle';
        s.umpireAnim = 0;

        inningsStateRef.current = createInningsState(
          nextRole === 'batting' ? playerTeam.short : opponentTeam.short
        );
        s.opponentHandedness = inningsStateRef.current.striker.handedness;
        setStrikerUi(inningsStateRef.current.striker);
        setNonStrikerUi(inningsStateRef.current.nonStriker);
        setExtrasUi(0);
        setInningsEndReason(null);
        setCurrentDelivery(null);
        setLastOutcome(null);
        setTargetRuns(target);
        setInningsNum(2);
        setRole(nextRole);
        setInningsBreak({
          title: cur.endReason === 'all_out' ? 'All Out — Innings Complete' : 'Innings Complete',
          firstScore: `${finishedRole === 'batting' ? playerTeam.name : opponentTeam.name} ${firstRuns}/${firstWkts}`,
          endLabel: cur.endReason === 'all_out' ? 'All out' : `${config.overs} overs completed`,
          target,
          nextRole,
        });
        return;
      }

      s.inningsTransitioned = true;
      s.umpireSignal = 'idle';
      s.umpireAnim = 0;
      finishMatch(
        s.playerRuns,
        s.playerWickets,
        s.playerBalls,
        s.opponentRuns,
        s.opponentWickets,
        s.opponentBalls,
        s.ballLog
      );
      return;
    }

    // Reset umpire & advance ball sequence cleanly BEFORE next delivery begins
    ballSeqRef.current += 1;
    flightStartMsRef.current = 0;
    predictedContactTimeMsRef.current = 0;
    flightTrackingLostRef.current = false;
    shotDebugRef.current = createEmptyShotDebugInfo(ballSeqRef.current);
    if (showDebugOverlayRef.current) {
      setShotDebugSnap(shotDebugRef.current);
    }
    s.stumpsBroken = false;
    s.stumpDebris = [];
    s.umpireSignal = 'idle';
    s.umpireAnim = 0;
    s.delivery = null;
    s.outcome = null;
    s.pendingResolution = null;
    s.shotTriggered = false;
    s.ballResolved = false;
    s.activeShotZone = null;
    s.activeLofted = false;
    s.swingAnim = 0;
    s.bouncePlayed = false;
    s.footstepIdx = 0;
    s.opponentHandedness = cur.striker.handedness;
    swipeRef.current = null;
    aimDragPointerRef.current = null;
    bowlingRunupRef.current = 0;
    setBowlCueText(null);
    setBowlReleaseSweetSpot(false);
    setShowBowlTelemetry(false);
    setLastOutcome(null);
    setMilestoneBanner(null);
    setCamSwingFlash(null);

    if (s.role === 'batting') {
      const filter =
        config.mode === 'nets'
          ? s.netsFilter
          : config.mode === 'scenario' && config.scenarioId === 'yorker_test'
            ? 'yorker'
            : config.mode === 'scenario' && config.scenarioId === 'spin_web'
              ? 'spin'
              : config.mode === 'scenario' && config.scenarioId === 'last_over_18'
                ? 'fast'
                : 'mixed';
      s.delivery = generateDelivery(config.stadiumId, s.difficulty, filter, config.mode !== 'nets');
      s.phase = 'ready';
      s.phaseTimer = 0;
      s.phaseDuration = config.mode === 'nets' ? 0.65 : 0.72;
      setCurrentDelivery(s.delivery);
      setPhaseUi('ready');
    } else {
      s.delivery = null;
      s.phase = 'bowling_target';
      s.phaseTimer = 0;
      setCurrentDelivery(null);
      setPhaseUi('bowling_target');
      setCommentary(`Bowling to ${cur.striker.name} (${cur.striker.handedness}) — aim pitch & release.`);
    }
  }, [config, finishMatch, opponentTeam.name, opponentTeam.short, playerTeam.name, playerTeam.short]);

  // First delivery setup on mount
  useEffect(() => {
    if (config.role === 'batting') {
      const filter =
        config.mode === 'nets'
          ? config.netsFilter ?? 'mixed'
          : config.scenarioId === 'yorker_test'
            ? 'yorker'
            : config.scenarioId === 'spin_web'
              ? 'spin'
              : config.scenarioId === 'last_over_18'
                ? 'fast'
                : 'mixed';
      const first = generateDelivery(config.stadiumId, simRef.current.difficulty, filter, config.mode !== 'nets');
      simRef.current.delivery = first;
      simRef.current.phase = 'ready';
      simRef.current.phaseTimer = 0;
      simRef.current.phaseDuration = 0.85;
      simRef.current.ballResolved = false;
      simRef.current.pendingResolution = null;
      setCurrentDelivery(first);
      setPhaseUi('ready');
    }
  }, [config]);

  // Start live in-match Pose Tracking loop once calibration locks
  const startLivePoseLoop = useCallback(
    async (stream: MediaStream, baseline: CalibrationBaseline) => {
      // Never kill the exact incoming stream if re-attaching
      const reusingSameStream = camStreamRef.current === stream;
      poseSessionRef.current += 1;
      const sessionId = poseSessionRef.current;

      if (stopPoseLoopRef.current) {
        stopPoseLoopRef.current();
        stopPoseLoopRef.current = null;
      }
      if (poseRafRef.current !== null) {
        cancelAnimationFrame(poseRafRef.current);
        poseRafRef.current = null;
      }
      if (camStreamRef.current && !reusingSameStream) {
        camStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      camStreamRef.current = stream;
      baselineRef.current = baseline;
      cameraLastErrRef.current = null;
      cameraActiveRef.current = true;
      setCameraActive(true);
      setControlMode('camera');
      onUpdateSettings({ controlMode: 'camera' });
      setShowCalibration(false);
      setRecalSuggestedMsg(null);
      simRef.current.calibrating = false;
      detectorRef.current.reset();
      bowlDetectorRef.current.reset();
      qualityMonitorRef.current.reset();
      diagTrackerRef.current.reset();
      cameraReleaseQualityRef.current = null;

      // Query real camera permission state for diagnostics
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        navigator.permissions
          .query({ name: 'camera' as PermissionName })
          .then((res) => {
            cameraPermRef.current = res.state;
          })
          .catch(() => {
            cameraPermRef.current = 'unknown';
          });
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onmute = () => {
          if (sessionId === poseSessionRef.current) {
            cameraLastErrRef.current = 'Camera track muted (app interruption?)';
            setCamHealth('LOST');
            setCamHint('Camera paused — checking…');
          }
        };
        videoTrack.onunmute = () => {
          if (sessionId === poseSessionRef.current) {
            cameraLastErrRef.current = null;
            if (pipVideoRef.current) {
              pipVideoRef.current.play().catch(() => {});
            }
          }
        };
        videoTrack.onended = () => {
          if (sessionId === poseSessionRef.current) {
            cameraLastErrRef.current = 'Camera stream ended by OS/browser';
            setCamHealth('LOST');
            setCamHint('Camera ended — tap Recalibrate or Touch Mode');
          }
        };
      }

      // Wait for React to mount <video ref={pipVideoRef}> after setCameraActive(true)
      const waitForVideoEl = async (): Promise<HTMLVideoElement | null> => {
        for (let attempt = 0; attempt < 36; attempt += 1) {
          if (sessionId !== poseSessionRef.current) return null;
          if (pipVideoRef.current) return pipVideoRef.current;
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
          });
        }
        return pipVideoRef.current;
      };

      const landmarkerPromise = initPoseLandmarker();
      const [videoEl, landmarker] = await Promise.all([
        waitForVideoEl(),
        landmarkerPromise.catch((err) => {
          cameraLastErrRef.current =
            err instanceof Error ? err.message : 'PoseLandmarker init failed';
          console.warn('[MatchView] PoseLandmarker init failed:', cameraLastErrRef.current);
          return null;
        }),
      ]);

      if (sessionId !== poseSessionRef.current) return;
      if (!videoEl || !landmarker) {
        setCamHealth('LOST');
        setCamHint(
          !landmarker
            ? 'Tracker init error — tap Recalibrate or Touch Mode'
            : 'Camera preview not ready — tap Recalibrate'
        );
        return;
      }

      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      videoEl.play().catch((err) => {
        cameraLastErrRef.current =
          err instanceof Error ? `video.play: ${err.message}` : 'video.play blocked';
        console.warn('[MatchView]', cameraLastErrRef.current);
      });

      const isMobile =
        typeof navigator !== 'undefined' &&
        (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1);
      // Phase-aware baseline intervals (poseRuntime also applies adaptive EMA back-pressure):
      // Active batting/bowling windows stay responsive; idle phases drop to low-power presence checks.
      const minIntervalMs = isMobile ? 40 : 28;
      let consecutiveInferErrs = 0;
      let highGpuLatencyFrames = 0;
      let cpuFallbackTriggered = false;
      let pendingCpuFallbackReason: string | null = null;

      const isSafeToReloadTracker = () => {
        const st = simRef.current;
        if (st.role === 'batting') {
          if (st.phase === 'flight') return false;
          if (st.phase === 'runup') {
            const rp = st.phaseDuration > 0 ? st.phaseTimer / st.phaseDuration : 0;
            if (rp >= 0.5) return false;
          }
        }
        return true;
      };

      const triggerCpuFallback = (reason: string, force = false) => {
        if (cpuFallbackTriggered || getPoseRuntimeStatus().delegate !== 'GPU' || sessionId !== poseSessionRef.current) {
          return;
        }
        // Never kill the pose landmarker mid-delivery unless forced by repeated hard errors;
        // defer switch until between balls so active swings are never dropped into false OUT.
        if (!force && !isSafeToReloadTracker()) {
          pendingCpuFallbackReason = reason;
          return;
        }
        cpuFallbackTriggered = true;
        pendingCpuFallbackReason = null;
        cpuFallbackInFlightRef.current = true;
        if (simRef.current.phase === 'flight') {
          flightTrackingLostRef.current = true;
        }
        cameraLastErrRef.current = reason;
        setCamHint('Switching tracker to CPU mode…');
        reinitPoseLandmarkerCpu()
          .then(() => {
            cpuFallbackInFlightRef.current = false;
            if (sessionId === poseSessionRef.current && camStreamRef.current && baselineRef.current) {
              startLivePoseLoop(camStreamRef.current, baselineRef.current);
            }
          })
          .catch((e) => {
            cpuFallbackInFlightRef.current = false;
            cameraLastErrRef.current =
              e instanceof Error ? `CPU fallback: ${e.message}` : 'CPU fallback failed';
          });
      };

      const getDynamicIntervalMs = (): number | null => {
        const st = simRef.current;
        if (st.paused || st.calibrating || st.inningsBreak || st.inningsLocked || st.pendingFinish) {
          return null;
        }
        if (st.outOfPosition) {
          return 210;
        }
        if (st.role === 'batting') {
          if (st.phase === 'flight' && !st.shotTriggered && !st.ballResolved) {
            return isMobile ? 40 : 28;
          }
          if (st.phase === 'runup') {
            const rp = st.phaseDuration > 0 ? st.phaseTimer / st.phaseDuration : 0;
            return rp >= 0.65 ? (isMobile ? 42 : 28) : 200;
          }
          return 260;
        }
        if (st.phase === 'bowling_target' || st.phase === 'bowling_release') {
          return isMobile ? 55 : 38;
        }
        return 280;
      };

      let prevFrameTs = 0;
      lastPoseCallbackWallMsRef.current = performance.now();
      cpuFallbackInFlightRef.current = false;
      outOfFrameMsRef.current = 0;
      lostTrackingMsRef.current = 0;
      recoverInFrameMsRef.current = 0;
      outPausedUiRef.current = false;
      simRef.current.outOfPosition = false;
      setOutOfPositionBanner({ active: false, command: '' });

      const loopHandle = startPoseVideoLoop(
        videoEl,
        landmarker,
        (results, stats) => {
          if (sessionId !== poseSessionRef.current) return;
          const video = pipVideoRef.current;
          const canvas = pipCanvasRef.current;
          if (!video) return;

          lastPoseCallbackWallMsRef.current = performance.now();
          if (pendingCpuFallbackReason && isSafeToReloadTracker()) {
            triggerCpuFallback(pendingCpuFallbackReason, true);
            return;
          }

          const ts = stats.timestampMs;
          const dtFrame = prevFrameTs > 0 ? Math.min(120, Math.max(10, ts - prevFrameTs)) : 38;
          prevFrameTs = ts;

          const lm = results.landmarks?.[0] ?? null;
          const s = simRef.current;
          const quality = qualityMonitorRef.current.update(lm, ts, stats.frameAgeMs, true);

          if (quality.health === 'LOST' || quality.stale) {
            lostTrackingMsRef.current += dtFrame;
            if (s.role === 'batting' && s.phase === 'flight' && lostTrackingMsRef.current >= 320) {
              flightTrackingLostRef.current = true;
            }
            // Allow fast-swing motion blur to pass without wiping out an active shot trajectory
            if (lostTrackingMsRef.current >= 500) {
              detectorRef.current.onTrackingLoss();
            }
          } else {
            lostTrackingMsRef.current = 0;
            consecutiveInferErrs = 0;
            if (stats.lastError === null) {
              cameraLastErrRef.current = null;
            }
          }

          // Auto-switch GPU -> CPU on sustained WebGL contention, deferred to a safe phase between balls
          const activeRt = getPoseRuntimeStatus();
          if (activeRt.delegate === 'GPU' && !cpuFallbackTriggered) {
            const latencyBudgetMs = isMobile ? 62 : 48;
            if (stats.emaInferenceMs > latencyBudgetMs) {
              highGpuLatencyFrames += 1;
              if (highGpuLatencyFrames >= 8) {
                triggerCpuFallback(`GPU contention (${Math.round(stats.emaInferenceMs)}ms avg)`);
              }
            } else {
              highGpuLatencyFrames = 0;
            }
          }

          if (ts - lastConfUiTsRef.current >= 450) {
            lastConfUiTsRef.current = ts;
            setCamHealth((prev) => (prev === quality.health ? prev : quality.health));
            setCamHint((prev) => (prev === quality.userHint ? prev : quality.userHint));

            const curDetPhase = detectorRef.current.getPhase();
            const inActiveSwing =
              curDetPhase === 'BACKLIFT' ||
              curDetPhase === 'DOWNSWING' ||
              curDetPhase === 'CONTACT';
            const recalHint = shouldTriggerRecalibration(
              baselineRef.current,
              lm,
              lostTrackingMsRef.current,
              video.videoWidth,
              video.videoHeight,
              inActiveSwing
            );
            setRecalSuggestedMsg((prev) => (prev === recalHint ? prev : recalHint));
          }

          const runupProgForPos =
            s.phase === 'runup' && s.phaseDuration > 0 ? s.phaseTimer / s.phaseDuration : 0;
          const isLiveSwingWindow =
            s.role === 'batting' && (s.phase === 'flight' || (s.phase === 'runup' && runupProgForPos >= 0.72));
          // Never abort or pause out-of-position while the batter is actively leaning/swinging at a ball
          const shouldMonitorPos =
            !s.paused &&
            !s.calibrating &&
            !s.inningsBreak &&
            !s.inningsLocked &&
            !s.pendingFinish &&
            !isLiveSwingWindow &&
            (s.phase !== 'result' || outPausedUiRef.current);

          if (shouldMonitorPos) {
            if (!quality.inPosition) {
              recoverInFrameMsRef.current = 0;
              outOfFrameMsRef.current += dtFrame;

              if (!outPausedUiRef.current && outOfFrameMsRef.current >= 950) {
                outPausedUiRef.current = true;
                s.outOfPosition = true;
                setOutOfPositionBanner({ active: true, command: quality.inPosCommand });
                triggerHaptic(35);
              } else if (outPausedUiRef.current) {
                setOutOfPositionBanner((prev) =>
                  prev.command === quality.inPosCommand
                    ? prev
                    : { active: true, command: quality.inPosCommand }
                );
              }
            } else {
              outOfFrameMsRef.current = 0;
              if (outPausedUiRef.current) {
                recoverInFrameMsRef.current += dtFrame;
                setOutOfPositionBanner((prev) =>
                  prev.command === 'Back in position — Hold steady to resume…'
                    ? prev
                    : { active: true, command: 'Back in position — Hold steady to resume…' }
                );
                if (recoverInFrameMsRef.current >= 450) {
                  outPausedUiRef.current = false;
                  s.outOfPosition = false;
                  recoverInFrameMsRef.current = 0;
                  setOutOfPositionBanner({ active: false, command: '' });
                  soundEngine.playCalibLock();
                }
              }
            }
          }

          let trail = detectorRef.current.getTrail();
          let accent = outPausedUiRef.current ? '#F59E0B' : '#38BDF8';

          if (s.role === 'batting') {
            const flightProg =
              s.phase === 'flight' && s.phaseDuration > 0 ? s.phaseTimer / s.phaseDuration : 0;
            const armed =
              !s.paused &&
              !s.calibrating &&
              !s.inningsBreak &&
              !s.outOfPosition &&
              !s.inningsLocked &&
              !s.ballResolved &&
              !s.shotTriggered &&
              s.phase === 'flight' &&
              flightProg >= MIN_SWING_FLIGHT_PROGRESS &&
              flightProg <= 1.20;

            const deliveryCtx = s.delivery
              ? {
                  deliveryId: ballSeqRef.current,
                  delivery: s.delivery,
                  flightProgress: s.phase === 'flight' ? flightProg : 0,
                  flightDurationSec:
                    s.phase === 'flight'
                      ? s.phaseDuration
                      : computeFlightDuration(s.delivery, s.difficulty),
                }
              : null;

            const swing = detectorRef.current.update(
              lm,
              baselineRef.current,
              s.handedness,
              ts,
              armed,
              deliveryCtx,
              quality,
              cameraInvertXRef.current
            );
            const detPhase = detectorRef.current.getPhase();
            const liveSpeed = detectorRef.current.getLastSpeed();
            if (swingPowerBarRef.current) {
              // Scale so 1.05 normal swing threshold aligns around 55% of the bar
              const barPct = Math.round(Math.min(1, liveSpeed / 1.9) * 100);
              const barColor =
                liveSpeed >= 1.05 ? '#78FF06' : liveSpeed >= 0.62 ? '#FFC20F' : '#38BDF8';
              if (lastBarPctRef.current !== barPct) {
                lastBarPctRef.current = barPct;
                swingPowerBarRef.current.style.width = `${barPct}%`;
              }
              if (lastBarColorRef.current !== barColor) {
                lastBarColorRef.current = barColor;
                swingPowerBarRef.current.style.backgroundColor = barColor;
              }
            }
            if (swingPhaseTextRef.current) {
              let nextLabel = 'TRACKING';
              let nextColor = '#94A3B8';
              if (swing && armed) {
                nextLabel = 'SHOT FIRED!';
                nextColor = '#78FF06';
              } else if (detPhase === 'BACKLIFT') {
                nextLabel = 'BACKLIFT';
                nextColor = '#FFC20F';
              } else if (detPhase === 'DOWNSWING' || detPhase === 'CONTACT') {
                nextLabel = 'SWINGING!';
                nextColor = '#78FF06';
              } else if (armed) {
                nextLabel = 'ARMED · SWING!';
                nextColor = '#78FF06';
              }
              if (lastPhaseLabelRef.current !== nextLabel) {
                lastPhaseLabelRef.current = nextLabel;
                swingPhaseTextRef.current.textContent = nextLabel;
              }
              if (lastPhaseColorRef.current !== nextColor) {
                lastPhaseColorRef.current = nextColor;
                swingPhaseTextRef.current.style.color = nextColor;
              }
            }
            if (swing && armed) {
              lastSwingDxRef.current = typeof swing.swingDx === 'number' ? swing.swingDx : null;
              const intentTagMap: Record<ShotIntentClass, string> = {
                defensive: 'DEFENSE',
                straight_drive: 'STRAIGHT',
                power_drive: 'POWER DRIVE',
                off_drive: 'OFF DRIVE',
                leg_flick: 'LEG FLICK',
                sweep: 'SWEEP',
                pull: 'PULL',
                hook: 'HOOK',
                cut: 'CUT',
                lofted: 'LOFTED',
              };
              const intentTag = intentTagMap[swing.shotClass] ?? getShotDef(swing.zone).label.toUpperCase();
              const tag = swing.lofted && swing.shotClass !== 'lofted' ? `${intentTag} · LOFT` : intentTag;
              setLastCamSwing(tag);
              setCamSwingFlash(`SWING: ${tag}`);
              diagTrackerRef.current.recordShot(
                swing.shotClass,
                swing.trackingQuality,
                swing.deliveryId
              );
              executeBattingCommand({
                zone: swing.zone,
                shotClass: swing.shotClass,
                lofted: swing.lofted,
                powerScale: swing.powerScale,
                timingDeltaOverride: swing.timingDeltaOverride,
                source: 'camera',
                deliveryId: swing.deliveryId,
                swingTimestampMs: swing.timestamp,
                estimatedContactAtMs: swing.estimatedContactAt,
              });
            }
            trail = detectorRef.current.getTrail();
            accent = armed ? '#78FF06' : detPhase === 'BACKLIFT' ? '#FFC20F' : '#38BDF8';
          } else {
            const bowlArmed =
              !s.paused &&
              !s.calibrating &&
              !s.inningsBreak &&
              !s.outOfPosition &&
              !s.inningsLocked &&
              !s.ballResolved &&
              (s.phase === 'bowling_target' || s.phase === 'bowling_release');

            const res = bowlDetectorRef.current.update(
              lm,
              baselineRef.current,
              s.bowlingSide,
              ts,
              bowlArmed
            );

            if (ts - lastPaceUiTsRef.current >= 60) {
              lastPaceUiTsRef.current = ts;
              const pct = Math.round(Math.min(1, res.paceEnergy) * 100);
              if (bowlPaceBarRef.current) {
                bowlPaceBarRef.current.style.width = `${pct}%`;
              }
              if (lastKphRef.current !== res.projectedKph) {
                lastKphRef.current = res.projectedKph;
                if (bowlKphTextRef.current) {
                  bowlKphTextRef.current.textContent = `${res.projectedKph} KPH`;
                }
                if (bowlPromptKphRef.current) {
                  bowlPromptKphRef.current.textContent = `Whip: bowl (${res.projectedKph} kph)`;
                }
              }
              const highPace = res.paceEnergy > 0.35;
              if (highPace !== lastHighPaceRef.current) {
                lastHighPaceRef.current = highPace;
                setCamHighPace(highPace);
              }
            }

            if (res.suggestedSide && res.suggestedSide !== s.bowlingSide) {
              s.bowlingSide = res.suggestedSide;
              setBowlingSide(res.suggestedSide);
              setLastCamBowl(res.suggestedSide === 'over' ? 'Over the wicket' : 'Around the wicket');
              soundEngine.playClick();
            }

            if (res.release && bowlArmed) {
              const rel = res.release;
              const kindMeta =
                BOWL_DELIVERIES.find((d) => d.kind === s.selectedBowlKind) ?? BOWL_DELIVERIES[0];
              const delivery = buildPlayerDelivery(
                config.stadiumId,
                rel.side,
                kindMeta.style,
                kindMeta.kind,
                rel.targetX,
                rel.targetZ,
                rel.releaseQuality
              );
              delivery.speedKph =
                delivery.style === 'spin'
                  ? Math.round(Math.max(80, Math.min(104, rel.speedKph * 0.68)))
                  : Math.round(Math.max(122, Math.min(156, rel.speedKph)));

              cameraReleaseQualityRef.current = rel.releaseQuality;
              bowlingRunupRef.current = 1;
              s.targetX = rel.targetX;
              s.targetZ = rel.targetZ;
              s.delivery = delivery;
              s.phase = 'flight';
              s.phaseTimer = 0;
              s.phaseDuration = computeFlightDuration(delivery, s.difficulty);
              s.bouncePlayed = false;
              s.shotTriggered = false;
              s.pendingResolution = null;
              s.ballResolved = false;

              setCurrentDelivery(delivery);
              setPhaseUi('flight');
              setBowlReleaseSweetSpot(false);
              setBowlCueText('BOWL!');
              setShowBowlTelemetry(false);
              setLastCamBowl(`${delivery.speedKph} kph · ${delivery.lengthBand}`);
              setCommentary(
                `${delivery.label} bowled at ${delivery.speedKph} kph (${delivery.lineBand.replace('_', ' ')}).`
              );
              triggerHaptic(22);
              soundEngine.playFootstep(1.1);
              soundEngine.playReleaseChime();
            }

            trail = bowlDetectorRef.current.getTrail();
            accent = bowlArmed ? (res.paceEnergy > 0.35 ? '#FFC20F' : '#78FF06') : '#38BDF8';
          }

          if (showDebugOverlayRef.current) {
            const rt = getPoseRuntimeStatus();
            const liveTrack = camStreamRef.current?.getVideoTracks()[0];
            const streamStatus: TrackingDiagnosticsSnapshot['streamStatus'] = liveTrack
              ? liveTrack.readyState === 'live'
                ? liveTrack.muted
                  ? 'muted'
                  : 'active'
                : 'ended'
              : 'none';
            const permState: TrackingDiagnosticsSnapshot['permissionStatus'] =
              cameraPermRef.current === 'granted' ||
              cameraPermRef.current === 'denied' ||
              cameraPermRef.current === 'prompt'
                ? cameraPermRef.current
                : 'unknown';
            const snap = diagTrackerRef.current.recordFrame(
              ts,
              stats.inferenceMs,
              stats.frameAgeMs,
              stats.droppedFrames,
              quality.health,
              quality.internalScore,
              detectorRef.current.getPhase(),
              getActivePoseRuntimeLabel(),
              {
                poseDetected: Boolean(lm && lm.length >= 25),
                lastTimestampMs: ts,
                lastError: stats.lastError ?? cameraLastErrRef.current ?? rt.lastInferenceError,
                sessionId: stats.loopSessionId,
                videoReadyState: video.readyState,
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                streamStatus,
                landmarkerStatus: rt.initStatus,
                delegate: rt.delegate,
                permissionStatus: permState,
                sideOnDetected: quality.sideOnDetected,
              }
            );
            // Throttle React state update (~250ms) so mobile UI stays smooth
            if (ts - lastDiagUiTsRef.current >= 250) {
              lastDiagUiTsRef.current = ts;
              setDiagSnapshot(snap);
            }
          }

          // Skip expensive skeleton canvas redraw completely when PiP is collapsed
          if (canvas && showPipRef.current) {
            const maxW = isMobile ? 180 : 220;
            const maxH = isMobile ? 135 : 165;
            const targetW = Math.min(maxW, video.videoWidth || maxW);
            const targetH = Math.min(maxH, video.videoHeight || maxH);
            if (canvas.width !== targetW || canvas.height !== targetH) {
              canvas.width = targetW;
              canvas.height = targetH;
              pipCanvasElRef.current = canvas;
              pipCanvasCtxRef.current = canvas.getContext('2d');
            } else if (pipCanvasElRef.current !== canvas || !pipCanvasCtxRef.current) {
              pipCanvasElRef.current = canvas;
              pipCanvasCtxRef.current = canvas.getContext('2d');
            }
            if (pipCanvasCtxRef.current) {
              drawPoseSkeleton(
                pipCanvasCtxRef.current,
                canvas.width,
                canvas.height,
                lm,
                trail,
                accent,
                true,
                true
              );
            }
          }
        },
        minIntervalMs,
        (errMsg) => {
          cameraLastErrRef.current = errMsg;
          consecutiveInferErrs += 1;
          if (consecutiveInferErrs >= 5) {
            triggerCpuFallback(errMsg);
          }
        },
        getDynamicIntervalMs
      );

      stopPoseLoopRef.current = loopHandle.stop;
    },
    [config.stadiumId, executeBattingCommand, onUpdateSettings]
  );

  // Sync showPip ref so the pose loop can skip hidden canvas draws without extra deps
  useEffect(() => {
    showPipRef.current = showPip;
  }, [showPip]);

  // Keep PiP video stream attached and recover playback after Android WebView visibility interruptions
  useEffect(() => {
    if (!cameraActive) return;
    const ensurePlay = () => {
      const video = pipVideoRef.current;
      const stream = camStreamRef.current;
      if (!video || !stream) return;
      if (video.srcObject !== stream) {
        video.srcObject = stream;
      }
      if (video.paused) {
        video.play().catch(() => {});
      }
    };
    ensurePlay();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        ensurePlay();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [showPip, cameraActive]);

  const handleCameraFallback = useCallback(() => {
    stopCameraResources();
    setShowCalibration(false);
    simRef.current.calibrating = false;
    setControlMode('swipe');
    onUpdateSettings({ controlMode: 'swipe' });
  }, [onUpdateSettings, stopCameraResources]);

  const handleRecalibrate = useCallback(() => {
    stopCameraResources();
    setShowCalibration(true);
    simRef.current.calibrating = true;
  }, [stopCameraResources]);

  const switchControlMode = useCallback(
    (nextMode: ControlMode) => {
      if (nextMode === 'camera') {
        setControlMode('camera');
        onUpdateSettings({ controlMode: 'camera' });
        if (!cameraActive) {
          handleRecalibrate();
        }
        return;
      }
      stopCameraResources();
      setShowCalibration(false);
      simRef.current.calibrating = false;
      setControlMode(nextMode);
      onUpdateSettings({ controlMode: nextMode });
    },
    [cameraActive, handleRecalibrate, onUpdateSettings, stopCameraResources]
  );

  // Bowling actions
  const startReleaseMeter = useCallback(() => {
    const s = simRef.current;
    if (s.role !== 'bowling' || s.phase !== 'bowling_target' || s.inningsLocked || s.pendingFinish) return;
    releaseValRef.current = 0.1;
    releaseDirRef.current = 1;
    bowlingRunupRef.current = 0;
    s.footstepIdx = 0;
    s.phase = 'bowling_release';
    setBowlReleaseSweetSpot(false);
    setBowlCueText(null);
    setShowBowlTelemetry(false);
    setPhaseUi('bowling_release');
    soundEngine.playClick();
  }, []);

  const selectBowlDelivery = useCallback((kind: DeliveryKind) => {
    setSelectedBowlKind(kind);
    const s = simRef.current;
    s.selectedBowlKind = kind;
    if (kind === 'bouncer') {
      s.targetZ = 0.42;
    } else if (kind === 'yorker') {
      s.targetZ = 0.88;
    } else if (s.targetZ < 0.5 || s.targetZ > 0.84) {
      s.targetZ = 0.66;
    }
    const len = classifyLength(s.targetZ).toUpperCase();
    const handedX = s.opponentHandedness === 'LHB' ? -s.targetX : s.targetX;
    const line = classifyLine(handedX).replace('_', ' ').toUpperCase();
    setBowlAimTag(`${len} · ${line}`);
  }, []);

  const releaseBowl = useCallback(() => {
    const s = simRef.current;
    if (
      s.role !== 'bowling' ||
      s.phase !== 'bowling_release' ||
      s.inningsLocked ||
      s.pendingFinish ||
      s.ballResolved
    ) {
      return;
    }
    cameraReleaseQualityRef.current = null;
    bowlingRunupRef.current = 1;
    const val = releaseValRef.current;
    const quality = Math.max(0.1, 1 - Math.abs(val - 0.5) * 2.1);
    const kindMeta = BOWL_DELIVERIES.find((d) => d.kind === s.selectedBowlKind) ?? BOWL_DELIVERIES[0];
    const delivery = buildPlayerDelivery(
      config.stadiumId,
      s.bowlingSide,
      kindMeta.style,
      kindMeta.kind,
      s.targetX,
      s.targetZ,
      quality
    );
    s.delivery = delivery;
    s.phase = 'flight';
    s.phaseTimer = 0;
    s.phaseDuration = computeFlightDuration(delivery, s.difficulty);
    s.bouncePlayed = false;
    s.shotTriggered = false;
    s.pendingResolution = null;
    s.ballResolved = false;
    setCurrentDelivery(delivery);
    setBowlReleaseSweetSpot(false);
    setBowlCueText('BOWL!');
    setShowBowlTelemetry(false);
    setPhaseUi('flight');
    triggerHaptic(22);
    soundEngine.playReleaseChime();
    setCommentary(`${delivery.label} delivered at ${delivery.speedKph} kph!`);
  }, [config.stadiumId]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const k = e.key.toLowerCase();

      if (k === 'escape' || k === 'p') {
        if (!showCalibration && !inningsBreak) setPaused((prev) => !prev);
        return;
      }

      const s = simRef.current;
      if (s.paused || s.calibrating || s.inningsBreak || s.inningsLocked || s.pendingFinish) return;

      if (s.role === 'batting') {
        if (k === ' ' || k === 'shift') {
          e.preventDefault();
          setLofted((prev) => !prev);
          soundEngine.playClick();
          return;
        }
        const map: Record<string, ShotZone> = {
          q: 'back_leg',
          w: 'back_middle',
          e: 'back_off',
          a: 'front_leg',
          s: 'front_middle',
          d: 'front_off',
          arrowleft: s.handedness === 'RHB' ? 'front_leg' : 'front_off',
          arrowright: s.handedness === 'RHB' ? 'front_off' : 'front_leg',
          arrowup: 'back_middle',
          arrowdown: 'front_middle',
        };
        if (map[k]) {
          e.preventDefault();
          executeBattingCommand({ zone: map[k], source: 'keyboard' });
        }
      } else {
        if (k === ' ' || k === 'enter') {
          e.preventDefault();
          if (s.phase === 'bowling_target') startReleaseMeter();
          else if (s.phase === 'bowling_release') releaseBowl();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [executeBattingCommand, inningsBreak, releaseBowl, showCalibration, startReleaseMeter]);

  // Main 60fps requestAnimationFrame loop
  useEffect(() => {
    const tick = (ts: number) => {
      if (!lastTsRef.current) lastTsRef.current = ts;
      const dt = Math.min(0.05, (ts - lastTsRef.current) / 1000);
      lastTsRef.current = ts;

      const s = simRef.current;

      if (!s.paused && !s.calibrating && !s.inningsBreak && !s.outOfPosition) {
        if (hitstopRef.current > 0) {
          hitstopRef.current = Math.max(0, hitstopRef.current - dt);
        } else {
          s.shake = Math.max(0, s.shake - dt * 26);
          s.flashAlpha = Math.max(0, s.flashAlpha - dt * 2.8);
          if (s.swingAnim > 0 && s.swingAnim < 1) {
            s.swingAnim = Math.min(1, s.swingAnim + dt * 3.8);
          }
          if (s.umpireSignal !== 'idle') {
            s.umpireAnim = Math.min(1, s.umpireAnim + dt * 1.4);
          }

          if (s.particles.length > 0) {
            let writeIdx = 0;
            for (let i = 0; i < s.particles.length; i++) {
              const p = s.particles[i];
              p.life -= dt;
              if (p.life > 0) {
                p.x += p.vx * dt;
                p.y += p.vy * dt;
                p.vy += 320 * dt;
                s.particles[writeIdx++] = p;
              }
            }
            s.particles.length = writeIdx;
          }

          if (s.stumpsBroken) {
            for (const d of s.stumpDebris) {
              d.x += d.vx * dt;
              d.y += d.vy * dt;
              d.vy += 580 * dt;
              d.rot += d.vrot * dt;
            }
          }

          if (s.phase === 'bowling_release' && !s.inningsLocked) {
            bowlingRunupRef.current = Math.min(1, bowlingRunupRef.current + dt / 1.05);
            const runP = bowlingRunupRef.current;
            const stepMarks = [0.18, 0.40, 0.62, 0.82];
            if (s.footstepIdx < stepMarks.length && runP >= stepMarks[s.footstepIdx]) {
              soundEngine.playFootstep(0.65 + runP * 0.6);
              s.footstepIdx += 1;
            }

            releaseValRef.current += releaseDirRef.current * 1.58 * dt;
            if (releaseValRef.current >= 1) {
              releaseValRef.current = 1;
              releaseDirRef.current = -1;
            } else if (releaseValRef.current <= 0) {
              releaseValRef.current = 0;
              releaseDirRef.current = 1;
            }
            const inZone = releaseValRef.current >= 0.37 && releaseValRef.current <= 0.63;
            setBowlReleaseSweetSpot((prev) => (prev === inZone ? prev : inZone));
            if (releaseNeedleRef.current) {
              releaseNeedleRef.current.style.left = `${releaseValRef.current * 100}%`;
            }
          }

          if (s.phase === 'ready' && !s.inningsLocked) {
            s.phaseTimer += dt;
            if (s.phaseTimer >= s.phaseDuration) {
              s.phase = 'runup';
              s.phaseTimer = 0;
              s.phaseDuration = 0.96;
              s.footstepIdx = 0;
              // Clear pre-ball idle fidgets cleanly before bowler begins run-up
              detectorRef.current.clearSamples(ballSeqRef.current);
              setPhaseUi('runup');
            }
          } else if (s.phase === 'runup' && !s.inningsLocked) {
            s.phaseTimer += dt;
            const rp = s.phaseTimer / s.phaseDuration;
            const stepMarks = [0.18, 0.38, 0.56, 0.72, 0.88];
            if (s.footstepIdx < stepMarks.length && rp >= stepMarks[s.footstepIdx]) {
              soundEngine.playFootstep(0.65 + rp * 0.65);
              s.footstepIdx += 1;
            }
            if (s.phaseTimer >= s.phaseDuration) {
              s.phase = 'flight';
              s.phaseTimer = 0;
              s.phaseDuration = computeFlightDuration(s.delivery, s.difficulty);
              s.pendingResolution = null;
              // Keep a late-runup pointer drag alive across release so swipes initiated just before
              // ball release aren't discarded mid-gesture; only purge stale fired gestures.
              if (swipeRef.current?.fired) {
                swipeRef.current = null;
              }
              flightStartMsRef.current = performance.now();
              flightTrackingLostRef.current = lostTrackingMsRef.current >= 160;
              predictedContactTimeMsRef.current = predictBallContactTimeMs(
                flightStartMsRef.current,
                s.phaseDuration
              );
              if (!s.shotTriggered) {
                shotDebugRef.current = {
                  ...createEmptyShotDebugInfo(ballSeqRef.current),
                  predictedContactTimeMs: Math.round(predictedContactTimeMsRef.current),
                };
                if (showDebugOverlayRef.current) {
                  setShotDebugSnap(shotDebugRef.current);
                }
                const curSwingPhase = detectorRef.current.getPhase();
                const curWristSpeed = detectorRef.current.getLastSpeed();
                // Preserve live anticipation swings initiated in late run-up; only clear completely idle stance
                if (
                  curSwingPhase !== 'BACKLIFT' &&
                  curSwingPhase !== 'DOWNSWING' &&
                  curSwingPhase !== 'CONTACT' &&
                  curWristSpeed < 0.45
                ) {
                  detectorRef.current.clearSamples(ballSeqRef.current);
                }
              }
              triggerHaptic(18);
              soundEngine.playReleaseChime();
              setPhaseUi('flight');
              if (timingMarkerRef.current) {
                timingMarkerRef.current.style.left = '0%';
              }
            }
          } else if (s.phase === 'flight' && !s.inningsLocked) {
            s.phaseTimer += dt;
            const prog = s.phaseTimer / s.phaseDuration;
            if (timingMarkerRef.current) {
              timingMarkerRef.current.style.left = `${Math.min(100, prog * 100)}%`;
            }
            if (s.role === 'bowling' && prog >= 0.32) {
              setBowlCueText((prev) => (prev === null ? prev : null));
            }

            const bounceProg = s.delivery
              ? s.role === 'bowling'
                ? Math.max(0.20, Math.min(0.95, (s.delivery.bounceZ - 0.14) / 0.86))
                : s.delivery.bounceZ - 0.08
              : 0.7;

            if (s.delivery && !s.bouncePlayed && prog >= bounceProg && s.delivery.bounceZ < 0.97) {
              s.bouncePlayed = true;
              soundEngine.playBounce();
              const canvas = canvasRef.current;
              if (canvas) {
                const g = getPitchGeom(canvas.clientWidth, canvas.clientHeight);
                const visualZ = s.role === 'bowling' ? bowlingScreenZ(s.delivery.bounceZ) : s.delivery.bounceZ;
                const bp = projectPitch(g, s.delivery.bounceX, visualZ);
                spawnBurst(bp.px, bp.py, '#E5D3B3', 10, 105);
              }
            }

            // Clear any stale queued resolution from a previous delivery ID
            if (s.pendingResolution && s.pendingResolution.deliveryId !== ballSeqRef.current) {
              s.pendingResolution = null;
            }

            // Commit queued shot / wicket outcome ONLY once the ball physically reaches contact (0.84) or stumps (0.99)
            if (
              s.pendingResolution &&
              s.pendingResolution.deliveryId === ballSeqRef.current &&
              prog >= s.pendingResolution.resolveAtProg &&
              !s.ballResolved
            ) {
              const pending = s.pendingResolution;
              s.pendingResolution = null;
              commitOutcome(pending.outcome, pending.delivery);
            } else if (prog >= 1.24 && s.delivery && !s.ballResolved && !s.pendingResolution) {
              if (s.role === 'batting' && !s.shotTriggered) {
                const poseStalledDuringFlight =
                  lastPoseCallbackWallMsRef.current > 0 &&
                  performance.now() - lastPoseCallbackWallMsRef.current >= 360;
                const trackingUnreliable =
                  controlModeRef.current === 'camera' &&
                  cameraActiveRef.current &&
                  (flightTrackingLostRef.current ||
                    lostTrackingMsRef.current >= 160 ||
                    cpuFallbackInFlightRef.current ||
                    poseStalledDuringFlight);

                const outcome = trackingUnreliable
                  ? {
                      runs: 0,
                      isFour: false,
                      isSix: false,
                      isWide: false,
                      isDeadBall: true,
                      dismissal: null,
                      shotZone: null,
                      shotLabel: 'Dead Ball',
                      lofted: false,
                      timing: 'MISSED' as const,
                      timingDelta: 0,
                      exitSpeedKph: 0,
                      distanceM: 0,
                      radarAngle: 0,
                      radarDistFrac: 0.06,
                      loftHeight: 0,
                      commentary: 'Tracking lost during delivery — Dead Ball, not out.',
                      ballLabel: s.delivery.label,
                      timingClass: 'MISSED' as const,
                      contactResult: 'MISS' as const,
                    }
                  : evaluateShot(
                      s.delivery,
                      null,
                      1,
                      false,
                      config.stadiumId,
                      s.handedness,
                      s.difficulty,
                      s.fieldPreset,
                      1.0,
                      {
                        flightDurationSec: s.phaseDuration,
                        flightProgress: prog,
                      }
                    );
                shotDebugRef.current = {
                  ...shotDebugRef.current,
                  deliveryId: ballSeqRef.current,
                  predictedContactTimeMs:
                    predictedContactTimeMsRef.current > 0
                      ? Math.round(predictedContactTimeMsRef.current)
                      : null,
                  swingDetected: false,
                  timingClassification: 'MISSED',
                  shotExecuted: false,
                  contactResult: 'MISS',
                  shotLabel: outcome.shotLabel,
                };
                if (showDebugOverlayRef.current) {
                  setShotDebugSnap(shotDebugRef.current);
                }
                commitOutcome(outcome, s.delivery);
              } else if (s.role === 'bowling' && !s.shotTriggered) {
                s.shotTriggered = true;
                const releaseQuality =
                  cameraReleaseQualityRef.current ??
                  Math.max(0.1, 1 - Math.abs(releaseValRef.current - 0.5) * 2.1);
                cameraReleaseQualityRef.current = null;
                const outcome = simulateBotShot(
                  s.delivery,
                  releaseQuality,
                  config.stadiumId,
                  s.difficulty,
                  s.fieldPreset,
                  s.opponentHandedness
                );
                s.swingAnim = 0.01;
                commitOutcome(outcome, s.delivery);
              }
            }
          } else if (s.phase === 'result') {
            s.phaseTimer += dt;
            if (s.role === 'bowling' && s.phaseTimer >= 0.22) {
              setShowBowlTelemetry((prev) => (prev ? prev : true));
            }
            if (s.phaseTimer >= s.phaseDuration) {
              startNextBallOrTransition();
            }
          }
        }
      }

      let frameRenderState = renderStateRef.current;
      if (!frameRenderState) {
        frameRenderState = {
          stadiumId: config.stadiumId,
          playerTeam,
          opponentTeam,
          role: s.role,
          handedness: s.handedness,
          opponentHandedness: s.opponentHandedness,
          fieldPreset: s.fieldPreset,
          showBounceRing: s.showBounceRing,
          phase: s.phase,
          phaseProgress: s.phaseDuration > 0 ? Math.min(1, s.phaseTimer / s.phaseDuration) : 0,
          delivery: s.delivery,
          outcome: s.outcome,
          activeShotZone: s.activeShotZone,
          activeLofted: s.activeLofted,
          swingAnimProgress: s.swingAnim,
          umpireSignal: s.umpireSignal,
          umpireAnim: s.umpireAnim,
          shake: s.shake,
          flashAlpha: s.flashAlpha,
          particles: s.particles,
          stumpDebris: s.stumpDebris,
          stumpsBroken: s.stumpsBroken,
          bowlingSide: s.bowlingSide,
          bowlingRunupProgress: bowlingRunupRef.current,
          targetX: s.targetX,
          targetZ: s.targetZ,
          hoverX: s.hoverX,
          hoverZ: s.hoverZ,
          showFieldDebug: showDebugOverlayRef.current,
          cameraActive: cameraActiveRef.current,
          nowMs: ts,
        };
        renderStateRef.current = frameRenderState;
      } else {
        frameRenderState.stadiumId = config.stadiumId;
        frameRenderState.playerTeam = playerTeam;
        frameRenderState.opponentTeam = opponentTeam;
        frameRenderState.role = s.role;
        frameRenderState.handedness = s.handedness;
        frameRenderState.opponentHandedness = s.opponentHandedness;
        frameRenderState.fieldPreset = s.fieldPreset;
        frameRenderState.showBounceRing = s.showBounceRing;
        frameRenderState.phase = s.phase;
        frameRenderState.phaseProgress = s.phaseDuration > 0 ? Math.min(1, s.phaseTimer / s.phaseDuration) : 0;
        frameRenderState.delivery = s.delivery;
        frameRenderState.outcome = s.outcome;
        frameRenderState.activeShotZone = s.activeShotZone;
        frameRenderState.activeLofted = s.activeLofted;
        frameRenderState.swingAnimProgress = s.swingAnim;
        frameRenderState.umpireSignal = s.umpireSignal;
        frameRenderState.umpireAnim = s.umpireAnim;
        frameRenderState.shake = s.shake;
        frameRenderState.flashAlpha = s.flashAlpha;
        frameRenderState.particles = s.particles;
        frameRenderState.stumpDebris = s.stumpDebris;
        frameRenderState.stumpsBroken = s.stumpsBroken;
        frameRenderState.bowlingSide = s.bowlingSide;
        frameRenderState.bowlingRunupProgress = bowlingRunupRef.current;
        frameRenderState.targetX = s.targetX;
        frameRenderState.targetZ = s.targetZ;
        frameRenderState.hoverX = s.hoverX;
        frameRenderState.hoverZ = s.hoverZ;
        frameRenderState.showFieldDebug = showDebugOverlayRef.current;
        frameRenderState.cameraActive = cameraActiveRef.current;
        frameRenderState.nowMs = ts;
      }

      // Render 2D Canvas strictly as fallback when WebGL 3D is unavailable
      const canvas = canvasRef.current;
      if (canvas && !threeCtrlRef.current) {
        const isMob =
          /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
        const dpr = Math.min(window.devicePixelRatio || 1, isMob ? 1.75 : 2);
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (w > 0 && h > 0 && (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr))) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx && w > 0 && h > 0) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderFrame(ctx, w, h, bgImgRef.current, frameRenderState);
        }
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [commitOutcome, config.stadiumId, opponentTeam, playerTeam, spawnBurst, startNextBallOrTransition]);

  // Mount unified Three.js 3D stadium & pitch world (serves both Batting POV and Bowling POV)
  useEffect(() => {
    if (!threeAvailable) return;
    const mountEl = threeMountRef.current;
    if (!mountEl) return;

    const getFallbackState = (): RenderState => ({
      stadiumId: config.stadiumId,
      playerTeam,
      opponentTeam,
      role: simRef.current.role,
      handedness: simRef.current.handedness,
      opponentHandedness: simRef.current.opponentHandedness,
      fieldPreset: simRef.current.fieldPreset,
      showBounceRing: simRef.current.showBounceRing,
      phase: simRef.current.phase,
      phaseProgress: 0,
      delivery: simRef.current.delivery,
      outcome: simRef.current.outcome,
      activeShotZone: simRef.current.activeShotZone,
      activeLofted: simRef.current.activeLofted,
      swingAnimProgress: simRef.current.swingAnim,
      umpireSignal: simRef.current.umpireSignal,
      umpireAnim: simRef.current.umpireAnim,
      shake: simRef.current.shake,
      flashAlpha: simRef.current.flashAlpha,
      particles: simRef.current.particles,
      stumpDebris: simRef.current.stumpDebris,
      stumpsBroken: simRef.current.stumpsBroken,
      bowlingSide: simRef.current.bowlingSide,
      bowlingRunupProgress: 0,
      targetX: simRef.current.targetX,
      targetZ: simRef.current.targetZ,
      hoverX: simRef.current.hoverX,
      hoverZ: simRef.current.hoverZ,
      showFieldDebug: showDebugOverlayRef.current,
      nowMs: performance.now(),
    });

    const ctrl = createCricket3DScene(
      mountEl,
      () => renderStateRef.current ?? getFallbackState(),
      () => setThreeAvailable(false)
    );
    threeCtrlRef.current = ctrl;

    const handleWinResize = () => {
      ctrl.resize(mountEl.clientWidth, mountEl.clientHeight);
    };
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          ctrl.resize(entry.contentRect.width, entry.contentRect.height);
        }
      });
      ro.observe(mountEl);
    } else {
      window.addEventListener('resize', handleWinResize);
    }

    return () => {
      if (ro) {
        ro.disconnect();
      } else {
        window.removeEventListener('resize', handleWinResize);
      }
      ctrl.dispose();
      if (threeCtrlRef.current === ctrl) {
        threeCtrlRef.current = null;
      }
    };
  }, [config.stadiumId, opponentTeam, playerTeam, threeAvailable]);

  // Unified pointer handlers: Bowling Target Aim (Tap & Drag) + Batting Touch Swipe
  const updateAimTag = (x: number, z: number) => {
    const len = classifyLength(z).toUpperCase();
    const handedX = simRef.current.opponentHandedness === 'LHB' ? -x : x;
    const line = classifyLine(handedX).replace('_', ' ').toUpperCase();
    setBowlAimTag(`${len} · ${line}`);
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    const s = simRef.current;
    if (s.paused || s.calibrating || s.inningsBreak || s.inningsLocked || s.pendingFinish) return;

    if (s.role === 'bowling' && s.phase === 'bowling_target') {
      const hit = threeCtrlRef.current?.screenToPitchTarget
        ? threeCtrlRef.current.screenToPitchTarget(e.clientX, e.clientY)
        : (() => {
            const rect = e.currentTarget.getBoundingClientRect();
            return screenToPitch(
              getPitchGeom(rect.width, rect.height),
              e.clientX - rect.left,
              e.clientY - rect.top,
              'bowling'
            );
          })();
      if (hit) {
        aimDragPointerRef.current = e.pointerId;
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore synthetic events without active pointer
        }
        s.targetX = hit.x;
        s.targetZ = hit.z;
        updateAimTag(hit.x, hit.z);
        soundEngine.playClick();
      }
      return;
    }

    const allowLateRunupSwipe =
      s.phase === 'runup' && s.phaseDuration > 0 && s.phaseTimer / s.phaseDuration >= 0.65;
    if (
      s.role === 'batting' &&
      (s.phase === 'flight' || allowLateRunupSwipe) &&
      !s.ballResolved &&
      !s.shotTriggered
    ) {
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore synthetic events without active pointer
      }
      swipeRef.current = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        t: performance.now(),
        fired: false,
      };
    }
  };

  const classifySwipeIntent = (
    dx: number,
    dy: number,
    zone: ShotZone,
    lofted: boolean,
    swipePower: number,
    deliveryStyle: DeliverySpec['style'] | undefined
  ): ShotIntentClass => {
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    const isHorizontalLegSweep =
      zone === 'front_leg' &&
      absDx >= 32 &&
      (absDy <= absDx * 0.48 || (deliveryStyle === 'spin' && absDx >= absDy * 1.15 && dy >= -28));
    if (isHorizontalLegSweep) return 'sweep';
    if (lofted) return 'lofted';
    if (swipePower >= 1.12 && zone === 'front_middle') return 'power_drive';
    if (zone === 'back_leg') return 'pull';
    if (zone === 'back_off') return 'cut';
    if (zone === 'front_leg') return 'leg_flick';
    if (zone === 'front_off') return 'off_drive';
    return 'straight_drive';
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const s = simRef.current;
    if (s.role === 'bowling' && s.phase === 'bowling_target') {
      const hit = threeCtrlRef.current?.screenToPitchTarget
        ? threeCtrlRef.current.screenToPitchTarget(e.clientX, e.clientY)
        : (() => {
            const rect = e.currentTarget.getBoundingClientRect();
            return screenToPitch(
              getPitchGeom(rect.width, rect.height),
              e.clientX - rect.left,
              e.clientY - rect.top,
              'bowling'
            );
          })();
      s.hoverX = hit ? hit.x : null;
      s.hoverZ = hit ? hit.z : null;
      if (hit && aimDragPointerRef.current === e.pointerId) {
        s.targetX = hit.x;
        s.targetZ = hit.z;
        updateAimTag(hit.x, hit.z);
      }
      return;
    }

    if (
      s.role === 'batting' &&
      swipeRef.current &&
      swipeRef.current.pointerId === e.pointerId &&
      !swipeRef.current.fired &&
      s.phase === 'flight' &&
      !s.shotTriggered &&
      !s.ballResolved &&
      !s.inningsLocked &&
      !s.paused &&
      !s.calibrating &&
      !s.inningsBreak
    ) {
      const dx = e.clientX - swipeRef.current.x;
      const dy = e.clientY - swipeRef.current.y;
      const dist = Math.hypot(dx, dy);
      const flightProg = s.phaseDuration > 0 ? s.phaseTimer / s.phaseDuration : 0;
      if (dist >= 48 && flightProg >= MIN_SWING_FLIGHT_PROGRESS) {
        const mapped = mapSwipeToShot(dx, dy, s.handedness, s.lofted);
        if (mapped) {
          const dtSec = Math.max(0.035, (performance.now() - swipeRef.current.t) / 1000);
          const speedPx = dist / dtSec;
          const swipePower = Math.max(0.84, Math.min(1.22, 0.84 + (speedPx - 320) / 1900));
          const swipeClass = classifySwipeIntent(
            dx,
            dy,
            mapped.zone,
            mapped.lofted,
            swipePower,
            s.delivery?.style
          );
          swipeRef.current.fired = true;
          executeBattingCommand({
            zone: mapped.zone,
            shotClass: swipeClass,
            lofted: mapped.lofted,
            powerScale: swipePower,
            source: 'swipe',
          });
        }
      }
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    if (aimDragPointerRef.current === e.pointerId) {
      aimDragPointerRef.current = null;
    }
    const s = simRef.current;
    if (!swipeRef.current || swipeRef.current.pointerId !== e.pointerId) return;

    if (
      !swipeRef.current.fired &&
      s.role === 'batting' &&
      s.phase === 'flight' &&
      !s.shotTriggered &&
      !s.ballResolved &&
      !s.inningsLocked &&
      !s.paused &&
      !s.calibrating &&
      !s.inningsBreak
    ) {
      const dx = e.clientX - swipeRef.current.x;
      const dy = e.clientY - swipeRef.current.y;
      const dist = Math.hypot(dx, dy);
      const flightProg = s.phaseDuration > 0 ? s.phaseTimer / s.phaseDuration : 0;
      const mapped = flightProg >= MIN_SWING_FLIGHT_PROGRESS ? mapSwipeToShot(dx, dy, s.handedness, s.lofted) : null;
      if (mapped) {
        const dtSec = Math.max(0.035, (performance.now() - swipeRef.current.t) / 1000);
        const speedPx = dist / dtSec;
        const swipePower = Math.max(0.84, Math.min(1.22, 0.84 + (speedPx - 320) / 1900));
        const swipeClass = classifySwipeIntent(
          dx,
          dy,
          mapped.zone,
          mapped.lofted,
          swipePower,
          s.delivery?.style
        );
        swipeRef.current.fired = true;
        executeBattingCommand({
          zone: mapped.zone,
          shotClass: swipeClass,
          lofted: mapped.lofted,
          powerScale: swipePower,
          source: 'swipe',
        });
      }
    }

    swipeRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if pointer already released
    }
  };

  const activeRoleBalls = ballLog.filter((b) => b.role === role);
  const currentOverNum = Math.floor((role === 'batting' ? playerBalls : opponentBalls) / 6);
  const overBalls = activeRoleBalls.filter((b) => b.over === currentOverNum).slice(-7);

  const runsNeeded =
    targetRuns !== null
      ? Math.max(0, targetRuns - (role === 'batting' ? playerRuns : opponentRuns))
      : null;
  const ballsRemaining =
    config.mode === 'nets'
      ? null
      : Math.max(0, config.overs * 6 - (role === 'batting' ? playerBalls : opponentBalls));

  const topRowShots =
    settings.handedness === 'RHB' ? [SHOTS[0], SHOTS[1], SHOTS[2]] : [SHOTS[2], SHOTS[1], SHOTS[0]];
  const botRowShots =
    settings.handedness === 'RHB' ? [SHOTS[3], SHOTS[4], SHOTS[5]] : [SHOTS[5], SHOTS[4], SHOTS[3]];

  const activeTeamScore = role === 'batting' ? playerRuns : opponentRuns;
  const activeTeamWkts = Math.min(effectiveMaxWkts, role === 'batting' ? playerWickets : opponentWickets);
  const activeTeamBalls = role === 'batting' ? playerBalls : opponentBalls;
  const activeTeamObj = role === 'batting' ? playerTeam : opponentTeam;
  const showShotButtons = role === 'batting' && controlMode === 'buttons';

  const pipBottomOffsetClass =
    role === 'bowling'
      ? phaseUi === 'bowling_target'
        ? 'bottom-[190px] sm:bottom-28'
        : 'bottom-[138px] sm:bottom-28'
      : controlMode === 'buttons'
        ? 'bottom-[216px] sm:bottom-28'
        : controlMode === 'swipe'
          ? 'bottom-[138px] sm:bottom-28'
          : 'bottom-[104px] sm:bottom-4';

  return (
    <div className="relative w-full h-[var(--app-height,100dvh)] overflow-hidden bg-[#090F1B] select-none">
      {/* Shared Interactive Stage: Unified Three.js 3D Stadium (Batting & Bowling POV) + 2D Fallback Canvas */}
      <div
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={(e) => {
          swipeRef.current = null;
          aimDragPointerRef.current = null;
          try {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            // Ignore
          }
        }}
        className={`relative w-full h-full touch-none ${
          role === 'bowling' && phaseUi === 'bowling_target' ? 'cursor-crosshair' : 'cursor-default'
        }`}
      >
        {threeAvailable && (
          <div ref={threeMountRef} className="absolute inset-0 w-full h-full" />
        )}
        <canvas
          ref={canvasRef}
          className={`w-full h-full block ${threeAvailable ? 'hidden' : ''}`}
        />
      </div>

      {/* TOP BROADCAST SCOREBOARD BAR */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 pt-safe pl-safe pr-safe pb-1 sm:p-4 flex items-start justify-between gap-1 sm:gap-2">
        <div className="pointer-events-none flex flex-col items-start gap-1.5 min-w-0 flex-1 overflow-hidden">
          <div className="pointer-events-auto flex items-center gap-2 sm:gap-5 max-w-full overflow-hidden rounded-xl bg-[#090F1B]/92 border border-white/12 px-2 sm:px-5 py-1.5 sm:py-2">
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
              <span
                className="w-1.5 sm:w-2.5 h-6 sm:h-8 rounded-sm shrink-0"
                style={{ backgroundColor: activeTeamObj.primary }}
              />
              <div className="min-w-0">
                <div className="flex items-baseline gap-1 sm:gap-2 whitespace-nowrap">
                  <span className="text-[10px] sm:text-xs font-semibold text-slate-300">{activeTeamObj.short}</span>
                  <span className="font-display text-lg sm:text-3xl leading-none text-white tabular-nums">
                    {activeTeamScore}/{activeTeamWkts}
                  </span>
                  <span className="font-mono-num text-[10px] sm:text-xs text-slate-400">
                    {formatOvers(activeTeamBalls)}
                    {config.mode !== 'nets' ? `/${config.overs}` : ''}
                  </span>
                </div>
                <div className="hidden sm:block text-[11px] text-slate-300 leading-tight mt-0.5 font-mono-num truncate">
                  {runsNeeded !== null && ballsRemaining !== null
                    ? `Need ${runsNeeded} off ${ballsRemaining} · ${role === 'batting' ? 'Chase' : 'Defend'}`
                    : config.mode === 'nets'
                      ? `Nets · ${strikerUi.name}* ${strikerUi.runs}(${strikerUi.balls})`
                      : `${strikerUi.name}* ${strikerUi.runs}(${strikerUi.balls}) · ${nonStrikerUi.name} ${nonStrikerUi.runs}(${nonStrikerUi.balls})`}
                  {extrasUi > 0 ? ` · Ext ${extrasUi}` : ''}
                </div>
              </div>
            </div>

            <div className="hidden sm:flex items-center gap-1.5 pl-4 border-l border-white/12">
              {overBalls.length === 0 ? (
                <span className="text-xs text-slate-500 font-mono-num">Over {currentOverNum + 1}</span>
              ) : (
                overBalls.map((b, i) => (
                  <span
                    key={i}
                    className={`w-6 h-6 rounded-full text-[11px] font-bold font-mono-num flex items-center justify-center ${
                      b.dismissal
                        ? 'bg-red-500/90 text-white'
                        : b.isSix
                          ? 'bg-[#FFC20F] text-[#090F1B]'
                          : b.isFour
                            ? 'bg-[#78FF06] text-[#090F1B]'
                            : b.isWide || b.isNoBall
                              ? 'bg-rose-500/85 text-white'
                              : 'bg-white/12 text-slate-200'
                    }`}
                  >
                    {b.dismissal ? 'W' : b.isWide ? 'Wd' : b.isNoBall ? 'Nb' : b.runs}
                  </span>
                ))
              )}
            </div>
          </div>

          {role === 'bowling' && !outOfPositionBanner.active && !inningsBreak && (
            <div className="sm:hidden inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#090F1B]/92 border border-white/12 px-2.5 py-1 text-[11px] font-mono-num">
              <span className="font-bold text-[#38BDF8]">
                {(BOWL_DELIVERIES.find((d) => d.kind === selectedBowlKind)?.style ?? 'fast').toUpperCase()}
              </span>
              {ballsRemaining !== null && (
                <>
                  <span className="text-slate-500">·</span>
                  <span className="font-semibold text-white">{ballsRemaining} BALLS LEFT</span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Right Controls + Live Control Mode Switcher */}
        <div className="pointer-events-auto flex items-center gap-1 sm:gap-2 shrink-0">
          {config.mode === 'nets' && (
            <div className="hidden md:flex items-center rounded-lg bg-[#090F1B]/92 border border-white/12 p-1 text-xs">
              {(['mixed', 'fast', 'spin'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setNetsFilter(f)}
                  className={`px-2.5 py-1 rounded capitalize transition-colors cursor-pointer ${
                    netsFilter === f
                      ? 'bg-[#78FF06] text-[#090F1B] font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          )}

          {/* Seamless Control Mode Switcher (Cam / Swipe / Buttons) */}
          <div className="flex items-center rounded-lg bg-[#090F1B]/92 border border-white/12 p-0.5 text-[10px] sm:text-[11px]">
            {([
              { id: 'camera' as ControlMode, label: 'Cam' },
              { id: 'swipe' as ControlMode, label: 'Swipe' },
              { id: 'buttons' as ControlMode, label: 'Btns' },
            ]).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => switchControlMode(m.id)}
                className={`px-1.5 sm:px-2 py-1.5 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  controlMode === m.id
                    ? 'bg-[#78FF06] text-[#090F1B]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {cameraActive && (
            <button
              type="button"
              onClick={handleRecalibrate}
              title="Recalibrate camera stance"
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-[#0F261A]/94 border border-[#78FF06]/60 text-[#78FF06] text-xs font-semibold cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          )}

          {role === 'batting' && (
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ handedness: settings.handedness === 'RHB' ? 'LHB' : 'RHB' })
              }
              title="Switch batting handedness"
              className="px-1.5 sm:px-2.5 py-1.5 sm:py-2 rounded-lg bg-[#090F1B]/92 border border-white/12 text-[10px] sm:text-xs font-mono-num font-bold text-slate-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              {settings.handedness}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowFieldRadar((v) => !v)}
            aria-label="Toggle field radar"
            title="Toggle Field Radar"
            className={`p-1.5 sm:p-2 rounded-lg border transition-colors cursor-pointer ${
              showFieldRadar
                ? 'bg-[#78FF06]/20 border-[#78FF06]/70 text-[#78FF06]'
                : 'bg-[#090F1B]/92 border-white/12 text-slate-200 hover:text-white hover:bg-white/10'
            }`}
          >
            <Radar className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onUpdateSettings({ soundEnabled: !settings.soundEnabled })}
            aria-label="Toggle sound"
            className="p-1.5 sm:p-2 rounded-lg bg-[#090F1B]/92 border border-white/12 text-slate-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            {settings.soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label="Pause match"
            className="p-1.5 sm:p-2 rounded-lg bg-[#090F1B]/92 border border-white/12 text-slate-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Pause className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* LIVE OUT-OF-POSITION AUTO-PAUSE COMMAND BANNER */}
      {outOfPositionBanner.active && !showCalibration && !paused && !inningsBreak && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 w-[92%] max-w-xl pointer-events-auto">
          <div className="rounded-xl border border-amber-400/70 bg-[#090F1B]/96 px-4 py-3 shadow-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-amber-300 uppercase tracking-wide">
                  Match Auto-Paused · Out of Position
                </div>
                <div className="text-sm font-medium text-white leading-snug">
                  {outOfPositionBanner.command}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCameraFallback}
              className="self-start sm:self-center px-3 py-1.5 rounded-lg border border-white/15 bg-white/8 text-xs font-semibold text-slate-200 hover:bg-white/15 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Switch to Swipe
            </button>
          </div>
        </div>
      )}

      {/* DESKTOP BOWLING STYLE & BALLS LEFT CHIP (matching Ref 3 header readout) */}
      {role === 'bowling' &&
        !outOfPositionBanner.active &&
        !inningsBreak &&
        !(currentDelivery && (phaseUi === 'runup' || phaseUi === 'flight')) && (
          <div className="pointer-events-none hidden sm:flex absolute top-5 left-1/2 -translate-x-1/2 z-20 items-center gap-2 rounded-lg bg-[#090F1B]/92 border border-white/12 px-3 py-1 text-[11px] font-mono-num">
            <span className="font-bold text-[#38BDF8]">
              {(BOWL_DELIVERIES.find((d) => d.kind === selectedBowlKind)?.style ?? 'fast').toUpperCase()}
            </span>
            {ballsRemaining !== null && (
              <>
                <span className="text-slate-500">·</span>
                <span className="font-semibold text-white">{ballsRemaining} BALLS LEFT</span>
              </>
            )}
          </div>
        )}

      {/* LIVE DELIVERY SPEED GUN (Batting POV & active non-result flight) */}
      {!outOfPositionBanner.active && currentDelivery && (phaseUi === 'runup' || phaseUi === 'flight' || (role === 'batting' && phaseUi === 'result')) && (
        <div className="pointer-events-none absolute top-20 sm:top-5 left-1/2 -translate-x-1/2 z-20 hidden sm:flex items-center gap-2 rounded-lg bg-[#090F1B]/92 border border-white/12 px-3.5 py-1.5 text-xs">
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: currentDelivery.color }} />
          <span className="font-semibold text-white">{currentDelivery.label}</span>
          <span className="text-slate-500">·</span>
          <span className="font-mono-num text-[#78FF06] font-bold">{currentDelivery.speedKph} kph</span>
          {phaseUi === 'result' && lastOutcome && lastOutcome.exitSpeedKph > 0 && (
            <>
              <span className="text-slate-500">→</span>
              <span className="font-mono-num text-[#FFC20F] font-bold">
                {lastOutcome.exitSpeedKph} kph off bat
              </span>
            </>
          )}
        </div>
      )}

      {/* BOWLING RELEASE & FLIGHT CUES (Ref 1 & Ref 3: SWING NOW! / BOWL!) */}
      {role === 'bowling' && phaseUi === 'bowling_release' && bowlReleaseSweetSpot && !paused && !showCalibration && (
        <div className="pointer-events-none absolute inset-x-0 top-[24%] z-20 flex justify-center">
          <div className="px-4 py-1.5 rounded-lg bg-[#78FF06] text-[#090F1B] font-display text-2xl sm:text-3xl tracking-wider shadow-[0_0_24px_rgba(120,255,6,0.65)] animate-pulse">
            RELEASE NOW!
          </div>
        </div>
      )}
      {role === 'bowling' && phaseUi === 'flight' && bowlCueText && (
        <div className="pointer-events-none absolute inset-x-0 top-[22%] z-20 flex justify-center">
          <div className="px-4 py-1 rounded-lg bg-[#38BDF8]/92 text-[#090F1B] font-display text-2xl sm:text-3xl tracking-wider shadow-[0_0_20px_rgba(56,189,248,0.6)]">
            {bowlCueText}
          </div>
        </div>
      )}

      {/* CORNER WAGON WHEEL / LIVE FIELD RADAR (ALWAYS ON DESKTOP LG, TOGGLEABLE ON MOBILE PORTRAIT) */}
      {!(role === 'bowling' && phaseUi === 'result' && showBowlTelemetry) && (
        <div
          className={`pointer-events-none ${
            showFieldRadar ? 'flex' : 'hidden lg:flex'
          } flex-col items-center absolute right-2 sm:right-4 top-16 sm:top-20 z-20 rounded-xl bg-[#090F1B]/90 border border-white/10 p-2 sm:p-2.5`}
        >
          <WagonWheel
            balls={activeRoleBalls}
            fieldPreset={fieldPreset}
            handedness={role === 'batting' ? settings.handedness : strikerUi.handedness}
            size={showFieldRadar ? 124 : 136}
            highlightLast={phaseUi === 'result'}
          />
          <div className="mt-1 text-[10px] font-mono-num text-slate-400">
            {lastOutcome && lastOutcome.distanceM > 0
              ? `${lastOutcome.distanceM}m · ${lastOutcome.exitSpeedKph} kph`
              : `${FIELD_PRESETS[fieldPreset].label} Field`}
          </div>
        </div>
      )}

      {/* DEVELOPER-ONLY FIELD & CAMERA DEBUG OVERLAY (DEFAULT OFF) */}
      {showDebugOverlay && !inningsBreak && (() => {
        const activeHand = role === 'batting' ? settings.handedness : strikerUi.handedness;
        const sharedField = buildSharedFieldState({
          fieldPreset,
          handedness: activeHand,
          role,
          phase: phaseUi,
        });
        const vpW = canvasRef.current?.clientWidth || window.innerWidth || 390;
        const vpH = canvasRef.current?.clientHeight || window.innerHeight || 844;
        const projected2D = projectAllFieldersForView(
          sharedField,
          getPitchGeom(vpW, vpH),
          projectPitch
        );
        const projMap = new Map(projected2D.map((p) => [p.id, p]));
        const snap = sceneDebugSnap;
        const fieldersList = snap?.fielders ?? sharedField.fielders.map((f) => ({
          id: f.id,
          name: f.name,
          side: f.side,
          worldX: f.worldX,
          worldZ: f.worldZ,
          visible: true,
          inFrustum: true,
          distFromCameraM: Math.round(Math.hypot(f.worldX, FIELD_DIMENSIONS.strikerCreaseZ - f.worldZ) * 10) / 10,
        }));

        return (
          <div
            data-testid="field-debug-overlay"
            className="pointer-events-none absolute left-2 sm:left-4 top-[calc(max(0.5rem,env(safe-area-inset-top,0px))+4.25rem)] z-30 w-[min(92vw,316px)] max-h-[46vh] overflow-y-auto rounded-xl bg-[#050A14]/94 border border-cyan-400/50 px-2.5 py-2 text-[10px] font-mono-num text-cyan-100 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-1 mb-1">
              <span className="font-bold text-cyan-300">DBG · {role.toUpperCase()}</span>
              <span>
                {fieldPreset} · {activeHand} · {snap?.phase ?? phaseUi}
              </span>
            </div>
            {/* Real-Runtime Camera & MediaPipe Tracking Diagnostics (14 live metrics) */}
            <div className="mb-1.5 rounded-lg bg-black/50 border border-white/10 p-1.5 text-[9px] leading-snug space-y-0.5">
              <div className="font-bold text-cyan-300 flex justify-between">
                <span>CAM TRACKING RUNTIME</span>
                <span>{diagSnapshot ? `SES#${diagSnapshot.sessionId}` : cameraActive ? 'INIT' : 'OFF'}</span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 text-slate-200">
                <span>perm: {diagSnapshot?.permissionStatus ?? cameraPermRef.current}</span>
                <span>stream: {diagSnapshot?.streamStatus ?? (camStreamRef.current ? 'live' : 'none')}</span>
                <span>ready: {diagSnapshot?.videoReadyState ?? (pipVideoRef.current?.readyState ?? 0)}</span>
                <span>
                  res: {diagSnapshot ? `${diagSnapshot.videoWidth}x${diagSnapshot.videoHeight}` : '0x0'}
                </span>
                <span>lm: {diagSnapshot?.landmarkerStatus ?? getPoseRuntimeStatus().initStatus}</span>
                <span>dev: {diagSnapshot?.delegate ?? getPoseRuntimeStatus().delegate}</span>
                <span className={diagSnapshot?.poseDetected ? 'text-[#78FF06]' : 'text-amber-300'}>
                  pose: {diagSnapshot?.poseDetected ? 'DETECTED' : 'NOT DETECTED'}
                </span>
                <span
                  className={
                    (diagSnapshot?.health ?? camHealth) === 'GOOD'
                      ? 'text-[#78FF06]'
                      : (diagSnapshot?.health ?? camHealth) === 'LOW'
                        ? 'text-amber-300'
                        : 'text-rose-400'
                  }
                >
                  status: {diagSnapshot?.health ?? camHealth}
                </span>
                <span>vis: {diagSnapshot?.internalScore ?? 0}%{diagSnapshot?.sideOnDetected ? ' (side)' : ''}</span>
                <span>inf: {diagSnapshot?.inferenceMs ?? 0}ms</span>
                <span>fps: {diagSnapshot?.fps ?? 0}</span>
                <span>ts: {diagSnapshot?.lastTimestampMs ?? 0}ms</span>
              </div>
              {(diagSnapshot?.lastError || cameraLastErrRef.current) && (
                <div className="text-rose-300 truncate">
                  err: {diagSnapshot?.lastError ?? cameraLastErrRef.current}
                </div>
              )}
            </div>
            {/* Temporary Shot Execution Pipeline Debug Telemetry */}
            <div
              data-testid="shot-pipeline-debug"
              className="mb-1.5 rounded-lg bg-black/55 border border-lime-400/35 p-1.5 text-[9px] leading-snug space-y-0.5"
            >
              <div className="font-bold text-[#78FF06] flex justify-between">
                <span>SHOT EXECUTION PIPELINE</span>
                <span>
                  #{shotDebugSnap.deliveryId}
                  {shotDebugSnap.source ? ` · ${shotDebugSnap.source.toUpperCase()}` : ''}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-y-0.5 text-slate-100">
                <div>
                  Swing detected:{' '}
                  <span
                    className={
                      shotDebugSnap.swingDetected ? 'font-bold text-[#78FF06]' : 'text-amber-300'
                    }
                  >
                    {shotDebugSnap.swingDetected ? 'YES' : 'NO'}
                  </span>
                </div>
                <div>
                  Swing timestamp:{' '}
                  <span>
                    {shotDebugSnap.swingTimestampMs !== null
                      ? `${shotDebugSnap.swingTimestampMs}ms`
                      : '—'}
                  </span>
                </div>
                <div>
                  Ball predicted contact:{' '}
                  <span>
                    {shotDebugSnap.predictedContactTimeMs !== null
                      ? `${shotDebugSnap.predictedContactTimeMs}ms`
                      : '—'}
                  </span>
                </div>
                <div>
                  Timing classification:{' '}
                  <span
                    className={
                      shotDebugSnap.timingClassification === 'PERFECT'
                        ? 'font-bold text-[#78FF06]'
                        : shotDebugSnap.timingClassification === 'EARLY'
                          ? 'font-bold text-cyan-300'
                          : shotDebugSnap.timingClassification === 'LATE'
                            ? 'font-bold text-amber-300'
                            : 'text-rose-300'
                    }
                  >
                    {shotDebugSnap.timingClassification ?? '—'}
                    {shotDebugSnap.timingOffsetMs !== null
                      ? ` (${shotDebugSnap.timingOffsetMs >= 0 ? '+' : ''}${shotDebugSnap.timingOffsetMs}ms)`
                      : ''}
                  </span>
                </div>
                <div>
                  Shot execution:{' '}
                  <span
                    className={
                      shotDebugSnap.shotExecuted ? 'font-bold text-[#78FF06]' : 'text-amber-300'
                    }
                  >
                    {shotDebugSnap.shotExecuted ? 'YES' : 'NO'}
                    {shotDebugSnap.shotLabel ? ` · ${shotDebugSnap.shotLabel}` : ''}
                  </span>
                </div>
                <div>
                  Contact result:{' '}
                  <span
                    className={
                      shotDebugSnap.contactResult === 'HIT'
                        ? 'font-bold text-[#78FF06]'
                        : shotDebugSnap.contactResult === 'EDGE'
                          ? 'font-bold text-amber-300'
                          : 'font-bold text-rose-300'
                    }
                  >
                    {shotDebugSnap.contactResult ?? '—'}
                  </span>
                </div>
                <div>
                  Dir:{' '}
                  <span>
                    dx={shotDebugSnap.swingDx !== null && shotDebugSnap.swingDx !== undefined ? shotDebugSnap.swingDx : '—'}
                    {' · '}ang={shotDebugSnap.shotAngleDeg !== null && shotDebugSnap.shotAngleDeg !== undefined ? `${shotDebugSnap.shotAngleDeg}°` : '—'}
                    {' · '}flip={settings.cameraInvertX ? 'ON' : 'OFF'}
                  </span>
                </div>
              </div>
            </div>
            {snap && (
              <div className="text-[9px] text-slate-300 space-y-0.5 mb-1.5">
                <div>
                  cam({snap.cameraPos.x},{snap.cameraPos.y},{snap.cameraPos.z}) → look({snap.lookTarget.x},{snap.lookTarget.y},{snap.lookTarget.z})
                </div>
                <div>
                  fov:{snap.fovDeg}° asp:{snap.aspect} stumpsZ:{snap.strikerStumpsZ}/{snap.bowlerStumpsZ} cr:{snap.strikerCreaseZ}
                </div>
                <div>
                  ball:{snap.ballPos ? `(${snap.ballPos.x},${snap.ballPos.y},${snap.ballPos.z})` : 'idle'}
                </div>
              </div>
            )}
            <div className="grid grid-cols-[24px_1fr_54px_46px_26px] gap-x-1 text-[9px] text-slate-400 border-b border-white/10 pb-0.5 mb-0.5">
              <span>ID</span>
              <span>Pos</span>
              <span>World</span>
              <span>2D</span>
              <span>Vis</span>
            </div>
            <div className="space-y-0.5 text-[9px]">
              {fieldersList.map((f) => {
                const p2 = projMap.get(f.id);
                return (
                  <div
                    key={f.id}
                    className={`grid grid-cols-[24px_1fr_54px_46px_26px] gap-x-1 items-center ${
                      !f.visible ? 'text-rose-400' : f.inFrustum ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    <span className="font-bold">{f.id}</span>
                    <span className="truncate">{f.name}</span>
                    <span>
                      {Math.round(f.worldX)},{Math.round(f.worldZ)}
                    </span>
                    <span>{p2 ? `${p2.px},${p2.py}` : '-'}</span>
                    <span>{f.visible ? (f.inFrustum ? 'IN' : 'OUT') : 'HID'}</span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* REF-1/REF-3 INSPIRED BOWLING OUTCOME PACE BAR + CIRCULAR RADAR CARD (MOBILE + DESKTOP) */}
      {role === 'bowling' &&
        phaseUi === 'result' &&
        lastOutcome &&
        currentDelivery &&
        showBowlTelemetry &&
        !inningsBreak && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[92px] sm:bottom-[104px] z-20 flex justify-center px-3">
            <div className="w-[min(92vw,306px)] rounded-2xl bg-[#090F1B]/92 border border-white/15 px-3 py-2 shadow-2xl flex flex-col items-center gap-1.5">
              {/* Segmented Pace Speed Bar + KPH */}
              <div className="w-full">
                <div className="flex items-center justify-between text-[11px] font-mono-num mb-1">
                  <span className="font-semibold text-slate-200 truncate">{currentDelivery.label}</span>
                  <span className="font-black text-[#38BDF8] text-xs">{currentDelivery.speedKph} KPH</span>
                </div>
                <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden p-[1px]">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] via-[#818CF8] to-[#EC4899] transition-all duration-300"
                    style={{
                      width: `${Math.round(
                        Math.max(22, Math.min(100, ((currentDelivery.speedKph - 65) / 92) * 100))
                      )}%`,
                    }}
                  />
                </div>
              </div>

              {/* Circular Field Radar + Shot Summary */}
              <div className="flex items-center justify-center gap-3 w-full">
                <WagonWheel
                  balls={activeRoleBalls}
                  fieldPreset={fieldPreset}
                  handedness={strikerUi.handedness}
                  size={96}
                  highlightLast
                />
                <div className="flex flex-col items-start min-w-0 text-left gap-1">
                  <span className="text-[10px] font-mono-num uppercase tracking-wider text-slate-400">
                    {lastOutcome.timing}
                  </span>
                  <span
                    className={`font-display text-2xl leading-none ${
                      lastOutcome.dismissal
                        ? 'text-red-400'
                        : lastOutcome.isSix
                          ? 'text-[#FFC20F]'
                          : lastOutcome.isFour
                            ? 'text-[#78FF06]'
                            : 'text-white'
                    }`}
                  >
                    {lastOutcome.dismissal
                      ? lastOutcome.dismissal
                      : lastOutcome.isWide
                        ? 'WIDE'
                        : lastOutcome.isNoBall
                          ? 'NO BALL'
                          : lastOutcome.isSix
                            ? '6!'
                            : lastOutcome.isFour
                              ? '4!'
                              : lastOutcome.runs === 0
                                ? 'DOT BALL'
                                : `${lastOutcome.runs} RUN${lastOutcome.runs > 1 ? 'S' : ''}`}
                  </span>
                  {lastOutcome.distanceM > 0 && (
                    <span className="text-[11px] font-mono-num text-slate-300">
                      {lastOutcome.distanceM}m · {lastOutcome.exitSpeedKph} kph
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

      {/* COMPACT LIVE WEBCAM PiP — video element stays mounted while hidden so pose tracking never stops */}
      {cameraActive && (
        <div
          className={`pointer-events-none absolute left-2.5 sm:left-4 ${pipBottomOffsetClass} z-20 flex flex-col gap-1 max-w-[min(46vw,210px)] sm:max-w-[230px]`}
        >
          <div
            className={
              showPip
                ? `relative w-28 sm:w-44 aspect-[4/3] rounded-xl overflow-hidden border bg-black shadow-md ${
                    camHealth === 'LOST'
                      ? 'border-rose-500/80'
                      : camHealth === 'LOW'
                        ? 'border-amber-400/80'
                        : role === 'bowling' && camHighPace
                          ? 'border-[#FFC20F]/75'
                          : 'border-[#78FF06]/60'
                  }`
                : 'absolute w-px h-px opacity-0 pointer-events-none overflow-hidden'
            }
            aria-hidden={!showPip}
          >
            <video
              ref={pipVideoRef}
              playsInline
              muted
              autoPlay
              className="w-full h-full object-cover opacity-100 will-change-transform [transform:scaleX(-1)_translateZ(0)]"
            />
            <canvas
              ref={pipCanvasRef}
              className="absolute inset-0 w-full h-full object-cover pointer-events-none will-change-transform [transform:translateZ(0)]"
            />
            {showPip && (
              <>
                <div className="absolute inset-x-0 top-0 px-1.5 py-1 bg-black/75 flex items-center justify-between gap-1 text-[8px] sm:text-[9px] font-mono-num leading-none">
                  <span className="text-slate-300 truncate">{camHint}</span>
                  <span
                    className={`px-1 py-0.5 rounded font-bold shrink-0 ${
                      camHealth === 'GOOD'
                        ? 'bg-[#78FF06]/20 text-[#78FF06]'
                        : camHealth === 'LOW'
                          ? 'bg-amber-400/20 text-amber-300'
                          : 'bg-rose-500/25 text-rose-300'
                    }`}
                  >
                    {camHealth}
                  </span>
                </div>
                {role === 'bowling' && (
                  <div className="absolute inset-x-0 top-5 p-1 bg-gradient-to-b from-black/80 to-transparent">
                    <div className="flex items-center justify-between text-[8px] sm:text-[9px] font-mono-num text-slate-200 mb-0.5">
                      <span>PACE</span>
                      <span ref={bowlKphTextRef} className="text-[#FFC20F] font-bold">
                        {lastKphRef.current} KPH
                      </span>
                    </div>
                    <div className="h-1 rounded-full bg-white/15 overflow-hidden">
                      <div
                        ref={bowlPaceBarRef}
                        className="h-full rounded-full bg-gradient-to-r from-[#78FF06] to-[#FFC20F] transition-[width] duration-75"
                        style={{ width: '0%' }}
                      />
                    </div>
                  </div>
                )}
                {showDebugOverlay && diagSnapshot && (
                  <div className="absolute inset-x-0 bottom-4 px-1.5 py-0.5 bg-black/82 text-[8px] font-mono-num text-cyan-200 leading-tight">
                    <div>
                      {diagSnapshot.fps}fps · {diagSnapshot.inferenceMs}ms · {diagSnapshot.swingPhase}
                    </div>
                    <div className="truncate text-slate-300">
                      q:{diagSnapshot.internalScore} {diagSnapshot.delegate} {diagSnapshot.lastShotClass ?? ''}
                    </div>
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 px-1.5 pb-1 pt-1.5 bg-gradient-to-t from-black/92 via-black/70 to-transparent flex flex-col gap-0.5 text-[8px] sm:text-[9px] font-mono-num text-slate-200">
                  {role === 'batting' && (
                    <div className="flex items-center gap-1">
                      <span ref={swingPhaseTextRef} className="font-bold shrink-0 text-[#78FF06]">
                        TRACKING
                      </span>
                      <div className="relative flex-1 h-1.5 rounded-full bg-white/20 overflow-hidden">
                        <div className="absolute inset-y-0 left-[55%] w-0.5 bg-white/75 z-10" />
                        <div
                          ref={swingPowerBarRef}
                          className="h-full rounded-full bg-[#38BDF8] transition-[width] duration-75"
                          style={{ width: '0%' }}
                        />
                      </div>
                    </div>
                  )}
                  <span className="truncate text-[9px] sm:text-[10px]">
                    {role === 'batting'
                      ? lastCamSwing ?? 'Swing to hit'
                      : lastCamBowl ?? 'Jog: pace · Whip: bowl'}
                  </span>
                </div>
              </>
            )}
          </div>
          {recalSuggestedMsg && (
            <button
              type="button"
              onClick={handleRecalibrate}
              className="pointer-events-auto px-2 py-1.5 rounded bg-amber-500/20 border border-amber-400/60 text-[10px] font-medium text-amber-200 text-left cursor-pointer"
            >
              {recalSuggestedMsg}
            </button>
          )}
          <div className="pointer-events-auto flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={() => setShowPip((v) => !v)}
              className="min-h-[32px] px-2 py-1 rounded bg-[#090F1B]/92 border border-white/15 text-[10px] font-medium text-slate-200 hover:text-white cursor-pointer"
            >
              {showPip ? 'Hide' : 'Cam'}
            </button>
            <button
              type="button"
              onClick={handleRecalibrate}
              aria-label="Recalibrate"
              className="min-h-[32px] inline-flex items-center gap-1 px-2 py-1 rounded bg-[#090F1B]/92 border border-white/15 text-[10px] font-medium text-slate-200 hover:text-white cursor-pointer"
            >
              <RefreshCw className="w-2.5 h-2.5" />
              <span className="hidden sm:inline">Recalibrate</span>
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ cameraInvertX: !settings.cameraInvertX })}
              title="Flip camera shot direction left/right"
              className={`min-h-[32px] px-2 py-1 rounded border text-[10px] font-mono-num cursor-pointer ${
                settings.cameraInvertX
                  ? 'bg-amber-500/25 border-amber-400/60 text-amber-200'
                  : 'bg-[#090F1B]/92 border-white/15 text-slate-300 hover:text-white'
              }`}
            >
              L↔R
            </button>
            <button
              type="button"
              onClick={() => setShowDebugOverlay((v) => !v)}
              className={`min-h-[32px] px-2 py-1 rounded border text-[10px] font-mono-num cursor-pointer ${
                showDebugOverlay
                  ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-200'
                  : 'bg-[#090F1B]/92 border-white/15 text-slate-300 hover:text-white'
              }`}
            >
              DBG
            </button>
            <button
              type="button"
              onClick={() => switchControlMode('swipe')}
              className="min-h-[32px] px-2 py-1 rounded bg-amber-500/20 border border-amber-400/50 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/30 cursor-pointer"
            >
              Touch
            </button>
          </div>
        </div>
      )}

      {/* LIVE BATTING CUE (mirrors bowling RELEASE NOW cue so player feels exact swing timing) */}
      {role === 'batting' &&
        controlMode === 'camera' &&
        phaseUi === 'flight' &&
        !simRef.current.shotTriggered &&
        !paused &&
        !showCalibration &&
        !outOfPositionBanner.active && (
          <div className="pointer-events-none absolute inset-x-0 top-[20%] z-20 flex justify-center">
            <div className="px-3.5 py-1 rounded-lg bg-[#78FF06]/90 text-[#090F1B] font-display text-xl sm:text-2xl tracking-wider shadow-[0_0_20px_rgba(120,255,6,0.55)]">
              SWING NOW!
            </div>
          </div>
        )}

      {/* EVENT-DRIVEN RESULT, MILESTONE CELEBRATION & UMPIRE PRESENTATION BANNER */}
      {milestoneBanner && phaseUi === 'result' && (
        <div className="pointer-events-none absolute inset-x-0 top-[9%] sm:top-[11%] z-30 flex flex-col items-center px-3 text-center">
          <div
            className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-xl border shadow-2xl ${
              milestoneBanner.kind === 'hundred'
                ? 'bg-gradient-to-r from-[#FFC20F] via-amber-300 to-[#FFC20F] border-white text-[#090F1B]'
                : milestoneBanner.kind === 'fifty'
                  ? 'bg-[#090F1B]/95 border-[#FFC20F] text-[#FFC20F]'
                  : 'bg-[#090F1B]/94 border-[#78FF06] text-[#78FF06]'
            }`}
          >
            <Trophy className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
            <div className="leading-tight">
              <div className="font-display text-lg sm:text-2xl tracking-wider">
                {milestoneBanner.title}
              </div>
              <div
                className={`text-[10px] sm:text-xs font-mono-num ${
                  milestoneBanner.kind === 'hundred' ? 'text-[#090F1B]/85 font-semibold' : 'text-slate-200'
                }`}
              >
                {milestoneBanner.subtitle}
              </div>
            </div>
          </div>
        </div>
      )}

      {phaseUi === 'result' && lastOutcome && (() => {
        const sig = resolveUmpireSignal(lastOutcome);
        const isDot = sig === 'idle' && lastOutcome.runs === 0;
        const batterSwung = lastOutcome.shotZone !== null;
        const umpireCallText =
          sig === 'six'
            ? 'Umpire: Both Arms Up · SIX'
            : sig === 'four'
              ? 'Umpire: Arm Wave · FOUR'
              : sig === 'out'
                ? `Umpire: Finger Raised · OUT (${lastOutcome.dismissal})`
                : sig === 'noball'
                  ? 'Umpire: One Arm Out · NO BALL'
                  : sig === 'wide'
                    ? 'Umpire: Both Arms Out · WIDE'
                    : null;

        if (isDot && !batterSwung && inningsEndReason !== 'target_chased') {
          return null;
        }

        const isSwingMiss = isDot && lastOutcome.contactResult === 'MISS';
        const isDefDot = isDot && lastOutcome.intentClass === 'defensive';
        const isEdgeDot = isDot && lastOutcome.contactResult === 'EDGE';

        const headline =
          sig === 'out'
            ? inningsEndReason === 'all_out'
              ? 'ALL OUT!'
              : 'OUT!'
            : sig === 'noball'
              ? `NO BALL${lastOutcome.runs > 1 ? ` +${lastOutcome.runs - 1}` : ''}`
              : sig === 'wide'
                ? 'WIDE'
                : sig === 'six'
                  ? 'SIX!'
                  : sig === 'four'
                    ? 'FOUR!'
                    : inningsEndReason === 'target_chased'
                      ? 'WON!'
                      : isSwingMiss
                        ? 'SWING & MISS'
                        : isDefDot
                          ? 'DEFENDED'
                          : isEdgeDot
                            ? 'EDGE · DOT'
                            : isDot
                              ? 'DOT BALL'
                              : `${lastOutcome.runs} RUN${lastOutcome.runs > 1 ? 'S' : ''}`;

        const contactTag =
          lastOutcome.contactResult === 'HIT'
            ? 'CLEAN HIT'
            : lastOutcome.contactResult === 'EDGE'
              ? 'EDGE'
              : lastOutcome.contactResult === 'MISS'
                ? 'MISS'
                : null;

        return (
          <div className="pointer-events-none absolute inset-x-0 top-[16%] sm:top-[18%] z-20 flex flex-col items-center text-center px-3">
            {inningsEndReason === 'target_chased' && sig !== 'idle' && (
              <div className="mb-1 px-3 py-0.5 rounded-full bg-[#78FF06] text-[#090F1B] text-xs font-black tracking-wider">
                MATCH WON!
              </div>
            )}
            <div
              className={`font-display leading-none drop-shadow-[0_6px_24px_rgba(0,0,0,0.88)] ${
                sig === 'six' || sig === 'four' || sig === 'out'
                  ? 'text-6xl sm:text-8xl'
                  : isDot
                    ? 'text-4xl sm:text-5xl'
                    : 'text-5xl sm:text-7xl'
              } ${
                sig === 'out'
                  ? 'text-red-500'
                  : sig === 'six'
                    ? 'text-[#FFC20F]'
                    : sig === 'four'
                      ? 'text-[#78FF06]'
                      : sig === 'noball'
                        ? 'text-amber-300'
                        : sig === 'wide'
                          ? 'text-sky-300'
                          : isSwingMiss
                            ? 'text-amber-300'
                            : isDot
                              ? 'text-slate-200'
                              : 'text-white'
              }`}
            >
              {headline}
            </div>
            {umpireCallText && (
              <div className="mt-1.5 px-3 py-1 rounded-md bg-[#090F1B]/92 border border-white/15 text-[11px] sm:text-xs font-semibold text-white">
                {umpireCallText}
              </div>
            )}
            <div className="mt-1 px-3 py-0.5 rounded bg-[#090F1B]/85 border border-white/10 text-[11px] sm:text-xs font-mono-num text-slate-200 max-w-full truncate">
              {camSwingFlash ? `${camSwingFlash} · ` : ''}
              {lastOutcome.shotLabel ? `${lastOutcome.shotLabel} · ` : ''}
              {lastOutcome.timing}
              {contactTag ? ` · ${contactTag}` : ''}
              {lastOutcome.exitSpeedKph > 0 ? ` · ${lastOutcome.exitSpeedKph} km/h` : ''}
              {lastOutcome.distanceM > 4
                ? ` · ${getShotDirectionLabel(lastOutcome.radarAngle, settings.handedness)}`
                : ''}
              {lastOutcome.distanceM > 0 ? ` · ${lastOutcome.distanceM}m` : ''}
            </div>
          </div>
        );
      })()}

      {/* BOTTOM CONTROLS AREA */}
      <div className="absolute inset-x-0 bottom-0 z-10 pt-1.5 pl-safe pr-safe pb-safe sm:p-4 flex flex-col items-center gap-1.5 sm:gap-2 pointer-events-none">
        {/* Live Commentary Line */}
        <div className="max-w-xl text-center px-3 py-1 rounded bg-[#090F1B]/88 text-[11px] sm:text-xs text-slate-200 truncate">
          {commentary}
        </div>

        {/* BATTING HUD: Timing Bar + Swipe Strip OR 6-Zone Shot Pad */}
        {role === 'batting' && (
          <div className="pointer-events-auto w-full max-w-2xl flex flex-col gap-2">
            {/* Sweet-Spot Timing Meter */}
            <div className="relative h-3 rounded-full bg-[#090F1B]/85 border border-white/15 overflow-hidden">
              <div
                className="absolute inset-y-0 bg-[#78FF06]/28 border-x border-[#78FF06]/70"
                style={{ left: '72%', width: '24%' }}
              />
              <div className="absolute inset-y-0 w-0.5 bg-[#78FF06]" style={{ left: '84%' }} />
              {phaseUi === 'flight' && (
                <div
                  ref={timingMarkerRef}
                  className="absolute top-0 bottom-0 w-3 -ml-1.5 rounded-full bg-white shadow-[0_0_12px_#78FF06] will-change-[left]"
                  style={{ left: '0%' }}
                />
              )}
            </div>

            {controlMode === 'swipe' && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#090F1B]/86 border border-white/12">
                <div className="text-xs text-slate-300 leading-tight">
                  <span className="font-semibold text-[#78FF06]">Swipe on screen</span> to play shot
                  <span className="hidden sm:inline text-slate-400"> · Short flick: ground · Long up swipe: loft</span>
                </div>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    setLofted((v) => !v);
                    soundEngine.playClick();
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[42px] rounded-lg border text-xs font-bold shrink-0 cursor-pointer touch-manipulation ${
                    lofted
                      ? 'bg-[#FFC20F] border-[#FFC20F] text-[#090F1B]'
                      : 'bg-white/5 border-white/15 text-slate-200 hover:bg-white/10'
                  }`}
                >
                  <Flame className="w-4 h-4" />
                  <span>{lofted ? 'LOFT ON' : 'LOFT'}</span>
                </button>
              </div>
            )}

            {showShotButtons && (
              <div className="flex items-stretch gap-2">
                <div className="grid grid-cols-3 gap-1.5 flex-1">
                  {[...topRowShots, ...botRowShots].map((shot) => {
                    const isIdeal =
                      settings.difficulty === 'club' &&
                      currentDelivery &&
                      (phaseUi === 'flight' || phaseUi === 'runup') &&
                      shot.idealLengths.includes(currentDelivery.lengthBand);
                    const active = simRef.current.activeShotZone === shot.id && phaseUi === 'result';
                    const ballLive = phaseUi === 'flight' && !simRef.current.inningsLocked;

                    return (
                      <button
                        key={shot.id}
                        type="button"
                        onPointerDown={(e) => {
                          e.preventDefault();
                          executeBattingCommand({ zone: shot.id, source: 'button' });
                        }}
                        className={`min-h-[48px] sm:min-h-[52px] px-2 sm:px-3 py-1.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col justify-center touch-manipulation ${
                          active
                            ? 'bg-[#78FF06] border-[#78FF06] text-[#090F1B]'
                            : ballLive && isIdeal
                              ? 'bg-[#10221A]/94 border-[#78FF06]/80 text-white hover:bg-[#163125]'
                              : ballLive
                                ? 'bg-[#0D1A30]/92 border-white/25 text-white hover:bg-[#152238]'
                                : 'bg-[#090F1B]/82 border-white/12 text-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs sm:text-sm font-semibold leading-tight truncate">
                            {shot.label}
                          </span>
                          <span
                            className={`hidden sm:inline font-mono-num text-[10px] px-1 rounded ${
                              active ? 'bg-[#090F1B]/20 text-[#090F1B]' : 'bg-white/10 text-slate-300'
                            }`}
                          >
                            {shot.keyHint}
                          </span>
                        </div>
                        <span
                          className={`text-[10px] font-mono-num ${
                            active ? 'text-[#090F1B]/75' : 'text-slate-400'
                          }`}
                        >
                          {shot.foot} · {shot.side}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    setLofted((v) => !v);
                    soundEngine.playClick();
                  }}
                  className={`w-20 sm:w-24 rounded-lg border flex flex-col items-center justify-center gap-1 transition-all cursor-pointer touch-manipulation ${
                    lofted
                      ? 'bg-[#FFC20F] border-[#FFC20F] text-[#090F1B]'
                      : 'bg-[#090F1B]/86 border-white/15 text-slate-200 hover:bg-[#152238]'
                  }`}
                >
                  <Flame className="w-5 h-5" />
                  <span className="text-xs font-bold leading-none">LOFT</span>
                  <span
                    className={`text-[10px] font-mono-num ${
                      lofted ? 'text-[#090F1B]/75' : 'text-slate-400'
                    }`}
                  >
                    {lofted ? 'ON' : 'SPACE'}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* BOWLING HUD */}
        {role === 'bowling' && (
          <div
            className={`pointer-events-auto w-full max-w-3xl rounded-xl bg-[#090F1B]/92 border border-white/14 flex flex-col ${
              phaseUi === 'flight' || phaseUi === 'result' ? 'px-3 py-2' : 'p-2.5 gap-2'
            }`}
          >
            {phaseUi === 'bowling_release' ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#78FF06] font-semibold">Release Point Meter</span>
                  <span className="font-mono-num text-slate-400">Tap Release or Space at center</span>
                </div>
                <div className="relative h-4.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="absolute inset-y-0 bg-[#78FF06]/35 border-x border-[#78FF06]"
                    style={{ left: '40%', width: '20%' }}
                  />
                  <div className="absolute inset-y-0 w-1 bg-[#78FF06]" style={{ left: '49.5%' }} />
                  <div
                    ref={releaseNeedleRef}
                    className="absolute top-0 bottom-0 w-3 -ml-1.5 rounded bg-white shadow-[0_0_12px_#78FF06] will-change-[left]"
                    style={{ left: '15%' }}
                  />
                </div>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    releaseBowl();
                  }}
                  className="w-full py-2 min-h-[42px] rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-sm hover:brightness-105 transition-all cursor-pointer touch-manipulation"
                >
                  Release Ball
                </button>
              </div>
            ) : phaseUi === 'flight' || phaseUi === 'result' ? (
              <div className="flex items-center justify-between gap-2 text-xs font-mono-num">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{
                      backgroundColor:
                        currentDelivery?.color ??
                        (BOWL_DELIVERIES.find((d) => d.kind === selectedBowlKind)?.style === 'spin'
                          ? '#38BDF8'
                          : '#78FF06'),
                    }}
                  />
                  <span className="font-semibold text-white truncate">
                    {currentDelivery?.label ??
                      BOWL_DELIVERIES.find((d) => d.kind === selectedBowlKind)?.label}
                  </span>
                  {currentDelivery && (
                    <span className="font-bold text-[#38BDF8] shrink-0">{currentDelivery.speedKph} KPH</span>
                  )}
                </div>
                <span className="text-slate-400 capitalize shrink-0">{bowlingSide} wicket</span>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 shrink-0">
                    {(['over', 'around'] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setBowlingSide(s)}
                        className={`px-2 py-1.5 rounded text-[11px] sm:text-xs font-medium capitalize cursor-pointer ${
                          bowlingSide === s
                            ? 'bg-white text-[#090F1B]'
                            : 'bg-white/10 text-slate-300 hover:text-white'
                        }`}
                      >
                        {s}
                        <span className="hidden sm:inline"> wicket</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1 text-[11px] sm:text-xs text-slate-300 min-w-0">
                    <Crosshair className="w-3.5 h-3.5 text-[#78FF06] shrink-0" />
                    <span ref={bowlPromptKphRef} className="truncate">
                      {cameraActive ? `Whip: bowl (${lastKphRef.current} kph)` : bowlAimTag}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={startReleaseMeter}
                    disabled={phaseUi !== 'bowling_target'}
                    className="px-3.5 py-1.5 min-h-[38px] rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-xs disabled:opacity-40 cursor-pointer shrink-0"
                  >
                    Start Run-Up
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1 sm:flex sm:flex-wrap sm:gap-1.5">
                  {BOWL_DELIVERIES.map((d) => (
                    <button
                      key={d.kind}
                      type="button"
                      onClick={() => selectBowlDelivery(d.kind)}
                      className={`px-1.5 sm:px-2.5 py-1.5 rounded-md text-[11px] sm:text-xs font-medium border transition-colors cursor-pointer truncate text-center ${
                        selectedBowlKind === d.kind
                          ? d.style === 'spin'
                            ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                            : 'bg-[#78FF06]/15 border-[#78FF06] text-[#78FF06]'
                          : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* STANCE CALIBRATION OVERLAY */}
      {showCalibration && (
        <CalibrationOverlay
          handedness={settings.handedness}
          onCalibrated={startLivePoseLoop}
          onFallback={handleCameraFallback}
        />
      )}

      {/* INNINGS BREAK OVERLAY */}
      {inningsBreak && (
        <div className="absolute inset-0 z-40 bg-[#090F1B]/92 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0F192E] p-6 text-center">
            <Flag className="w-9 h-9 text-[#FFC20F] mx-auto mb-2" />
            <h2 className="font-display text-4xl text-white">{inningsBreak.title}</h2>
            <p className="text-sm text-slate-300 mt-1">
              {inningsBreak.firstScore} · {inningsBreak.endLabel}
            </p>
            <div className="my-5 py-4 rounded-xl bg-white/5 border border-white/10">
              <div className="text-xs text-slate-400">2nd Innings Target</div>
              <div className="font-display text-5xl text-[#78FF06] tabular-nums">
                {inningsBreak.target}
              </div>
              <div className="text-xs text-slate-300 mt-1">
                {inningsBreak.nextRole === 'batting'
                  ? `You bat now — chase ${inningsBreak.target} in ${config.overs} overs`
                  : `You bowl now — defend ${inningsBreak.target - 1} in ${config.overs} overs`}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const s = simRef.current;
                ballSeqRef.current += 1;
                flightStartMsRef.current = 0;
                predictedContactTimeMsRef.current = 0;
                flightTrackingLostRef.current = false;
                shotDebugRef.current = createEmptyShotDebugInfo(ballSeqRef.current);
                if (showDebugOverlayRef.current) {
                  setShotDebugSnap(shotDebugRef.current);
                }
                s.inningsLocked = false;
                s.inningsTransitioned = false;
                s.ballResolved = false;
                s.shotTriggered = false;
                s.pendingResolution = null;
                s.activeShotZone = null;
                s.activeLofted = false;
                s.swingAnim = 0;
                s.outcome = null;
                s.bouncePlayed = false;
                s.footstepIdx = 0;
                s.stumpsBroken = false;
                s.stumpDebris = [];
                s.umpireSignal = 'idle';
                s.umpireAnim = 0;
                s.opponentHandedness = inningsStateRef.current.striker.handedness;
                swipeRef.current = null;
                celebratedMilestonesRef.current.clear();
                boundaryStreakRef.current = { boundaries: 0, sixes: 0, wickets: 0 };
                setMilestoneBanner(null);
                setCamSwingFlash(null);

                setInningsBreak(null);
                setLastOutcome(null);
                setInningsEndReason(null);

                if (inningsBreak.nextRole === 'batting') {
                  const first = generateDelivery(config.stadiumId, settings.difficulty, 'mixed', true);
                  s.delivery = first;
                  s.phase = 'ready';
                  s.phaseTimer = 0;
                  s.phaseDuration = 0.85;
                  setCurrentDelivery(first);
                  setPhaseUi('ready');
                  setCommentary(`2nd Innings underway — Need ${inningsBreak.target} to win!`);
                } else {
                  bowlDetectorRef.current.reset();
                  cameraReleaseQualityRef.current = null;
                  bowlingRunupRef.current = 0;
                  aimDragPointerRef.current = null;
                  s.delivery = null;
                  s.phase = 'bowling_target';
                  setCurrentDelivery(null);
                  setBowlCueText(null);
                  setBowlReleaseSweetSpot(false);
                  setShowBowlTelemetry(false);
                  setPhaseUi('bowling_target');
                  setCommentary(`Defend ${inningsBreak.target - 1} runs! Aim on the pitch grid.`);
                }

                // Preserve existing successful calibration; only prompt if Camera mode selected without active stream
                if (controlMode === 'camera' && !cameraActive) {
                  setShowCalibration(true);
                  s.calibrating = true;
                }
              }}
              className="w-full py-3 min-h-[48px] rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-sm hover:brightness-105 transition-all cursor-pointer"
            >
              Start 2nd Innings
            </button>
          </div>
        </div>
      )}

      {/* PAUSE MODAL */}
      {paused && (
        <div className="absolute inset-0 z-40 bg-[#090F1B]/92 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#0F192E] p-6">
            <h2 className="font-display text-3xl text-white mb-4">Match Paused</h2>

            <div className="space-y-4 mb-6">
              <div>
                <div className="text-xs text-slate-400 mb-2">Control Mode</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    { id: 'camera' as ControlMode, label: 'Camera' },
                    { id: 'swipe' as ControlMode, label: 'Swipe' },
                    { id: 'buttons' as ControlMode, label: 'Buttons' },
                  ]).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => switchControlMode(m.id)}
                      className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        controlMode === m.id
                          ? 'bg-[#78FF06]/15 border-[#78FF06] text-[#78FF06]'
                          : 'bg-white/5 border-white/10 text-slate-300'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-400 mb-2">Field Preset</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(Object.keys(FIELD_PRESETS) as FieldPresetId[]).map((fp) => (
                    <button
                      key={fp}
                      type="button"
                      onClick={() => {
                        simRef.current.fieldPreset = fp;
                        setFieldPreset(fp);
                      }}
                      className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        fieldPreset === fp
                          ? 'bg-[#78FF06]/15 border-[#78FF06] text-[#78FF06]'
                          : 'bg-white/5 border-white/10 text-slate-300'
                      }`}
                    >
                      {FIELD_PRESETS[fp].label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-300">Pitch Bounce Ring</span>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ showBounceRing: !settings.showBounceRing })}
                  className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                    settings.showBounceRing ? 'bg-[#78FF06] text-[#090F1B]' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {settings.showBounceRing ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-300">Flip Camera Direction (L↔R)</span>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ cameraInvertX: !settings.cameraInvertX })}
                  className={`px-3 py-1 rounded text-xs font-mono-num font-semibold cursor-pointer ${
                    settings.cameraInvertX ? 'bg-amber-400 text-[#090F1B]' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {settings.cameraInvertX ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">Developer Overlay (DBG)</span>
                <button
                  type="button"
                  onClick={() => setShowDebugOverlay((v) => !v)}
                  className={`px-3 py-1 rounded text-xs font-mono-num font-semibold cursor-pointer ${
                    showDebugOverlay ? 'bg-cyan-400 text-[#090F1B]' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {showDebugOverlay ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setPaused(false)}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 min-h-[46px] rounded-lg bg-[#78FF06] text-[#090F1B] font-semibold text-sm cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current" />
                Resume Match
              </button>
              <button
                type="button"
                onClick={onRestart}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 min-h-[46px] rounded-lg bg-white/10 text-white font-medium text-sm hover:bg-white/15 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                Restart
              </button>
              <button
                type="button"
                onClick={() => {
                  if (config.mode === 'nets') {
                    finishMatch(
                      simRef.current.playerRuns,
                      simRef.current.playerWickets,
                      simRef.current.playerBalls,
                      0,
                      0,
                      0,
                      simRef.current.ballLog
                    );
                  } else {
                    onExit();
                  }
                }}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 min-h-[46px] rounded-lg border border-white/12 text-slate-300 hover:text-white font-medium text-sm cursor-pointer"
              >
                <Home className="w-4 h-4" />
                {config.mode === 'nets' ? 'Finish Nets & View Radar' : 'Exit to Menu'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
