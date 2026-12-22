import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { BowlingSide, Handedness } from './types';
import {
  CalibrationSession,
  evaluateFraming,
  shouldTriggerRecalibration,
} from './tracking/calibration';
import {
  CALIBRATION_THRESHOLDS,
  DebouncedQualityMonitor,
  LIVE_THRESHOLDS,
  TRACKING_USER_HINTS,
  evaluateLivePresence,
  inspectLiveLandmarks,
  toDisplayX,
} from './tracking/landmarkQuality';
import {
  MotionFeatureExtractor,
  OneEuroFilter,
  Point2DFilter,
} from './tracking/motionFeatures';
import {
  getActivePoseRuntimeLabel,
  getPoseRuntimeStatus,
  initPoseLandmarker,
  nextMonotonicPoseTimestamp,
  reinitPoseLandmarkerCpu,
  startPoseVideoLoop,
  type PoseLoopHandle,
  type VideoPoseLoopStats,
} from './tracking/poseRuntime';
import { classifyCricketShot } from './tracking/shotClassifier';
import { SwingStateMachine } from './tracking/swingStateMachine';
import { TrackingDiagnosticsTracker } from './tracking/trackingDiagnostics';
import {
  LM,
  type BattingCommand,
  type CalibrationBaseline,
  type CalibrationStepId,
  type DeliveryContext,
  type DetectedBowlRelease,
  type DetectedSwing,
  type FramingCheck,
  type LandmarkQualitySnapshot,
  type LivePresenceStatus,
  type ShotClass,
  type SwingPhase,
  type TrackingDiagnosticsSnapshot,
  type TrackingHealthState,
  type WristSample,
} from './tracking/types';

export {
  CALIBRATION_THRESHOLDS,
  CalibrationSession,
  DebouncedQualityMonitor,
  LIVE_THRESHOLDS,
  LM,
  MotionFeatureExtractor,
  OneEuroFilter,
  Point2DFilter,
  SwingStateMachine,
  TRACKING_USER_HINTS,
  TrackingDiagnosticsTracker,
  classifyCricketShot,
  evaluateFraming,
  evaluateLivePresence,
  getActivePoseRuntimeLabel,
  getPoseRuntimeStatus,
  initPoseLandmarker,
  inspectLiveLandmarks,
  nextMonotonicPoseTimestamp,
  reinitPoseLandmarkerCpu,
  shouldTriggerRecalibration,
  startPoseVideoLoop,
  toDisplayX,
};

export type {
  BattingCommand,
  CalibrationBaseline,
  CalibrationStepId,
  DeliveryContext,
  DetectedBowlRelease,
  DetectedSwing,
  FramingCheck,
  LandmarkQualitySnapshot,
  LivePresenceStatus,
  PoseLoopHandle,
  ShotClass,
  SwingPhase,
  TrackingDiagnosticsSnapshot,
  TrackingHealthState,
  VideoPoseLoopStats,
  WristSample,
};

const SKELETON_EDGES: [number, number][] = [
  [LM.L_SHOULDER, LM.R_SHOULDER],
  [LM.L_SHOULDER, LM.L_ELBOW],
  [LM.L_ELBOW, LM.L_WRIST],
  [LM.R_SHOULDER, LM.R_ELBOW],
  [LM.R_ELBOW, LM.R_WRIST],
  [LM.L_SHOULDER, LM.L_HIP],
  [LM.R_SHOULDER, LM.R_HIP],
  [LM.L_HIP, LM.R_HIP],
  [LM.L_HIP, LM.L_KNEE],
  [LM.R_HIP, LM.R_KNEE],
];

/**
 * Unified cricket batting swing detector backed by MotionFeatureExtractor,
 * DebouncedQualityMonitor, SwingStateMachine, and context-aware ShotClassifier.
 */
export class SwingMotionDetector {
  private extractor = new MotionFeatureExtractor();
  private stateMachine = new SwingStateMachine();
  private fallbackQuality = new DebouncedQualityMonitor();
  private fallbackDeliverySeq = 1;
  private lastSpeed = 0;

  public reset() {
    this.extractor.reset();
    this.stateMachine.reset();
    this.fallbackQuality.reset();
    this.fallbackDeliverySeq = 1;
    this.lastSpeed = 0;
  }

