import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { computeInteriorAngleDeg, isLandmarkFinite, toDisplayX } from './landmarkQuality';
import {
  LM,
  type CalibrationBaseline,
  type MotionSnapshot,
  type Point2D,
  type WristSample,
} from './types';

class LowPassFilter {
  private s: number | null = null;

  public reset() {
    this.s = null;
  }

  public filter(value: number, alpha: number): number {
    const a = Math.max(0.01, Math.min(1, alpha));
    if (this.s === null) {
      this.s = value;
      return value;
    }
    this.s = a * value + (1 - a) * this.s;
    return this.s;
  }
}

export class OneEuroFilter {
  private xFilter = new LowPassFilter();
  private dxFilter = new LowPassFilter();
  private lastTime: number | null = null;
  private lastValue: number | null = null;

  constructor(
    private readonly minCutoff = 1.9,
    private readonly beta = 3.8,
    private readonly dCutoff = 1.4
  ) {}

  public reset() {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTime = null;
    this.lastValue = null;
  }

  private alpha(cutoff: number, freq: number): number {
    const te = 1 / Math.max(1, freq);
    const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoff));
    return 1 / (1 + tau / te);
  }

  public filter(value: number, timestampMs: number): number {
    if (this.lastTime === null || this.lastValue === null || timestampMs <= this.lastTime) {
      this.lastTime = timestampMs;
      this.lastValue = value;
      return this.xFilter.filter(value, 1);
    }

    const dtSec = Math.max(0.008, (timestampMs - this.lastTime) / 1000);
    // Reset filter cleanly after a dropout gap so stale values do not drag the wrist backward
    if (dtSec > 0.28) {
      this.lastTime = timestampMs;
      this.lastValue = value;
      this.dxFilter.reset();
      return this.xFilter.filter(value, 1);
    }

    const freq = 1 / dtSec;
    const dValue = (value - this.lastValue) * freq;
    const edValue = this.dxFilter.filter(dValue, this.alpha(this.dCutoff, freq));
    const cutoff = this.minCutoff + this.beta * Math.abs(edValue);
    const result = this.xFilter.filter(value, this.alpha(cutoff, freq));

    this.lastTime = timestampMs;
    this.lastValue = result;
    return result;
  }
}

export class Point2DFilter {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;

  constructor(minCutoff = 1.9, beta = 3.8) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
  }

  public reset() {
    this.fx.reset();
    this.fy.reset();
  }

  public filter(x: number, y: number, t: number): Point2D {
    return { x: this.fx.filter(x, t), y: this.fy.filter(y, t) };
  }
}

interface ArmWindowMetrics {
  speed: number;
  peakSpeed: number;
  disp: number;
  pathLen: number;
  straightness: number;
  dx: number;
  dy: number;
  vx: number;
  vy: number;
  startY: number;
  endY: number;
  endX: number;
  sampleCount: number;
}

interface WristGuardState {
  lastAccepted: Point2D | null;
  pendingJump: Point2D | null;
  lastSeenMs: number;
}

export interface ExtendedMotionSnapshot extends MotionSnapshot {
  straightness: number;
  pathLen: number;
  peakSpeed: number;
  sampleCount: number;
}

/**
 * Computes responsive, outlier-hardened batting kinematics from dual wrists,
 * elbows, and shoulders. All spatial magnitudes are normalized by torsoHeight so
 * swings remain scale-invariant across phone/laptop camera distance.
 */
export class MotionFeatureExtractor {
  private leftWristFilter = new Point2DFilter(1.9, 3.8);
  private rightWristFilter = new Point2DFilter(1.9, 3.8);
  private shoulderMidFilter = new Point2DFilter(1.4, 0.9);

  private leftSamples: WristSample[] = [];
  private rightSamples: WristSample[] = [];
  private activeTrail: WristSample[] = [];
  private leftGuard: WristGuardState = { lastAccepted: null, pendingJump: null, lastSeenMs: 0 };
  private rightGuard: WristGuardState = { lastAccepted: null, pendingJump: null, lastSeenMs: 0 };
  private activeArm: 'left' | 'right' = 'right';
  private prevArmSpanNorm: number | null = null;
  private prevElbowAngleDeg: number | null = null;
  private prevShoulderWidthNorm: number | null = null;
  private prevSpeed = 0;
  private lastTs = 0;

