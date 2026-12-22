import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { LM, type LandmarkQualitySnapshot, type LivePresenceStatus } from './types';

/**
 * Single canonical horizontal projection from raw webcam coordinates to mirrored display space.
 * Applied once here so downstream framing and handedness math never double-flip.
 */
export function toDisplayX(rawX: number, mirrored = true): number {
  return mirrored ? 1 - rawX : rawX;
}

export const CALIBRATION_THRESHOLDS = {
  shoulderVisStrong: 0.38,
  shoulderVisWeak: 0.18,
  hipVisStrong: 0.22,
  hipVisWeak: 0.12,
  elbowVisStrong: 0.24,
  elbowVisWeak: 0.14,
  wristVisStrong: 0.30,
  wristVisWeak: 0.16,
} as const;

export const LIVE_THRESHOLDS = {
  shoulderVisStrong: 0.35,
  shoulderVisWeak: 0.18,
  hipVisStrong: 0.22,
  hipVisWeak: 0.12,
  elbowVisStrong: 0.22,
  elbowVisWeak: 0.14,
  wristVisStrong: 0.30,
  wristVisMinimal: 0.16,
  staleFrameMs: 750,
} as const;

export const TRACKING_USER_HINTS: Record<'GOOD' | 'LOW' | 'LOST', string> = {
  GOOD: 'Ready — keep your stance',
  LOW: 'Side-on OK — keep lead hand visible',
  LOST: 'ক্যামেরার সামনে ফিরে আসুন',
};

function weightedAverage(aVal: number, aW: number, bVal: number, bW: number): number {
  const total = aW + bW;
  if (total <= 0.0001) return (aVal + bVal) * 0.5;
  return (aVal * aW + bVal * bW) / total;
}

export function isLandmarkFinite(lm: NormalizedLandmark | undefined): boolean {
  if (!lm) return false;
  return (
    Number.isFinite(lm.x) &&
    Number.isFinite(lm.y) &&
    lm.x >= -0.18 &&
    lm.x <= 1.18 &&
    lm.y >= -0.18 &&
    lm.y <= 1.18
  );
}

export function computeInteriorAngleDeg(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number }
): number {
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const mag = Math.hypot(bax, bay) * Math.hypot(bcx, bcy);
  if (mag < 1e-5) return 145;
  const cos = Math.max(-1, Math.min(1, (bax * bcx + bay * bcy) / mag));
  return (Math.acos(cos) * 180) / Math.PI;
}