  /** Clears buffered wrist trajectory at delivery release so pre-flight stance fidgets cannot fire a phantom swing. */
  public clearSamples(deliveryId?: number) {
    this.extractor.clearTrajectory();
    if (typeof deliveryId === 'number') {
      this.fallbackDeliverySeq = deliveryId;
    } else {
      this.fallbackDeliverySeq += 1;
    }
    this.stateMachine.clearForDelivery(this.fallbackDeliverySeq);
    this.lastSpeed = 0;
  }

  public onTrackingLoss() {
    this.extractor.clearTrajectory();
    this.stateMachine.onTrackingLoss();
    this.lastSpeed = 0;
  }

  public getPhase(): SwingPhase {
    return this.stateMachine.getPhase();
  }

  public getLastSpeed(): number {
    return this.lastSpeed;
  }

  public getTrail(): WristSample[] {
    return this.extractor.getTrail();
  }

  public update(
    landmarks: NormalizedLandmark[] | null,
    baseline: CalibrationBaseline | null,
    handedness: Handedness,
    nowMs: number,
    armed: boolean,
    deliveryCtx?: DeliveryContext | null,
    qualityOverride?: LandmarkQualitySnapshot | null,
    invertX = false
  ): DetectedSwing | null {
    const quality = qualityOverride ?? this.fallbackQuality.update(landmarks, nowMs, 0, true);
    const activeId = deliveryCtx?.deliveryId ?? this.fallbackDeliverySeq;
    if (quality.health === 'LOST' || quality.stale || !landmarks || landmarks.length < 25) {
      this.lastSpeed = 0;
      this.stateMachine.update(null, quality, baseline, nowMs, activeId, armed);
      return null;
    }

    const motion = this.extractor.extract(landmarks, baseline, nowMs, true);
    this.lastSpeed = motion ? motion.wristSpeed : 0;
    const candidate = this.stateMachine.update(motion, quality, baseline, nowMs, activeId, armed);
    if (!candidate) return null;

    return classifyCricketShot(candidate, baseline, handedness, deliveryCtx, invertX);
  }
}

/**
 * Shadow Cricket-style camera bowling detector with One Euro smoothing:
 * - Raise left/right hand briefly to toggle Over vs Around the wicket
 * - Jog / pump arms on the spot to build bowling pace (kph)
 * - Whip bowling arm overhead and down to release:
 *     arm tilt  -> line (off-stump / middle / leg-stump)
 *     wrist ht  -> length (yorker / full / good / short)
 */
export class BowlingMotionDetector {
  private wristFilter = new Point2DFilter(2.0, 3.0);
  private shoulderYFilter = new OneEuroFilter(1.4, 0.5);
  private wristHistory: WristSample[] = [];
  private prevShoulderY: number | null = null;
  private energy = 0; // 0..1 run-up energy
  private lastReleaseAt = 0;
  private activeArm: 'left' | 'right' = 'right';
  private sideHoldSide: BowlingSide | null = null;
  private sideHoldMs = 0;
  private lastTs = 0;

  public reset() {
    this.wristFilter.reset();
    this.shoulderYFilter.reset();
    this.wristHistory = [];
    this.prevShoulderY = null;
    this.energy = 0;
    this.lastReleaseAt = 0;
    this.activeArm = 'right';
    this.sideHoldSide = null;
    this.sideHoldMs = 0;
    this.lastTs = 0;
  }

  public getTrail(): WristSample[] {
    return this.wristHistory;
  }

  public getEnergy(): number {
    return this.energy;
  }

