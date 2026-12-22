import { getShotDef } from './data';
import type {
  DeliverySpec,
  Difficulty,
  Handedness,
  LineBand,
  ShotZone,
} from './types';

export type TimingClass = 'EARLY' | 'PERFECT' | 'LATE' | 'MISSED';
export type ContactResult = 'HIT' | 'EDGE' | 'MISS';
export type TimingSeverity = 'sweet' | 'slight' | 'moderate' | 'extreme';

export interface TimingWindows {
  perfectWinMs: number;
  slightWinMs: number;
  moderateWinMs: number;
  cleanEarlyMs: number;
  maxEarlyEdgeMs: number;
  cleanLateMs: number;
  maxLateEdgeMs: number;
}

export interface TimingClassification {
  timingClass: TimingClass;
  severity: TimingSeverity;
  /** Signed ms offset relative to predicted contact (negative = early, positive = late). */
  timingOffsetMs: number;
  /** Normalized delta in [-1, 1] for physics & wagon-wheel angle shifts. */
  normalizedDelta: number;
  windows: TimingWindows;
}

export interface BallContactEvaluation {
  contactResult: ContactResult;
  zoneScore: number;
  /** Physical ball line at the batter crease relative to handedness (-1 leg .. +1 off). */
  ballX: number;
  /** Physical ball length/depth at pitch bounce (0 bowler .. 1 crease). */
  ballZ: number;
  /** Normalized bat-to-ball collision miss distance (0 = pure middle, > 1 = out of reach). */
  collisionDistance: number;
  reason:
    | 'clean'
    | 'early_contact'
    | 'late_contact'
    | 'early_edge'
    | 'late_edge'
    | 'wrong_line'
    | 'too_early'
    | 'past_contact';
}

export interface ShotExecutionDebugInfo {
  deliveryId: number;
  source: 'camera' | 'swipe' | 'button' | 'keyboard' | null;
  swingDetected: boolean;
  swingTimestampMs: number | null;
  predictedContactTimeMs: number | null;
  timingOffsetMs: number | null;
  timingClassification: TimingClass | null;
  shotExecuted: boolean;
  contactResult: ContactResult | null;
  contactReason: BallContactEvaluation['reason'] | null;
  collisionDistance?: number | null;
  outcomeReason?: string | null;
  shotLabel: string | null;
  swingDx?: number | null;
  shotAngleDeg?: number | null;
}

export const SWEET_SPOT_PROGRESS = 0.84;

/**
 * Earliest normalized ball-flight progress at which a batter's swing is accepted.
 * Swipes/triggers during the bowler's run-up or the instant of release (ball still near bowler)
 * are ignored so the delivery always travels down the pitch and gives the batter a fair shot.
 */
export const MIN_SWING_FLIGHT_PROGRESS = 0.24;

/** Normalized flight progress where bat-ball contact occurs (aligned with the visual sweet spot). */
export const BAT_CONTACT_ARRIVAL_PROG = SWEET_SPOT_PROGRESS;

/** Normalized flight progress where a missed delivery physically reaches the striker's stumps. */
export const STUMP_ARRIVAL_PROG = 0.99;

/** Shared lateral movement factors matching physics.ts and 3D ball trajectory. */
export const BALL_SWING_LATERAL_FACTOR = 0.45;
export const BALL_SPIN_LATERAL_FACTOR = 0.42;

/**
 * Computes the physical flight progress at which a shot outcome is allowed to commit.
 * - HIT / EDGE wait until the ball reaches the bat at the popping crease (0.84).
 * - MISS (including BOWLED / LBW / keeper take) MUST wait until the ball reaches the stumps (0.99).
 */
