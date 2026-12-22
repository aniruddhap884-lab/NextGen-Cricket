import type { Handedness, ShotZone } from '../types';
import type {
  CalibrationBaseline,
  DeliveryContext,
  DetectedSwing,
  ShotClass,
  SwingEventCandidate,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Classifies a validated SwingEventCandidate into cricket shot zones, rich stroke
 * intent classes (defensive, ground drive, power drive, lofted drive, pull, hook,
 * cut, leg flick, sweep), and a continuous kinematic power model driven by real
 * wrist speed, backlift amplitude, elbow extension, and shoulder rotation.
 *
 * When lateral direction cannot be established reliably (low confidence / ambiguous
 * micro-shift), stabilizes safely to front_middle instead of silently flipping to
 * an unrelated cross-bat zone.
 */
export function classifyCricketShot(
  candidate: SwingEventCandidate,
  baseline: CalibrationBaseline | null,
  handedness: Handedness,
  deliveryCtx?: DeliveryContext | null,
  invertX = false
): DetectedSwing {
  const mirror = handedness === 'RHB' ? 1 : -1;
  const xFlip = invertX ? -1 : 1;
  const shoulderX = baseline?.shoulderMidX ?? candidate.shoulderMid.x;
  const shoulderY = baseline?.shoulderMidY ?? candidate.shoulderMid.y;

  const rawDx = candidate.dx * xFlip;
  const handOffset = (candidate.endX - shoulderX) * xFlip;
  const shoulderBias = clamp(candidate.signedShoulderRotDelta * 0.4, -0.04, 0.04);
  const isHorizontalStroke =
    Math.abs(candidate.swingPlaneAngleDeg) <= 34 &&
    Math.abs(rawDx) >= Math.max(0.022, Math.abs(candidate.dy) * 1.2);
  const blendedX = isHorizontalStroke
    ? rawDx * 0.90 + handOffset * 0.06 + shoulderBias * 0.04
    : rawDx * 0.80 + handOffset * 0.14 + shoulderBias * 0.06;
  const dirX = blendedX * mirror;
  const angleDeg = (Math.atan2(-candidate.dy, dirX) * 180) / Math.PI;

  const delivery = deliveryCtx?.delivery ?? null;
  const isShortBall = delivery?.lengthBand === 'short';
  const isFullOrYorker = delivery?.lengthBand === 'full' || delivery?.lengthBand === 'yorker';
  const isSpin = delivery?.style === 'spin';

  const highFinish = candidate.endY < shoulderY + candidate.torso * 0.34;
  const horizontalPlane = Math.abs(candidate.swingPlaneAngleDeg) <= 34;
  const flatOrUpwardPlane = candidate.dy <= candidate.torso * 0.16;
  const highBackliftOrigin =
    candidate.backliftDetected && candidate.backliftPeakY < shoulderY + candidate.torso * 0.24;
  const extendedElbow = candidate.elbowAngleDeg >= 132 || candidate.elbowExtensionDelta > 0.04;

  // Direction confidence check: reject random lateral drift when tracking is degraded & dx tiny
  const directionConfident =
    candidate.trackingHealth === 'GOOD' || Math.abs(rawDx) >= 0.028 || Math.abs(dirX) >= 0.055;

  const isBackFoot =
    candidate.intent === 'defensive' || !directionConfident
      ? false
      : ((highFinish && flatOrUpwardPlane && horizontalPlane) ||
          (isShortBall && Math.abs(dirX) > 0.026 && candidate.dy < candidate.torso * 0.18) ||
          (highBackliftOrigin && horizontalPlane && Math.abs(dirX) > 0.042)) &&
        !isFullOrYorker;

  const sideThreshold = isHorizontalStroke ? 0.024 : extendedElbow ? 0.038 : 0.044;
  let zone: ShotZone;
  if (!directionConfident && Math.abs(rawDx) < 0.032) {
    zone = 'front_middle';
  } else if (isBackFoot && !isFullOrYorker) {
    if (dirX > sideThreshold) zone = 'back_off';
    else if (dirX < -sideThreshold) zone = 'back_leg';
    else zone = 'back_middle';
  } else {
    if (dirX > sideThreshold) zone = 'front_off';
    else if (dirX < -sideThreshold) zone = 'front_leg';
    else zone = 'front_middle';
  }

  // Fallback stabilization when confidence is LOW on defensive pokes
  if (candidate.trackingHealth === 'LOW' && candidate.intent === 'defensive') {
    zone = 'front_middle';
  }

  // Continuous kinematic power model (wrist speed + backlift + elbow extension + shoulder turn)
  const speedNorm = clamp((candidate.normalizedSpeed - 0.75) / 3.6, 0, 1);
  const backliftRatio = candidate.backliftDetected
    ? clamp(candidate.displacement / Math.max(0.16, candidate.torso * 0.68), 0, 1)
    : clamp(candidate.displacement / Math.max(0.20, candidate.torso * 0.85), 0, 0.5) * 0.5;
  const elbowBonus = clamp(candidate.elbowExtensionDelta * 1.45, -0.04, 0.11);
  const shoulderBonus = clamp(candidate.shoulderRotationDelta * 1.65, 0, 0.09);

  let powerScale: number;
  if (candidate.intent === 'defensive') {
    powerScale = clamp(0.46 + speedNorm * 0.30 + elbowBonus * 0.25, 0.44, 0.68);
  } else {
    powerScale = clamp(
      0.76 + speedNorm * 0.36 + backliftRatio * 0.13 + elbowBonus + shoulderBonus,
      0.75,
      1.32
    );
  }
  if (candidate.trackingHealth === 'LOW') {
    powerScale *= 0.92;
  }
  powerScale = Math.round(powerScale * 1000) / 1000;

  const wristAboveShoulder = candidate.wristAboveShoulderNorm ?? (shoulderY - candidate.endY) / Math.max(0.14, candidate.torso);

  // Upward attacking plane determines intentional lofted strokes (Sixes / Aerial Hits)
  const lofted =
    candidate.intent === 'lofted' ||
    (candidate.intent !== 'defensive' &&
      ((candidate.swingPlaneAngleDeg >= 19 &&
        candidate.dy < -candidate.torso * 0.075 &&
        candidate.normalizedSpeed >= 1.38) ||
        (wristAboveShoulder >= 0.06 &&
          candidate.dy < -candidate.torso * 0.05 &&
          powerScale >= 1.02)));

  const isHookFinish =
    wristAboveShoulder >= 0.05 ||
    (isShortBall && candidate.dy < -candidate.torso * 0.05 && candidate.swingPlaneAngleDeg >= 16);

  const isSweepMotion =
    zone === 'front_leg' &&
    Math.abs(candidate.swingPlaneAngleDeg) <= 28 &&
    Math.abs(dirX) >= 0.024 &&
    (isSpin ||
      candidate.endY >= shoulderY + candidate.torso * 0.28 ||
      Math.abs(dirX) >= Math.max(0.036, Math.abs(candidate.dy) * 1.5));

  let shotClass: ShotClass;
  if (candidate.intent === 'defensive') {
    shotClass = 'defensive';
  } else if (zone === 'back_leg') {
    shotClass = isHookFinish ? 'hook' : 'pull';
  } else if (zone === 'back_off') {
    shotClass = lofted ? 'lofted' : 'cut';
  } else if (zone === 'front_leg') {
    shotClass = isSweepMotion ? 'sweep' : lofted ? 'lofted' : 'leg_flick';
  } else if (lofted) {
    shotClass = 'lofted';
  } else if (zone === 'front_off') {
    shotClass = powerScale >= 1.08 ? 'power_drive' : 'off_drive';
  } else if (powerScale >= 1.08 || candidate.normalizedSpeed >= 3.1) {
    shotClass = 'power_drive';
  } else {
    shotClass = 'straight_drive';
  }

  // Estimate bat-ball contact moment (canonical ms-based timing runs in MatchView + battingPipeline)
  let timingDeltaOverride: number | undefined;
  if (deliveryCtx && deliveryCtx.flightDurationSec > 0.05) {
    const leadSec = Math.max(0, (candidate.estimatedContactAt - candidate.timestamp) / 1000);
    const contactProg = deliveryCtx.flightProgress + leadSec / deliveryCtx.flightDurationSec;
    timingDeltaOverride = clamp((contactProg - 0.84) / 0.48, -1, 1);
  }

  return {
    zone,
    shotClass,
    lofted,
    speed: candidate.normalizedSpeed,
    powerScale,
    angleDeg,
    directionConfident,
    timestamp: candidate.timestamp,
    estimatedContactAt: candidate.estimatedContactAt,
    confidence: candidate.confidence,
    trackingQuality: candidate.trackingHealth,
    deliveryId: candidate.deliveryId,
    timingDeltaOverride,
    swingDx: Math.round(rawDx * 1000) / 1000,
    swingDy: Math.round(candidate.dy * 1000) / 1000,
    dirX: Math.round(dirX * 1000) / 1000,
  };
}