  public reset() {
    this.leftWristFilter.reset();
    this.rightWristFilter.reset();
    this.shoulderMidFilter.reset();
    this.clearTrajectory();
    this.leftGuard = { lastAccepted: null, pendingJump: null, lastSeenMs: 0 };
    this.rightGuard = { lastAccepted: null, pendingJump: null, lastSeenMs: 0 };
    this.activeArm = 'right';
    this.prevArmSpanNorm = null;
    this.prevElbowAngleDeg = null;
    this.prevShoulderWidthNorm = null;
    this.prevSpeed = 0;
    this.lastTs = 0;
  }

  public clearTrajectory() {
    this.leftSamples = [];
    this.rightSamples = [];
    this.activeTrail = [];
    this.leftGuard.pendingJump = null;
    this.rightGuard.pendingJump = null;
    this.prevSpeed = 0;
  }

  public getTrail(): WristSample[] {
    return this.activeTrail;
  }

  /**
   * Two-stage jump guard:
   * - Single-frame impossible MediaPipe teleports are rejected & held at the last good point.
   * - If the next frame confirms the new region, the jump is accepted seamlessly so ultra-fast
   *   low-FPS swings are never dropped.
   */
  private acceptWristPoint(
    guard: WristGuardState,
    rawX: number,
    rawY: number,
    torso: number,
    dtSec: number,
    nowMs: number,
    dropoutResetMs: number
  ): { point: Point2D; outlierRejected: boolean; resetFilter: boolean } {
    let resetFilter = false;
    if (guard.lastSeenMs > 0 && nowMs - guard.lastSeenMs > dropoutResetMs) {
      guard.lastAccepted = null;
      guard.pendingJump = null;
      resetFilter = true;
    }

    const candidate: Point2D = { x: rawX, y: rawY };
    if (!guard.lastAccepted) {
      guard.lastAccepted = candidate;
      guard.pendingJump = null;
      guard.lastSeenMs = nowMs;
      return { point: candidate, outlierRejected: false, resetFilter };
    }

    const stepDist = Math.hypot(rawX - guard.lastAccepted.x, rawY - guard.lastAccepted.y);
    // Max physically plausible wrist travel per short frame step (~5.2 torso/sec plus safety floor)
    const maxSingleStep = Math.max(0.30, torso * (1.15 + Math.min(0.16, dtSec) * 5.0));

    if (stepDist > maxSingleStep && dtSec <= 0.095) {
      if (guard.pendingJump) {
        const confirmDist = Math.hypot(rawX - guard.pendingJump.x, rawY - guard.pendingJump.y);
        if (confirmDist <= maxSingleStep * 0.9) {
          // Confirmed genuine fast movement across 2 consecutive frames
          guard.lastAccepted = candidate;
          guard.pendingJump = null;
          guard.lastSeenMs = nowMs;
          return { point: candidate, outlierRejected: false, resetFilter };
        }
      }
      // First isolated glitch frame: hold last good position
      guard.pendingJump = candidate;
      guard.lastSeenMs = nowMs;
      return { point: guard.lastAccepted, outlierRejected: true, resetFilter: false };
    }

    guard.pendingJump = null;
    guard.lastAccepted = candidate;
    guard.lastSeenMs = nowMs;
    return { point: candidate, outlierRejected: false, resetFilter };
  }