export function getShotResolutionProgress(
  currentProg: number,
  contactResult: ContactResult | undefined
): number {
  const minArrival = contactResult === 'MISS' ? STUMP_ARRIVAL_PROG : BAT_CONTACT_ARRIVAL_PROG;
  return Math.max(currentProg, minArrival);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function classifyLineForHand(x: number): LineBand {
  if (x >= 0.72) return 'wide_off';
  if (x >= 0.32) return 'outside_off';
  if (x >= 0.1) return 'off_stump';
  if (x >= -0.1) return 'middle';
  if (x >= -0.34) return 'leg_stump';
  return 'down_leg';
}

/**
 * Predicts the exact monotonic timestamp (ms) when the ball reaches the batter's
 * ideal contact point, matching the 84% visual timing marker.
 */
export function predictBallContactTimeMs(
  flightStartMs: number,
  flightDurationSec: number
): number {
  return flightStartMs + Math.max(0.25, flightDurationSec) * SWEET_SPOT_PROGRESS * 1000;
}

/**
 * Computes speed- and flight-duration-aware batting timing windows so slower spin
 * deliveries have proportionally wider contact envelopes than express fast balls.
 */
export function computeTimingWindows(
  difficulty: Difficulty,
  flightDurationSec = 0.72,
  deliveryStyle: DeliverySpec['style'] = 'fast'
): TimingWindows {
  const safeFlightMs = clamp(flightDurationSec * 1000, 460, 1250);
  const paceScale = clamp(safeFlightMs / 720, 0.76, 1.38);
  const spinBonus = deliveryStyle === 'spin' ? 32 : 0;

  const basePerfect = difficulty === 'club' ? 90 : difficulty === 'pro' ? 68 : 48;
  const baseSlight = difficulty === 'club' ? 200 : difficulty === 'pro' ? 160 : 128;
  const baseModerate = difficulty === 'club' ? 310 : difficulty === 'pro' ? 255 : 210;

  const perfectWinMs = Math.round(clamp(basePerfect * paceScale + spinBonus * 0.35, 42, 132));
  const slightWinMs = Math.round(clamp(baseSlight * paceScale + spinBonus * 0.65, 115, 290));
  const moderateWinMs = Math.round(clamp(baseModerate * paceScale + spinBonus * 0.85, 185, 420));

  const cleanEarlyMs = Math.round(
    clamp((difficulty === 'club' ? 180 : difficulty === 'pro' ? 142 : 112) * paceScale + spinBonus * 0.75, 98, 280)
  );
  const maxEarlyEdgeMs = Math.round(
    clamp((difficulty === 'club' ? 295 : difficulty === 'pro' ? 245 : 205) * paceScale + spinBonus * 1.1, 180, 440)
  );
  const cleanLateMs = Math.round(
    clamp((difficulty === 'club' ? 158 : difficulty === 'pro' ? 124 : 98) * paceScale + spinBonus * 0.7, 86, 245)
  );
  const maxLateEdgeMs = Math.round(
    clamp((difficulty === 'club' ? 265 : difficulty === 'pro' ? 218 : 182) * paceScale + spinBonus * 1.0, 160, 385)
  );

  return {
    perfectWinMs,
    slightWinMs,
    moderateWinMs,
    cleanEarlyMs,
    maxEarlyEdgeMs,
    cleanLateMs,
    maxLateEdgeMs,
  };
}

/**
 * Classifies a registered swing strictly into EARLY / PERFECT / LATE using
 * speed-aware timing windows derived from the actual incoming ball flight duration.
 * Never directly triggers dismissal.
 */
export function classifySwingTiming(
  timingOffsetMs: number,
  difficulty: Difficulty,
  flightDurationSec = 0.72,
  deliveryStyle: DeliverySpec['style'] = 'fast'
): TimingClassification {
  const windows = computeTimingWindows(difficulty, flightDurationSec, deliveryStyle);
  const absMs = Math.abs(timingOffsetMs);

  let severity: TimingSeverity;
  if (absMs <= windows.perfectWinMs) severity = 'sweet';
  else if (absMs <= windows.slightWinMs) severity = 'slight';
  else if (absMs <= windows.moderateWinMs) severity = 'moderate';
  else severity = 'extreme';

  const timingClass: TimingClass =
    absMs <= windows.perfectWinMs ? 'PERFECT' : timingOffsetMs < 0 ? 'EARLY' : 'LATE';

  const scaleMs = clamp(flightDurationSec * 460, 250, 560);
  const normalizedDelta = clamp(timingOffsetMs / scaleMs, -1, 1);

  return {
    timingClass,
    severity,
    timingOffsetMs,
    normalizedDelta,
    windows,
  };
}

/**
 * Evaluates spatial bat-to-ball compatibility (line, length, handedness).
 */
export function computeShotZoneScore(
  delivery: DeliverySpec,
  shotZone: ShotZone,
  handedness: Handedness
): number {
  const shot = getShotDef(shotZone);
  const rawX =
    delivery.bounceX +
    delivery.swingAmount * BALL_SWING_LATERAL_FACTOR +
    delivery.spinTurn * BALL_SPIN_LATERAL_FACTOR;
  const effectiveX = handedness === 'RHB' ? rawX : -rawX;
  const effectiveLine = classifyLineForHand(effectiveX);

  const lineMatch = shot.idealLines.includes(effectiveLine);
  const lengthMatch = shot.idealLengths.includes(delivery.lengthBand);
  let zoneScore = (lineMatch ? 0.55 : 0.20) + (lengthMatch ? 0.45 : 0.20);

  const oppositeSide =
    (shot.side === 'OFF' && (effectiveLine === 'leg_stump' || effectiveLine === 'down_leg')) ||
    (shot.side === 'LEG' && (effectiveLine === 'outside_off' || effectiveLine === 'wide_off'));
  if (oppositeSide) zoneScore -= 0.28;
  if (shot.foot === 'BACK' && delivery.lengthBand === 'yorker') zoneScore -= 0.30;
  if (shot.foot === 'FRONT' && delivery.lengthBand === 'short' && delivery.bounceMult > 1.25) {
    zoneScore -= 0.24;
  }

  return clamp(zoneScore, 0, 1);
}

/**
 * Separates physical ball contact evaluation (HIT / EDGE / MISS) from swing detection
 * and dismissal decisions.
 */
export function evaluateBallContact(
  delivery: DeliverySpec,
  shotZone: ShotZone,
  timingOffsetMs: number,
  handedness: Handedness,
  difficulty: Difficulty,
  flightDurationSec = 0.72
): BallContactEvaluation {
  const rawX =
    delivery.bounceX +
    delivery.swingAmount * BALL_SWING_LATERAL_FACTOR +
    delivery.spinTurn * BALL_SPIN_LATERAL_FACTOR;
  const ballX = handedness === 'RHB' ? rawX : -rawX;
  const ballZ = delivery.bounceZ;
  const zoneScore = computeShotZoneScore(delivery, shotZone, handedness);
  const windows = computeTimingWindows(difficulty, flightDurationSec, delivery.style);

  const timeNorm =
    timingOffsetMs < 0
      ? Math.abs(timingOffsetMs) / Math.max(1, windows.maxEarlyEdgeMs)
      : Math.abs(timingOffsetMs) / Math.max(1, windows.maxLateEdgeMs);
  const spaceNorm = 1 - zoneScore;
  const collisionDistance = Math.round(clamp(Math.hypot(timeNorm * 0.85, spaceNorm * 0.55), 0, 2) * 1000) / 1000;

  if (timingOffsetMs > windows.maxLateEdgeMs) {
    return { contactResult: 'MISS', zoneScore, ballX, ballZ, collisionDistance, reason: 'past_contact' };
  }

  if (timingOffsetMs < -windows.maxEarlyEdgeMs) {
    return { contactResult: 'MISS', zoneScore, ballX, ballZ, collisionDistance, reason: 'too_early' };
  }

  if (zoneScore <= 0.08 && Math.abs(timingOffsetMs) > windows.perfectWinMs) {
    return { contactResult: 'MISS', zoneScore, ballX, ballZ, collisionDistance, reason: 'wrong_line' };
  }

  if (Math.abs(timingOffsetMs) <= windows.perfectWinMs && zoneScore >= 0.22) {
    return { contactResult: 'HIT', zoneScore, ballX, ballZ, collisionDistance, reason: 'clean' };
  }

  if (timingOffsetMs < 0) {
    if (timingOffsetMs >= -windows.cleanEarlyMs && zoneScore >= 0.28) {
      return { contactResult: 'HIT', zoneScore, ballX, ballZ, collisionDistance, reason: 'early_contact' };
    }
    return { contactResult: 'EDGE', zoneScore, ballX, ballZ, collisionDistance, reason: 'early_edge' };
  }

  if (timingOffsetMs <= windows.cleanLateMs && zoneScore >= 0.28) {
    return { contactResult: 'HIT', zoneScore, ballX, ballZ, collisionDistance, reason: 'late_contact' };
  }
  return { contactResult: 'EDGE', zoneScore, ballX, ballZ, collisionDistance, reason: 'late_edge' };
}

export function createEmptyShotDebugInfo(deliveryId: number): ShotExecutionDebugInfo {
  return {
    deliveryId,
    source: null,
    swingDetected: false,
    swingTimestampMs: null,
    predictedContactTimeMs: null,
    timingOffsetMs: null,
    timingClassification: null,
    shotExecuted: false,
    contactResult: null,
    contactReason: null,
    collisionDistance: null,
    outcomeReason: null,
    shotLabel: null,
    swingDx: null,
    shotAngleDeg: null,
  };
}