export function inspectLiveLandmarks(
  landmarks: NormalizedLandmark[] | null,
  frameAgeMs = 0,
  mirrored = true
): LandmarkQualitySnapshot {
  const stale = frameAgeMs > LIVE_THRESHOLDS.staleFrameMs;
  if (!landmarks || landmarks.length < 25 || stale) {
    return {
      health: 'LOST',
      internalScore: 0,
      frameAgeMs,
      stale,
      bothWristsOk: false,
      dominantWristOk: false,
      elbowsOk: false,
      shouldersOk: false,
      hipsOk: false,
      inPosition: false,
      sideOnDetected: false,
      userHint: TRACKING_USER_HINTS.LOST,
      inPosCommand: 'Step into camera view — Stand centered in front of the camera',
    };
  }

  const ls = landmarks[LM.L_SHOULDER];
  const rs = landmarks[LM.R_SHOULDER];
  const le = landmarks[LM.L_ELBOW];
  const re = landmarks[LM.R_ELBOW];
  const lw = landmarks[LM.L_WRIST];
  const rw = landmarks[LM.R_WRIST];
  const lh = landmarks[LM.L_HIP];
  const rh = landmarks[LM.R_HIP];

  const lsVis = isLandmarkFinite(ls) ? (ls.visibility ?? 0) : 0;
  const rsVis = isLandmarkFinite(rs) ? (rs.visibility ?? 0) : 0;
  const leVis = isLandmarkFinite(le) ? (le.visibility ?? 0) : 0;
  const reVis = isLandmarkFinite(re) ? (re.visibility ?? 0) : 0;
  const lwVis = isLandmarkFinite(lw) ? (lw.visibility ?? 0) : 0;
  const rwVis = isLandmarkFinite(rw) ? (rw.visibility ?? 0) : 0;
  const lhVis = isLandmarkFinite(lh) ? (lh.visibility ?? 0) : 0;
  const rhVis = isLandmarkFinite(rh) ? (rh.visibility ?? 0) : 0;

  const bestShoulder = Math.max(lsVis, rsVis);
  const minShoulder = Math.min(lsVis, rsVis);
  const bestHip = Math.max(lhVis, rhVis);
  const minHip = Math.min(lhVis, rhVis);
  const bestElbow = Math.max(leVis, reVis);
  const minElbow = Math.min(leVis, reVis);
  const bestWrist = Math.max(lwVis, rwVis);
  const minWrist = Math.min(lwVis, rwVis);

  // Side-on cricket stance allows the far shoulder/elbow/wrist to be partially occluded by the torso
  const hipsOk =
    bestHip >= LIVE_THRESHOLDS.hipVisStrong ||
    (bestHip >= LIVE_THRESHOLDS.hipVisWeak && minHip >= LIVE_THRESHOLDS.hipVisWeak);
  const shouldersOk =
    (bestShoulder >= LIVE_THRESHOLDS.shoulderVisStrong && (minShoulder >= LIVE_THRESHOLDS.shoulderVisWeak || hipsOk)) ||
    (lsVis >= 0.34 && rsVis >= 0.34);
  const elbowsOk =
    bestElbow >= LIVE_THRESHOLDS.elbowVisStrong ||
    (leVis >= LIVE_THRESHOLDS.elbowVisWeak && reVis >= LIVE_THRESHOLDS.elbowVisWeak);
  const bothWristsOk =
    lwVis >= LIVE_THRESHOLDS.wristVisMinimal && rwVis >= LIVE_THRESHOLDS.wristVisMinimal;
  const dominantWristOk = bestWrist >= LIVE_THRESHOLDS.wristVisStrong;

  // Weighted landmark quality emphasizes best visible side for side-on batters
  const shoulderScore = bestShoulder * 0.68 + minShoulder * 0.32;
  const hipScore = bestHip * 0.68 + minHip * 0.32;
  const elbowScore = bestElbow * 0.65 + minElbow * 0.35;
  const wristScore = bestWrist * 0.72 + minWrist * 0.28;

  const internalScore = Math.round(
    Math.max(
      0,
      Math.min(
        100,
        (shoulderScore * 0.32 + wristScore * 0.34 + elbowScore * 0.16 + hipScore * 0.18) * 100
      )
    )
  );

  // Weighted center calculation so an occluded back shoulder does not pull framing coordinates off-screen
  const lsX = toDisplayX(ls.x, mirrored);
  const rsX = toDisplayX(rs.x, mirrored);
  const midX = weightedAverage(lsX, lsVis, rsX, rsVis);
  const midY = weightedAverage(ls.y, lsVis, rs.y, rsVis);
  const hipMidY = weightedAverage(lh.y, lhVis, rh.y, rhVis);
  const torsoHeight = hipsOk ? Math.max(0.10, Math.abs(hipMidY - midY)) : 0.26;
  const shoulderSpan = Math.abs(lsX - rsX);

  // Tolerate moderate phone/laptop tilt without falsely marking framing poor
  const shoulderTiltDeg =
    lsVis >= 0.2 && rsVis >= 0.2
      ? Math.abs((Math.atan2(rs.y - ls.y, Math.max(0.05, Math.abs(lsX - rsX))) * 180) / Math.PI)
      : 0;

  // Side-on heuristic: narrow horizontal shoulder span relative to torso OR strong left/right shoulder occlusion asymmetry
  const sideOnDetected =
    shouldersOk &&
    (shoulderSpan / Math.max(0.14, torsoHeight) < 0.64 || Math.abs(lsVis - rsVis) > 0.20);

  // Forgiving frame-edge tolerance for different camera angles & home lighting setups
  const bodyOutsideFrame =
    midX <= 0.10 || midX >= 0.90 || midY <= 0.05 || midY >= 0.80 || torsoHeight > 0.66;

  let health: 'GOOD' | 'LOW' | 'LOST' = 'GOOD';
  if (!shouldersOk || (!dominantWristOk && !bothWristsOk && !elbowsOk) || internalScore < 26) {
    health = 'LOST';
  } else if (
    bodyOutsideFrame ||
    shoulderTiltDeg > 34 ||
    (!dominantWristOk && !bothWristsOk) ||
    internalScore < 50 ||
    (!hipsOk && !elbowsOk)
  ) {
    health = 'LOW';
  }

  let inPosition = true;
  let inPosCommand = 'In position';
  if (!shouldersOk) {
    inPosition = false;
    inPosCommand = 'Shoulders not visible — Step back into camera frame';
  } else if (midX <= 0.10) {
    inPosition = false;
    inPosCommand = 'Too far left — Step right to stand in the center';
  } else if (midX >= 0.90) {
    inPosition = false;
    inPosCommand = 'Too far right — Step left to stand in the center';
  } else if (midY <= 0.05 || torsoHeight > 0.66) {
    inPosition = false;
    inPosCommand = 'Too close to camera — Step back so upper body fits';
  } else if (midY >= 0.80) {
    inPosition = false;
    inPosCommand = 'Stand upright — Raise camera slightly or step back';
  }
  // Note: temporary wrist occlusion keeps inPosition = true (health = LOW) so gameplay does not falsely pause mid-stance!

  const userHint = TRACKING_USER_HINTS[health];
  return {
    health,
    internalScore,
    frameAgeMs,
    stale,
    bothWristsOk,
    dominantWristOk,
    elbowsOk,
    shouldersOk,
    hipsOk,
    inPosition,
    sideOnDetected,
    userHint,
    inPosCommand,
  };
}