  private measureWindow(samples: WristSample[], torso: number): ArmWindowMetrics | null {
    if (samples.length < 2) return null;
    const start = samples[0];
    const end = samples[samples.length - 1];
    // For strike direction, start at most ~120ms back AND never cross a backlift->downswing
    // reversal point so an earlier opposite-side backlift never flips dx/dy or swing plane.
    let dirStartIdx = 0;
    for (let i = samples.length - 2; i >= 0; i--) {
      if (end.t - samples[i].t >= 120) {
        dirStartIdx = i;
        break;
      }
    }
    const lastSegDx = end.x - samples[samples.length - 2].x;
    const lastSegDy = end.y - samples[samples.length - 2].y;
    const lastSegMag = Math.hypot(lastSegDx, lastSegDy);
    if (lastSegMag > 0.006 && samples.length >= 3) {
      for (let i = samples.length - 2; i > dirStartIdx; i--) {
        const sDx = samples[i].x - samples[i - 1].x;
        const sDy = samples[i].y - samples[i - 1].y;
        const sMag = Math.hypot(sDx, sDy);
        if (sMag > 0.004) {
          const cosSim = (sDx * lastSegDx + sDy * lastSegDy) / (sMag * lastSegMag);
          if (cosSim < 0.2) {
            dirStartIdx = i;
            break;
          }
        }
      }
    }

    const dirStart = samples[dirStartIdx];
    const dtSec = Math.max(0.032, (end.t - start.t) / 1000);
    const dirDtSec = Math.max(0.03, (end.t - dirStart.t) / 1000);
    const fullDx = end.x - start.x;
    const fullDy = end.y - start.y;
    const dx = end.x - dirStart.x;
    const dy = end.y - dirStart.y;
    const disp = Math.hypot(dx, dy);
    const fullDisp = Math.hypot(fullDx, fullDy);
    const normTorso = Math.max(0.14, torso);
    const vx = dx / dirDtSec / normTorso;
    const vy = dy / dirDtSec / normTorso;
    const dirSpeed = disp / dirDtSec / normTorso;
    const netSpeed = fullDisp / dtSec / normTorso;

    let pathLen = 0;
    let dirPathLen = 0;
    let top1 = 0;
    let top2 = 0;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      const segDist = Math.hypot(b.x - a.x, b.y - a.y);
      pathLen += segDist;
      if (i > dirStartIdx) dirPathLen += segDist;
      const segDt = Math.max(0.022, (b.t - a.t) / 1000);
      const segSp = segDist / segDt / normTorso;
      if (segSp >= top1) {
        top2 = top1;
        top1 = segSp;
      } else if (segSp > top2) {
        top2 = segSp;
      }
    }

    const effDisp = disp;
    const dirStraightness = dirPathLen > 0.001 ? Math.min(1, disp / dirPathLen) : 1;
    const fullStraightness = pathLen > 0.001 ? Math.min(1, fullDisp / pathLen) : 1;
    const straightness = Math.max(dirStraightness, fullStraightness);

    // Blend current-direction speed with 2nd-highest segment speed to reject single-frame spikes
    const peakSpeed = samples.length >= 3 ? Math.max(top2, top1 * 0.84) : top1 * 0.90;
    const speed =
      dirStartIdx > 0
        ? dirSpeed
        : Math.max(dirSpeed, Math.min(netSpeed * 1.15, peakSpeed * 0.94));