  public update(
    landmarks: NormalizedLandmark[] | null,
    baseline: CalibrationBaseline | null,
    currentSide: BowlingSide,
    nowMs: number,
    armed: boolean
  ): {
    paceEnergy: number;
    projectedKph: number;
    suggestedSide: BowlingSide | null;
    release: DetectedBowlRelease | null;
  } {
    if (!this.lastTs) this.lastTs = nowMs;
    const dtMs = Math.min(80, Math.max(10, nowMs - this.lastTs));
    this.lastTs = nowMs;

    if (!landmarks || landmarks.length < 25) {
      this.energy = Math.max(0, this.energy - dtMs * 0.0005);
      return {
        paceEnergy: this.energy,
        projectedKph: Math.round(118 + this.energy * 36),
        suggestedSide: null,
        release: null,
      };
    }

    const ls = landmarks[LM.L_SHOULDER];
    const rs = landmarks[LM.R_SHOULDER];
    const lw = landmarks[LM.L_WRIST];
    const rw = landmarks[LM.R_WRIST];
    const lVis = lw.visibility ?? 0;
    const rVis = rw.visibility ?? 0;
    const sVis = Math.max(ls.visibility ?? 0, rs.visibility ?? 0);
    if (sVis < 0.2 || Math.max(lVis, rVis) < 0.2) {
      this.energy = Math.max(0, this.energy - dtMs * 0.0004);
      return {
        paceEnergy: this.energy,
        projectedKph: Math.round(118 + this.energy * 36),
        suggestedSide: null,
        release: null,
      };
    }

    const shoulderY = this.shoulderYFilter.filter((ls.y + rs.y) * 0.5, nowMs);
    const shoulderX = toDisplayX((ls.x + rs.x) * 0.5, true);
    const torso =
      baseline?.torsoHeight ?? Math.max(0.16, Math.abs(landmarks[LM.L_HIP].y - shoulderY));

    const lScreenX = toDisplayX(lw.x, true);
    const rScreenX = toDisplayX(rw.x, true);
    // Hysteresis prevents mid-swing arm swaps that create false velocity spikes
    if (lVis >= 0.22 && rVis < 0.18) {
      if (this.activeArm !== 'left') {
        this.activeArm = 'left';
        this.wristFilter.reset();
        this.wristHistory = [];
      }
    } else if (rVis >= 0.22 && lVis < 0.18) {
      if (this.activeArm !== 'right') {
        this.activeArm = 'right';
        this.wristFilter.reset();
        this.wristHistory = [];
      }
    } else {
      const switchThreshold = torso * 0.14;
      if (this.activeArm === 'right' && lw.y + switchThreshold < rw.y && lVis >= 0.22) {
        this.activeArm = 'left';
        this.wristFilter.reset();
        this.wristHistory = [];
      } else if (this.activeArm === 'left' && rw.y + switchThreshold < lw.y && rVis >= 0.22) {
        this.activeArm = 'right';
        this.wristFilter.reset();
        this.wristHistory = [];
      }
    }

    const useRight = this.activeArm === 'right';
    const rawW = useRight ? { x: rScreenX, y: rw.y } : { x: lScreenX, y: lw.y };
    const activeW = this.wristFilter.filter(rawW.x, rawW.y, nowMs);

    this.wristHistory.push({ x: activeW.x, y: activeW.y, t: nowMs });
    while (this.wristHistory.length > 0 && nowMs - this.wristHistory[0].t > 280) {
      this.wristHistory.shift();
    }

    let bob = 0;
    if (this.prevShoulderY !== null) {
      bob = Math.abs(shoulderY - this.prevShoulderY);
    }
    this.prevShoulderY = shoulderY;

    const wristMove =
      this.wristHistory.length >= 2
        ? Math.hypot(
            this.wristHistory[this.wristHistory.length - 1].x -
              this.wristHistory[this.wristHistory.length - 2].x,
            this.wristHistory[this.wristHistory.length - 1].y -
              this.wristHistory[this.wristHistory.length - 2].y
          )
        : 0;

    const gain = (bob * 4.8 + wristMove * 1.55) / Math.max(0.15, torso);
    if (gain > 0.11) {
      this.energy = Math.min(1, this.energy + gain * 0.085);
    } else {
      this.energy = Math.max(0, this.energy - dtMs * 0.00025);
    }

    let suggestedSide: BowlingSide | null = null;
    const lRaised = lVis >= 0.22 && lw.y < shoulderY - torso * 0.25 && rw.y > shoulderY;
    const rRaised = rVis >= 0.22 && rw.y < shoulderY - torso * 0.25 && lw.y > shoulderY;
    if (lRaised || rRaised) {
      const targetSide: BowlingSide = lRaised ? 'around' : 'over';
      if (targetSide !== currentSide) {
        if (this.sideHoldSide === targetSide) {
          this.sideHoldMs += dtMs;
          if (this.sideHoldMs > 380) {
            suggestedSide = targetSide;
            this.sideHoldMs = 0;
          }
        } else {
          this.sideHoldSide = targetSide;
          this.sideHoldMs = 0;
        }
      }
    } else {
      this.sideHoldSide = null;
      this.sideHoldMs = 0;
    }

    let release: DetectedBowlRelease | null = null;
    if (armed && nowMs - this.lastReleaseAt > 950 && this.wristHistory.length >= 3) {
      let peakIdx = 0;
      for (let i = 1; i < this.wristHistory.length; i++) {
        if (this.wristHistory[i].y < this.wristHistory[peakIdx].y) {
          peakIdx = i;
        }
      }
      const peak = this.wristHistory[peakIdx];
      const end = this.wristHistory[this.wristHistory.length - 1];
      const dtDown = Math.max(0.035, (end.t - peak.t) / 1000);
      const downVel = peakIdx < this.wristHistory.length - 1 ? (end.y - peak.y) / dtDown / torso : 0;
      const wasHigh = peak.y < shoulderY - torso * 0.08;

      if (wasHigh && downVel > 1.35) {
        this.lastReleaseAt = nowMs;
        const tilt = (end.x - shoulderX) / Math.max(0.14, torso);
        const targetX = Math.max(-0.74, Math.min(0.74, tilt * 0.92));

        const relH = (shoulderY - peak.y) / Math.max(0.14, torso);
        const targetZ = Math.max(0.38, Math.min(0.95, 0.56 + relH * 0.42));

        const quality = Math.max(
          0.35,
          Math.min(1, 0.5 + this.energy * 0.32 + Math.min(0.18, downVel * 0.04))
        );
        const speedKph = Math.round(122 + this.energy * 24 + Math.min(10, downVel * 2.5));

        release = {
          targetX,
          targetZ,
          releaseQuality: quality,
          speedKph,
          side: currentSide,
        };
        this.energy = Math.max(0.22, this.energy * 0.45);
      }
    }

    return {
      paceEnergy: this.energy,
      projectedKph: Math.round(118 + this.energy * 36),
      suggestedSide,
      release,
    };
  }
}