/**
 * Debounces tracking health state transitions (GOOD / LOW / LOST) across consecutive frames
 * so the HUD indicator never flickers erratically on borderline joint visibility or 1-frame glitches.
 */
export class DebouncedQualityMonitor {
  private stableHealth: 'GOOD' | 'LOW' | 'LOST' = 'LOST';
  private pendingHealth: 'GOOD' | 'LOW' | 'LOST' | null = null;
  private pendingSinceMs = 0;
  private initialized = false;

  public reset() {
    this.stableHealth = 'LOST';
    this.pendingHealth = null;
    this.pendingSinceMs = 0;
    this.initialized = false;
  }

  public update(
    landmarks: NormalizedLandmark[] | null,
    nowMs: number,
    frameAgeMs = 0,
    mirrored = true
  ): LandmarkQualitySnapshot {
    const raw = inspectLiveLandmarks(landmarks, frameAgeMs, mirrored);

    if (raw.stale) {
      this.stableHealth = 'LOST';
      this.pendingHealth = null;
      this.initialized = true;
      return raw;
    }

    if (!this.initialized) {
      this.initialized = true;
      this.stableHealth = raw.health;
      this.pendingHealth = null;
      return raw;
    }

    if (raw.health === this.stableHealth) {
      this.pendingHealth = null;
      return {
        ...raw,
        health: this.stableHealth,
        userHint: TRACKING_USER_HINTS[this.stableHealth],
      };
    }

    if (this.pendingHealth !== raw.health) {
      this.pendingHealth = raw.health;
      this.pendingSinceMs = nowMs;
    }

    // Hold longer before downgrading to LOST during fast swings; recover quickly when player re-enters
    const holdRequiredMs = raw.health === 'LOST' ? 650 : raw.health === 'LOW' ? 320 : 120;
    if (nowMs - this.pendingSinceMs >= holdRequiredMs) {
      this.stableHealth = raw.health;
      this.pendingHealth = null;
    }

    return {
      ...raw,
      health: this.stableHealth,
      userHint: TRACKING_USER_HINTS[this.stableHealth],
    };
  }
}

export function evaluateLivePresence(
  landmarks: NormalizedLandmark[] | null,
  frameAgeMs = 0
): LivePresenceStatus {
  const q = inspectLiveLandmarks(landmarks, frameAgeMs, true);
  return {
    inPosition: q.inPosition,
    command: q.inPosCommand,
    confidence: q.internalScore,
    trackingState: q.health === 'GOOD' ? 'good' : q.health === 'LOW' ? 'low' : 'lost',
    health: q.health,
    hint: q.userHint,
    stale: q.stale,
  };
}