    return {
      speed,
      peakSpeed,
      disp: effDisp,
      pathLen,
      straightness,
      dx,
      dy,
      vx,
      vy,
      startY: dirStart.y,
      endY: end.y,
      endX: end.x,
      sampleCount: samples.length,
    };
  }

  public extract(
    landmarks: NormalizedLandmark[] | null,
    baseline: CalibrationBaseline | null,
    nowMs: number,
    mirrored = true
  ): ExtendedMotionSnapshot | null {
    if (!landmarks || landmarks.length < 25) return null;

    const dtSec =
      this.lastTs > 0 ? Math.min(0.16, Math.max(0.008, (nowMs - this.lastTs) / 1000)) : 0.033;
    this.lastTs = nowMs;

    const ls = landmarks[LM.L_SHOULDER];
    const rs = landmarks[LM.R_SHOULDER];
    const le = landmarks[LM.L_ELBOW];
    const re = landmarks[LM.R_ELBOW];
    const lw = landmarks[LM.L_WRIST];
    const rw = landmarks[LM.R_WRIST];
    const lh = landmarks[LM.L_HIP];
    const rh = landmarks[LM.R_HIP];

    if (!isLandmarkFinite(ls) || !isLandmarkFinite(rs)) return null;

    const lsX = toDisplayX(ls.x, mirrored);
    const rsX = toDisplayX(rs.x, mirrored);
    const lsVis = ls.visibility ?? 0;
    const rsVis = rs.visibility ?? 0;
    const shW = Math.max(0.001, lsVis + rsVis);
    const rawMidX = (lsX * lsVis + rsX * rsVis) / shW;
    const rawMidY = (ls.y * lsVis + rs.y * rsVis) / shW;
    const shoulderMid = this.shoulderMidFilter.filter(rawMidX, rawMidY, nowMs);

    const hipVisBest = Math.max(lh.visibility ?? 0, rh.visibility ?? 0);
    const hipY = (lh.visibility ?? 0) >= (rh.visibility ?? 0) ? lh.y : rh.y;
    const torso =
      baseline?.torsoHeight ??
      (hipVisBest >= 0.2 ? Math.max(0.14, Math.abs(hipY - rawMidY)) : 0.26);
    const shoulderWidth = Math.max(0.06, Math.abs(lsX - rsX));
    const shoulderTilt = rs.y - ls.y;

    const lVis = isLandmarkFinite(lw) ? (lw.visibility ?? 0) : 0;
    const rVis = isLandmarkFinite(rw) ? (rw.visibility ?? 0) : 0;
    // Forgiving thresholds preserve fast motion-blurred wrists
    const lOk = lVis >= 0.22 || (lVis >= 0.16 && rVis >= 0.16);
    const rOk = rVis >= 0.22 || (rVis >= 0.16 && lVis >= 0.16);

    const windowMs = 280;
    const dropoutResetMs = 175;
    let outlierRejected = false;
    let heldLastGood = false;

    if (lOk) {
      const guarded = this.acceptWristPoint(
        this.leftGuard,
        toDisplayX(lw.x, mirrored),
        lw.y,
        torso,
        dtSec,
        nowMs,
        dropoutResetMs
      );
      if (guarded.resetFilter) {
        this.leftSamples = [];
        this.leftWristFilter.reset();
      }
      if (guarded.outlierRejected) outlierRejected = true;
      const p = this.leftWristFilter.filter(guarded.point.x, guarded.point.y, nowMs);
      this.leftSamples.push({ x: p.x, y: p.y, t: nowMs });
    } else if (this.leftGuard.lastSeenMs > 0 && nowMs - this.leftGuard.lastSeenMs <= dropoutResetMs) {
      heldLastGood = true;
    } else if (this.leftGuard.lastSeenMs > 0) {
      this.leftSamples = [];
      this.leftWristFilter.reset();
      this.leftGuard.lastAccepted = null;
      this.leftGuard.pendingJump = null;
    }
    while (this.leftSamples.length > 0 && nowMs - this.leftSamples[0].t > windowMs) {
      this.leftSamples.shift();
    }

    if (rOk) {
      const guarded = this.acceptWristPoint(
        this.rightGuard,
        toDisplayX(rw.x, mirrored),
        rw.y,
        torso,
        dtSec,
        nowMs,
        dropoutResetMs
      );
      if (guarded.resetFilter) {
        this.rightSamples = [];
        this.rightWristFilter.reset();
      }
      if (guarded.outlierRejected) outlierRejected = true;
      const p = this.rightWristFilter.filter(guarded.point.x, guarded.point.y, nowMs);
      this.rightSamples.push({ x: p.x, y: p.y, t: nowMs });
    } else if (this.rightGuard.lastSeenMs > 0 && nowMs - this.rightGuard.lastSeenMs <= dropoutResetMs) {
      heldLastGood = true;
    } else if (this.rightGuard.lastSeenMs > 0) {
      this.rightSamples = [];
      this.rightWristFilter.reset();
      this.rightGuard.lastAccepted = null;
      this.rightGuard.pendingJump = null;
    }
    while (this.rightSamples.length > 0 && nowMs - this.rightSamples[0].t > windowMs) {
      this.rightSamples.shift();
    }

    if (!lOk && !rOk && !heldLastGood) {
      return null;
    }

    const lm = this.measureWindow(this.leftSamples, torso);
    const rm = this.measureWindow(this.rightSamples, torso);
    if (!lm && !rm) return null;

    // Hysteresis keeps the tracked wrist stable through two-handed swings so swapping wrists
    // mid-swing cannot invert dx
    const leftScore = lm ? lm.speed * (lVis >= 0.3 ? 1.0 : 0.92) : -1;
    const rightScore = rm ? rm.speed * (rVis >= 0.3 ? 1.0 : 0.92) : -1;
    if (this.activeArm === 'right' && leftScore > rightScore * 1.20) {
      this.activeArm = 'left';
    } else if (this.activeArm === 'left' && rightScore > leftScore * 1.20) {
      this.activeArm = 'right';
    } else if (rightScore < 0 && leftScore >= 0) {
      this.activeArm = 'left';
    } else if (leftScore < 0 && rightScore >= 0) {
      this.activeArm = 'right';
    }
    const pickRight = this.activeArm === 'right';
    const dom = pickRight ? rm : lm;
    if (!dom) return null;
    this.activeTrail = pickRight ? this.rightSamples : this.leftSamples;

    // Arm extension & elbow interior angle corroboration (shoulder -> elbow -> wrist)
    const domShoulder = pickRight ? { x: rsX, y: rs.y } : { x: lsX, y: ls.y };
    const rawElbow = pickRight ? re : le;
    const domElbowOk = isLandmarkFinite(rawElbow) && (rawElbow.visibility ?? 0) >= 0.22;
    const domElbow = {
      x: toDisplayX(rawElbow.x, mirrored),
      y: rawElbow.y,
    };

    const elbowAngleDeg = domElbowOk
      ? computeInteriorAngleDeg(domShoulder, domElbow, { x: dom.endX, y: dom.endY })
      : baseline?.neutralElbowAngleDeg ?? 140;
    const elbowBendDelta =
      this.prevElbowAngleDeg !== null ? elbowAngleDeg - this.prevElbowAngleDeg : 0;
    this.prevElbowAngleDeg =
      this.prevElbowAngleDeg !== null
        ? this.prevElbowAngleDeg * 0.65 + elbowAngleDeg * 0.35
        : elbowAngleDeg;

    const armReachNorm =
      Math.hypot(dom.endX - domShoulder.x, dom.endY - domShoulder.y) / Math.max(0.14, torso);
    const elbowReachBonus = domElbowOk
      ? Math.hypot(dom.endX - domElbow.x, dom.endY - domElbow.y) / Math.max(0.14, torso)
      : 0;
    const combinedArmSpan = armReachNorm + elbowReachBonus * 0.25;
    const elbowExtensionDelta =
      this.prevArmSpanNorm !== null ? combinedArmSpan - this.prevArmSpanNorm : 0;
    this.prevArmSpanNorm =
      this.prevArmSpanNorm !== null
        ? this.prevArmSpanNorm * 0.65 + combinedArmSpan * 0.35
        : combinedArmSpan;

    // Signed shoulder rotation proxy: tracks coiling side-on (negative) vs opening chest (positive)
    const shWidthNorm = shoulderWidth / Math.max(0.14, torso);
    const signedShoulderRotDelta =
      this.prevShoulderWidthNorm !== null ? shWidthNorm - this.prevShoulderWidthNorm : 0;
    const shoulderRotationDelta = Math.abs(signedShoulderRotDelta);
    this.prevShoulderWidthNorm =
      this.prevShoulderWidthNorm !== null
        ? this.prevShoulderWidthNorm * 0.72 + shWidthNorm * 0.28
        : shWidthNorm;

    const accel = (dom.speed - this.prevSpeed) / Math.max(0.016, dtSec);
    this.prevSpeed = dom.speed;

    const swingPlaneAngleDeg =
      (Math.atan2(-dom.dy, Math.max(0.001, Math.abs(dom.dx))) * 180) / Math.PI;
    const wristAboveShoulderNorm = (shoulderMid.y - dom.endY) / Math.max(0.14, torso);

    // Dual-wrist coherence (checks whether secondary wrist moves in the same hemisphere)
    let dualWristSync = 0.5;
    if (lm && rm && lOk && rOk) {
      const dot = lm.dx * rm.dx + lm.dy * rm.dy;
      const mag = Math.max(0.0001, lm.disp * rm.disp);
      dualWristSync = Math.max(0, Math.min(1, (dot / mag + 1) * 0.5));
    }

    return {
      timestamp: nowMs,
      dtSec,
      torso,
      shoulderMid,
      shoulderWidth,
      shoulderTilt,
      wristSpeed: dom.speed,
      netDisp: dom.disp,
      dx: dom.dx,
      dy: dom.dy,
      vx: dom.vx,
      vy: dom.vy,
      accel,
      swingPlaneAngleDeg,
      startY: dom.startY,
      endY: dom.endY,
      endX: dom.endX,
      wristAboveShoulderNorm,
      elbowAngleDeg,
      elbowExtensionDelta,
      elbowBendDelta,
      shoulderRotationDelta,
      signedShoulderRotDelta,
      dominantSide: pickRight ? 'right' : 'left',
      dualWristSync,
      straightness: dom.straightness,
      pathLen: dom.pathLen,
      peakSpeed: dom.peakSpeed,
      sampleCount: dom.sampleCount,
      outlierRejected,
      heldLastGood,
      activeTrail: this.activeTrail,
    };
  }
}