export function drawPoseSkeleton(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  landmarks: NormalizedLandmark[] | null,
  trail: WristSample[],
  accentColor = '#78FF06',
  compact = false,
  showSkeleton = true
) {
  ctx.clearRect(0, 0, w, h);

  if (trail.length > 1) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = accentColor;
    const baseW = compact ? 2.6 : 5.5;
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1];
      const b = trail[i];
      const frac = i / trail.length;
      ctx.globalAlpha = frac * 0.85;
      ctx.lineWidth = baseW * frac;
      ctx.beginPath();
      ctx.moveTo(a.x * w, a.y * h);
      ctx.lineTo(b.x * w, b.y * h);
      ctx.stroke();
    }
  }

  if (!showSkeleton || !landmarks || landmarks.length < 27) {
    ctx.globalAlpha = 1;
    return;
  }

  // Batch all skeleton bones into a single beginPath()/stroke() call
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = compact ? 1.8 : 3.0;
  ctx.globalAlpha = 0.86;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < SKELETON_EDGES.length; i++) {
    const edge = SKELETON_EDGES[i];
    const a = landmarks[edge[0]];
    const b = landmarks[edge[1]];
    if ((a.visibility ?? 0) < 0.2 || (b.visibility ?? 0) < 0.2) continue;
    ctx.moveTo(toDisplayX(a.x, true) * w, a.y * h);
    ctx.lineTo(toDisplayX(b.x, true) * w, b.y * h);
  }
  ctx.stroke();

  const bodyJointIds = [
    LM.NOSE,
    LM.L_SHOULDER,
    LM.R_SHOULDER,
    LM.L_ELBOW,
    LM.R_ELBOW,
    LM.L_HIP,
    LM.R_HIP,
    LM.L_KNEE,
    LM.R_KNEE,
  ];
  const bodyR = compact ? 2.0 : 4.0;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  for (let i = 0; i < bodyJointIds.length; i++) {
    const pt = landmarks[bodyJointIds[i]];
    if ((pt.visibility ?? 0) < 0.2) continue;
    const px = toDisplayX(pt.x, true) * w;
    const py = pt.y * h;
    ctx.moveTo(px + bodyR, py);
    ctx.arc(px, py, bodyR, 0, Math.PI * 2);
  }
  ctx.fill();

  const wristR = compact ? 3.5 : 6.0;
  ctx.fillStyle = '#FFC20F';
  ctx.beginPath();
  for (const wId of [LM.L_WRIST, LM.R_WRIST]) {
    const pt = landmarks[wId];
    if ((pt.visibility ?? 0) < 0.2) continue;
    const px = toDisplayX(pt.x, true) * w;
    const py = pt.y * h;
    ctx.moveTo(px + wristR, py);
    ctx.arc(px, py, wristR, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.globalAlpha = 1;
}
