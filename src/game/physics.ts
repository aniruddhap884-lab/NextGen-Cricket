import {
  BALL_SPIN_LATERAL_FACTOR,
  BALL_SWING_LATERAL_FACTOR,
  STUMP_ARRIVAL_PROG,
  classifySwingTiming,
  evaluateBallContact,
  type ContactResult,
  type TimingClass,
} from './battingPipeline';
import { FIELD_PRESETS, getShotDef, getStadium } from './data';
import type {
  BowlingSide,
  BowlingStyle,
  DeliveryKind,
  DeliverySpec,
  Difficulty,
  FieldPresetId,
  Handedness,
  LengthBand,
  LineBand,
  ShotIntentClass,
  ShotOutcome,
  ShotZone,
  StadiumId,
  TimingRating,
} from './types';

function resolveIntentLabel(
  fallbackLabel: string,
  intentClass: ShotIntentClass | undefined,
  lofted: boolean
): string {
  switch (intentClass) {
    case 'defensive':
      return `${fallbackLabel} · Defend`;
    case 'power_drive':
      return `Power ${fallbackLabel}`;
    case 'straight_drive':
      return lofted ? 'Lofted Straight Drive' : 'Straight Drive';
    case 'off_drive':
      return lofted ? 'Lofted Cover Drive' : 'Cover Drive';
    case 'pull':
      return lofted ? 'Lofted Pull Shot' : 'Pull Shot';
    case 'hook':
      return lofted ? 'Lofted Hook Shot' : 'Hook Shot';
    case 'cut':
      return lofted ? 'Upper Cut' : 'Cut Shot';
    case 'leg_flick':
      return lofted ? 'Lofted Flick' : 'Leg Flick';
    case 'sweep':
      return lofted ? 'Slog Sweep' : 'Sweep Shot';
    case 'lofted':
      return `${fallbackLabel} · Lofted`;
    default:
      return lofted ? `${fallbackLabel} · Lofted` : fallbackLabel;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function angleDiffDeg(a: number, b: number): number {
  let diff = Math.abs(a - b) % 360;
  if (diff > 180) diff = 360 - diff;
  return diff;
}

export function classifyLine(x: number): LineBand {
  if (x >= 0.72) return 'wide_off';
  if (x >= 0.32) return 'outside_off';
  if (x >= 0.1) return 'off_stump';
  if (x >= -0.1) return 'middle';
  if (x >= -0.34) return 'leg_stump';
  return 'down_leg';
}

export function classifyLength(z: number): LengthBand {
  if (z >= 0.88) return 'yorker';
  if (z >= 0.74) return 'full';
  if (z >= 0.52) return 'good';
  return 'short';
}

export function generateDelivery(
  stadiumId: StadiumId,
  difficulty: Difficulty,
  filter: 'mixed' | 'fast' | 'spin' | 'yorker' = 'mixed',
  allowWide = true
): DeliverySpec {
  const stadium = getStadium(stadiumId);
  const diffMult = difficulty === 'legend' ? 1.09 : difficulty === 'pro' ? 1.0 : 0.91;

  let pool: DeliveryKind[];
  if (filter === 'fast') {
    pool = ['fast', 'inswing', 'outswing', 'bouncer', 'yorker', 'full_toss'];
  } else if (filter === 'spin') {
    pool = ['off_spin', 'leg_spin', 'googly'];
  } else if (filter === 'yorker') {
    pool = ['yorker', 'yorker', 'inswing', 'outswing', 'bouncer'];
  } else {
    pool = ['fast', 'inswing', 'outswing', 'bouncer', 'yorker', 'full_toss', 'off_spin', 'leg_spin', 'googly'];
  }

  const kind = pick(pool);
  const side: BowlingSide = Math.random() < 0.76 ? 'over' : 'around';

  const isSpin = kind === 'off_spin' || kind === 'leg_spin' || kind === 'googly';
  const style: BowlingStyle = isSpin ? 'spin' : 'fast';

  let speedKph = isSpin ? rand(68, 92) : rand(98, 122);
  if (difficulty === 'legend') {
    speedKph = isSpin ? rand(80, 96) : rand(118, 134);
  } else if (difficulty === 'club') {
    speedKph = isSpin ? rand(65, 82) : rand(88, 108);
  }

  let bounceX = rand(-0.36, 0.52);
  let bounceZ = rand(0.62, 0.8);
  let swingAmount = 0;
  let spinTurn = 0;
  let bounceMult = stadium.bounceFactor;
  let label = 'Good Length';
  let color = '#78FF06';
  let isWide = false;

  switch (kind) {
    case 'fast':
      label = 'Seam Up';
      bounceX = rand(-0.28, 0.45);
      bounceZ = rand(0.58, 0.78);
      swingAmount = rand(-0.08, 0.08) * stadium.swingFactor;
      color = '#78FF06';
      break;
    case 'inswing':
      label = 'Inswing';
      bounceX = rand(0.18, 0.62);
      bounceZ = rand(0.68, 0.84);
      swingAmount = -rand(0.28, 0.46) * stadium.swingFactor;
      color = '#F59E0B';
      break;
    case 'outswing':
      label = 'Outswing';
      bounceX = rand(-0.18, 0.35);
      bounceZ = rand(0.68, 0.83);
      swingAmount = rand(0.28, 0.48) * stadium.swingFactor;
      color = '#F59E0B';
      break;
    case 'bouncer':
      label = 'Bouncer';
      speedKph = Math.round(speedKph * 1.08);
      bounceX = rand(-0.32, 0.32);
      bounceZ = rand(0.36, 0.51);
      bounceMult = stadium.bounceFactor * 1.48;
      color = '#FF5722';
      break;
    case 'yorker':
      label = 'Yorker';
      speedKph = Math.round(speedKph * 1.05);
      bounceX = rand(-0.24, 0.28);
      bounceZ = rand(0.89, 0.96);
      bounceMult = stadium.bounceFactor * 0.58;
      color = '#FFC20F';
      break;
    case 'full_toss':
      label = 'Full Toss';
      speedKph = Math.round(speedKph * 0.96);
      bounceX = rand(-0.3, 0.42);
      bounceZ = 0.98;
      bounceMult = 0.65;
      color = '#78FF06';
      break;
    case 'off_spin':
      label = 'Off-Break';
      bounceX = rand(0.14, 0.62);
      bounceZ = rand(0.66, 0.82);
      spinTurn = -rand(0.28, 0.52) * stadium.spinFactor;
      bounceMult = stadium.bounceFactor * 0.94;
      color = '#38BDF8';
      break;
    case 'leg_spin':
      label = 'Leg-Break';
      bounceX = rand(-0.42, 0.14);
      bounceZ = rand(0.65, 0.81);
      spinTurn = rand(0.30, 0.56) * stadium.spinFactor;
      bounceMult = stadium.bounceFactor * 0.98;
      color = '#38BDF8';
      break;
    case 'googly':
      label = 'Googly';
      bounceX = rand(0.08, 0.46);
      bounceZ = rand(0.67, 0.82);
      spinTurn = -rand(0.36, 0.58) * stadium.spinFactor;
      bounceMult = stadium.bounceFactor * 0.96;
      color = '#A855F7';
      break;
  }

  // Occasional stray wide or overstep no-ball delivery for realism
  let isNoBall = false;
  if (allowWide && filter !== 'yorker' && Math.random() < 0.055) {
    isWide = true;
    const goOff = Math.random() < 0.72;
    bounceX = goOff ? rand(0.79, 0.92) : -rand(0.74, 0.88);
    label = goOff ? 'Wide Outside Off' : 'Down Leg Wide';
    color = '#94A3B8';
  } else if (allowWide && style === 'fast' && Math.random() < 0.024) {
    isNoBall = true;
    label = `${label} (No-Ball)`;
    color = '#F43F5E';
  }

  const endX = computeDeliveryEndX({ bounceX, swingAmount, spinTurn });
  const targetHitStumps = doesTrajectoryHitStumps(kind, isWide, endX, bounceZ, bounceMult);

  return {
    kind,
    label,
    style,
    side,
    speedKph,
    bounceX,
    bounceZ,
    lineBand: classifyLine(bounceX),
    lengthBand: classifyLength(bounceZ),
    swingAmount,
    spinTurn,
    bounceMult,
    color,
    isWide,
    isNoBall,
    targetHitStumps,
  };
}

export function buildPlayerDelivery(
  stadiumId: StadiumId,
  side: BowlingSide,
  style: BowlingStyle,
  kind: DeliveryKind,
  targetX: number, // -0.9..0.9 (RHB perspective)
  targetZ: number, // 0.35..0.96
  releaseQuality: number // 0..1 (1 = peak release point)
): DeliverySpec {
  const stadium = getStadium(stadiumId);
  const spread = (1 - releaseQuality) * 0.22;
  const bounceX = clamp(targetX + rand(-spread, spread), -0.94, 0.94);
  const bounceZ = clamp(targetZ + rand(-spread * 0.65, spread * 0.65), 0.34, 0.97);

  const isSpin = style === 'spin';
  let speedKph = isSpin
    ? Math.round(78 + releaseQuality * 18)
    : Math.round(118 + releaseQuality * 32);

  let swingAmount = 0;
  let spinTurn = 0;
  let bounceMult = stadium.bounceFactor;
  let label = isSpin ? 'Off-Break' : 'Seam Up';
  let color = isSpin ? '#38BDF8' : '#78FF06';

  if (kind === 'inswing') {
    swingAmount = -0.38 * releaseQuality * stadium.swingFactor;
    label = 'Inswing';
    color = '#F59E0B';
  } else if (kind === 'outswing') {
    swingAmount = 0.38 * releaseQuality * stadium.swingFactor;
    label = 'Outswing';
    color = '#F59E0B';
  } else if (kind === 'bouncer') {
    speedKph = Math.round(126 + releaseQuality * 28);
    bounceMult = stadium.bounceFactor * 1.48;
    label = 'Bouncer';
    color = '#FF5722';
  } else if (kind === 'yorker') {
    bounceMult = stadium.bounceFactor * 0.6;
    label = 'Yorker';
    color = '#FFC20F';
  } else if (kind === 'off_spin') {
    spinTurn = -0.44 * releaseQuality * stadium.spinFactor;
    label = 'Off-Break';
    color = '#38BDF8';
  } else if (kind === 'leg_spin') {
    spinTurn = 0.46 * releaseQuality * stadium.spinFactor;
    label = 'Leg-Break';
    color = '#38BDF8';
  } else if (kind === 'googly') {
    spinTurn = -0.50 * releaseQuality * stadium.spinFactor;
    label = 'Googly';
    color = '#A855F7';
  }

  const isWide = Math.abs(bounceX) > 0.72 || (releaseQuality < 0.25 && Math.abs(bounceX) > 0.56);
  const isNoBall = !isWide && releaseQuality < 0.17;
  const endX = computeDeliveryEndX({ bounceX, swingAmount, spinTurn });
  const targetHitStumps = doesTrajectoryHitStumps(kind, isWide, endX, bounceZ, bounceMult);

  return {
    kind,
    label: isNoBall ? `${label} (No-Ball)` : label,
    style,
    side,
    speedKph,
    bounceX,
    bounceZ,
    lineBand: classifyLine(bounceX),
    lengthBand: classifyLength(bounceZ),
    swingAmount,
    spinTurn,
    bounceMult,
    color: isNoBall ? '#F43F5E' : color,
    isWide,
    isNoBall,
    targetHitStumps,
  };
}

/**
 * Single authoritative normalized lateral coordinate (RHB space) where the ball crosses
 * the striker's stumps. Shared across generation, wicket collision, and 3D ball flight.
 */
export function computeDeliveryEndX(
  delivery: Pick<DeliverySpec, 'bounceX' | 'swingAmount' | 'spinTurn'>
): number {
  return (
    delivery.bounceX +
    delivery.swingAmount * BALL_SWING_LATERAL_FACTOR +
    delivery.spinTurn * BALL_SPIN_LATERAL_FACTOR
  );
}

function lineRelativeToHandedness(x: number, handedness: Handedness): number {
  return handedness === 'RHB' ? x : -x;
}

/**
 * Checks whether a delivery's physical trajectory legally hits the stumps:
 * - Never a wide or a high-bouncing short bouncer flying over the bails.
 * - Lateral finish at the popping crease must genuinely intersect stump width.
 */
export function doesTrajectoryHitStumps(
  kind: DeliveryKind,
  isWide: boolean,
  endX: number,
  bounceZ: number,
  bounceMult: number
): boolean {
  if (isWide) return false;
  if (kind === 'bouncer') return false;
  if (bounceZ < 0.52) return false;
  // Steeply bouncing short-of-length balls clear the top of the stumps
  if (bounceZ < 0.58 && bounceMult > 1.24) return false;
  return Math.abs(endX) <= 0.16;
}

/**
 * Authoritative physical ball-to-stump collision check shared across No-Shot, Miss, and LBW paths.
 * Verifies the actual computed lateral and vertical delivery trajectory rather than trusting a cached flag alone.
 */
export function doesBallPhysicallyHitStumps(delivery: DeliverySpec): boolean {
  if (delivery.isWide || delivery.isNoBall) return false;
  const endX = computeDeliveryEndX(delivery);
  return doesTrajectoryHitStumps(
    delivery.kind,
    Boolean(delivery.isWide),
    endX,
    delivery.bounceZ,
    delivery.bounceMult
  );
}

/**
 * Checks strict LBW conditions on a missed delivery:
 * - Never a bouncer or short ball going over stumps.
 * - Never pitching outside leg stump (relative to handedness).
 * - Must be projecting onto the stumps and beating the batter on line/pace.
 */
export function isValidLbw(
  delivery: DeliverySpec,
  effectiveX: number,
  contactReason: 'clean' | 'early_contact' | 'late_contact' | 'early_edge' | 'late_edge' | 'wrong_line' | 'too_early' | 'past_contact'
): boolean {
  if (!doesBallPhysicallyHitStumps(delivery)) return false;
  if (delivery.kind === 'bouncer' || delivery.bounceZ < 0.58) return false;
  // Pitched outside leg stump -> never LBW
  if (effectiveX < -0.26) return false;
  // Cannot be LBW on an early air swing before the ball arrives
  if (contactReason !== 'past_contact' && contactReason !== 'wrong_line') return false;
  // Impact line & height consistent with hitting middle/off/leg stumps
  return Math.abs(effectiveX) <= 0.14 && delivery.bounceZ >= 0.68 && delivery.bounceZ <= 0.84;
}

const FOUR_LINES = [
  'Pierces the infield gap and races to the rope!',
  'Timed off the sweet spot — crisp boundary!',
  'Classic stroke through the carpet for four!',
  'No fielder even moved. Pure timing!',
];

const SIX_LINES = [
  'Launched deep into the stands — massive six!',
  'Middle of the willow! Clears the rope with ease!',
  'What a strike! Into the upper tier!',
  'High, handsome, and way over the boundary!',
];

const DOT_LINES = [
  'Straight to the fielder. No run taken.',
  'Solid defense on the front foot.',
  'Tight bowling, dot ball builds pressure.',
  'Collected cleanly inside the ring.',
];

const WICKET_BOWLED_LINES = [
  'Timber! Sends the off stump cartwheeling!',
  'Right through the gate! Clean bowled!',
  'Unplayable delivery rattles the woodwork!',
];

const WICKET_CAUGHT_LINES = [
  'Slices high in the air — safely held in the deep!',
  'Mistimed the loft and finds the fielder!',
  'Caught! Great awareness under the high ball!',
];

export interface ShotEvaluationTimingOptions {
  /** Signed ms offset relative to predicted contact (negative = early, positive = late). */
  timingOffsetMs?: number;
  flightDurationSec?: number;
  /** Optional normalized delivery progress [0..1.25] so no-shot cannot dismiss before stump arrival. */
  flightProgress?: number;
  shotClass?: ShotIntentClass;
}

export function evaluateShot(
  delivery: DeliverySpec,
  shotZone: ShotZone | null,
  timingDelta: number, // -1 (very early) .. 0 (perfect) .. +1 (very late)
  lofted: boolean,
  stadiumId: StadiumId,
  handedness: Handedness,
  difficulty: Difficulty,
  fieldPreset: FieldPresetId,
  powerScale = 1.0,
  timingOptions?: ShotEvaluationTimingOptions
): ShotOutcome {
  const outcome = evaluateShotCore(
    delivery,
    shotZone,
    timingDelta,
    lofted,
    stadiumId,
    handedness,
    difficulty,
    fieldPreset,
    powerScale,
    timingOptions
  );

  // Enforce authentic No-Ball cricket laws: cannot be Bowled/LBW/Caught off a No-Ball, +1 extra run added
  if (delivery.isNoBall) {
    return {
      ...outcome,
      runs: outcome.runs + 1,
      isWide: false,
      isNoBall: true,
      dismissal: null,
      commentary:
        outcome.dismissal !== null
          ? `No-Ball! Batter survives ${outcome.dismissal.toLowerCase()} — +1 extra!`
          : `No-Ball! ${outcome.runs > 0 ? `+${outcome.runs} off bat + 1 extra!` : '+1 extra run!'}`,
    };
  }

  return outcome;
}

function evaluateShotCore(
  delivery: DeliverySpec,
  shotZone: ShotZone | null,
  timingDelta: number,
  lofted: boolean,
  stadiumId: StadiumId,
  handedness: Handedness,
  difficulty: Difficulty,
  fieldPreset: FieldPresetId,
  powerScale = 1.0,
  timingOptions?: ShotEvaluationTimingOptions
): ShotOutcome {
  const stadium = getStadium(stadiumId);
  const endX = computeDeliveryEndX(delivery);
  const effectiveX = lineRelativeToHandedness(endX, handedness);
  const mirrorSign = handedness === 'RHB' ? 1 : -1;

  // Player left the ball / didn't swing
  if (shotZone === null) {
    if (delivery.isWide) {
      return {
        runs: 1,
        isFour: false,
        isSix: false,
        isWide: true,
        dismissal: null,
        shotZone: null,
        shotLabel: 'Leave',
        lofted: false,
        timing: 'MISSED',
        timingDelta: 0,
        exitSpeedKph: 0,
        distanceM: 0,
        radarAngle: 0,
        radarDistFrac: 0.12,
        loftHeight: 0,
        outcomeReason: 'wide_left_not_out',
        commentary: 'Wide called! Extra run added to the total.',
        ballLabel: delivery.label,
        timingClass: 'MISSED',
        contactResult: 'MISS',
      };
    }

    const ballReachedStumps =
      typeof timingOptions?.flightProgress !== 'number' ||
      timingOptions.flightProgress >= STUMP_ARRIVAL_PROG;
    const physicallyHitsStumps = ballReachedStumps && doesBallPhysicallyHitStumps(delivery);

    if (physicallyHitsStumps) {
      return {
        runs: 0,
        isFour: false,
        isSix: false,
        isWide: false,
        dismissal: 'BOWLED',
        shotZone: null,
        shotLabel: 'No Shot',
        lofted: false,
        timing: 'MISSED',
        timingDelta: 1,
        exitSpeedKph: 0,
        distanceM: 0,
        radarAngle: 0,
        radarDistFrac: 0.05,
        loftHeight: 0,
        outcomeReason: 'bowled_ball_hit_stumps',
        commentary: pick(WICKET_BOWLED_LINES),
        ballLabel: delivery.label,
        timingClass: 'MISSED',
        contactResult: 'MISS',
      };
    }

    return {
      runs: 0,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal: null,
      shotZone: null,
      shotLabel: 'Leave',
      lofted: false,
      timing: 'MISSED',
      timingDelta: 0,
      exitSpeedKph: 0,
      distanceM: 0,
      radarAngle: 0,
      radarDistFrac: 0.08,
      loftHeight: 0,
      outcomeReason: 'left_outside_stumps_not_out',
      commentary: 'Left alone safely outside the stumps.',
      ballLabel: delivery.label,
      timingClass: 'MISSED',
      contactResult: 'MISS',
    };
  }

  const shot = getShotDef(shotZone);
  const resolvedIntent: ShotIntentClass =
    timingOptions?.shotClass ??
    (!lofted && powerScale <= 0.72
      ? 'defensive'
      : lofted
        ? 'lofted'
        : shotZone === 'back_off'
          ? 'cut'
          : shotZone === 'back_leg'
            ? 'pull'
            : shotZone === 'front_off'
              ? powerScale >= 1.05
                ? 'power_drive'
                : 'off_drive'
              : shotZone === 'front_leg'
                ? 'leg_flick'
                : powerScale >= 1.04
                  ? 'power_drive'
                  : 'straight_drive');
  const resolvedLabel = resolveIntentLabel(shot.label, resolvedIntent, lofted);

  const flightDurationSec = timingOptions?.flightDurationSec ?? 0.72;
  const derivedOffsetMs =
    typeof timingOptions?.timingOffsetMs === 'number'
      ? timingOptions.timingOffsetMs
      : timingDelta * clamp(flightDurationSec * 460, 250, 560);

  const timingEval = classifySwingTiming(
    derivedOffsetMs,
    difficulty,
    flightDurationSec,
    delivery.style
  );
  const contactEval = evaluateBallContact(
    delivery,
    shotZone,
    derivedOffsetMs,
    handedness,
    difficulty,
    flightDurationSec
  );

  const effectiveDelta =
    typeof timingOptions?.timingOffsetMs === 'number'
      ? timingEval.normalizedDelta
      : timingDelta;
  const zoneScore = contactEval.zoneScore;
  const timingClass: TimingClass = timingEval.timingClass;
  const contactResult: ContactResult = contactEval.contactResult;
  const roundedOffsetMs = Math.round(derivedOffsetMs);

  const withContactMeta = (res: ShotOutcome): ShotOutcome => ({
    ...res,
    intentClass: resolvedIntent,
    timingDelta: effectiveDelta,
    timingClass,
    contactResult,
    contactReason: contactEval.reason,
    collisionDistance: contactEval.collisionDistance,
    timingOffsetMs: roundedOffsetMs,
  });

  // Genuine miss only when the ball is physically unreachable (far too early, past contact, or far off line)
  if (contactResult === 'MISS') {
    if (delivery.isWide) {
      return withContactMeta({
        runs: 1,
        isFour: false,
        isSix: false,
        isWide: true,
        dismissal: null,
        shotZone,
        shotLabel: resolvedLabel,
        lofted,
        timing: 'MISSED',
        timingDelta: effectiveDelta,
        exitSpeedKph: 0,
        distanceM: 0,
        radarAngle: shot.baseAngle * mirrorSign,
        radarDistFrac: 0.12,
        loftHeight: 0,
        outcomeReason: 'wide_missed_not_out',
        commentary: 'Swing and a miss, but the umpire stretches wide!',
        ballLabel: delivery.label,
      });
    }

    // Timing miss does NOT automatically equal OUT.
    // A wicket only falls if the ball legally hits the central stump plane (or plumb LBW)
    // once the delivery physically arrives at the wickets (never on a pre-arrival air swipe).
    const physicallyHitsStumps = doesBallPhysicallyHitStumps(delivery);
    const lbwOut = physicallyHitsStumps && isValidLbw(delivery, effectiveX, contactEval.reason);
    const bowledOut = physicallyHitsStumps && !lbwOut;
    const dismissal: ShotOutcome['dismissal'] = lbwOut
      ? 'LBW'
      : bowledOut
        ? 'BOWLED'
        : null;
    const outcomeReason =
      dismissal === 'LBW'
        ? 'lbw_plumb_in_front'
        : dismissal === 'BOWLED'
          ? 'bowled_ball_hit_stumps'
          : contactEval.reason === 'too_early'
            ? 'missed_too_early_not_out'
            : contactEval.reason === 'past_contact'
              ? 'missed_past_contact_not_out'
              : 'missed_wrong_line_not_out';
    const missCommentary =
      dismissal === 'LBW'
        ? 'Plumb in front! Umpire raises the finger — LBW!'
        : dismissal === 'BOWLED'
          ? pick(WICKET_BOWLED_LINES)
          : contactEval.reason === 'wrong_line'
            ? `Wrong line against the ${delivery.label.toLowerCase()} — beaten safely!`
            : contactEval.reason === 'too_early'
              ? 'Swung early — ball passes safely past the bat!'
              : delivery.kind === 'bouncer'
                ? 'Ducking under the bouncer — sails safely over the stumps!'
                : 'Swing and a miss — ball beats the outside edge, not out!';
    return withContactMeta({
      runs: 0,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal,
      shotZone,
      shotLabel: resolvedLabel,
      lofted,
      timing: contactEval.reason === 'wrong_line' ? 'WRONG SHOT' : 'MISSED',
      timingDelta: effectiveDelta,
      exitSpeedKph: 0,
      launchAngleDeg: 0,
      distanceM: 0,
      radarAngle: shot.baseAngle * mirrorSign,
      radarDistFrac: 0.05,
      loftHeight: 0,
      outcomeReason,
      commentary: missCommentary,
      ballLabel: delivery.label,
    });
  }

  // Every HIT or EDGE preserves its honest timing classification (EARLY / PERFECT / LATE)
  const isEdge = contactResult === 'EDGE';
  const timing: TimingRating =
    timingClass === 'PERFECT'
      ? 'PERFECT'
      : timingEval.severity === 'slight'
        ? timingClass === 'EARLY'
          ? 'EARLY'
          : 'LATE'
        : timingClass === 'EARLY'
          ? 'VERY EARLY'
          : 'VERY LATE';

  // Physical quality score combining timing, spatial fit, contact type, and continuous swing power
  const timingScore =
    timingClass === 'PERFECT'
      ? 1.0
      : timingEval.severity === 'slight'
        ? 0.78
        : timingEval.severity === 'moderate'
          ? 0.54
          : 0.36;
  const clampedPower = clamp(powerScale, 0.44, 1.32);
  const contactPenalty = isEdge ? 0.64 : 1.0;
  const powerQualityFactor = clamp(0.64 + clampedPower * 0.38, 0.70, 1.16);
  const quality = clamp(
    (timingScore * 0.70 + clamp(zoneScore, 0.25, 1) * 0.30) *
      contactPenalty *
      powerQualityFactor,
    0.26,
    1.0
  );

  // Direction shifts coherently from early/late contact timing (early pulls leg-side, late pushes off-side)
  const timingAngleShift = effectiveDelta * 26 * (shot.side === 'LEG' ? -1 : 1);
  const rawAngle = clamp(shot.baseAngle + timingAngleShift + rand(-5, 5), -150, 150);
  const radarAngle = rawAngle * mirrorSign;

  // Check actual fielder positions in the active field preset
  const fielders = FIELD_PRESETS[fieldPreset].fielders;
  let nearestFielder = fielders[0];
  let minAngularDiff = 999;
  for (const f of fielders) {
    const fAngle = f.angle * mirrorSign;
    let diff = Math.abs(radarAngle - fAngle);
    if (diff > 180) diff = 360 - diff;
    if (diff < minAngularDiff) {
      minAngularDiff = diff;
      nearestFielder = f;
    }
  }

  // Slow controlled defensive push -> soft block inside ring or calm gap single
  if (!lofted && (resolvedIntent === 'defensive' || clampedPower <= 0.72)) {
    const pushRuns = minAngularDiff > 20 && (!isEdge || minAngularDiff > 28) ? 1 : 0;
    const blockAngle = shot.baseAngle * 0.45 * mirrorSign;
    return withContactMeta({
      runs: pushRuns,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal: null,
      shotZone,
      shotLabel: resolveIntentLabel(shot.label, 'defensive', false),
      lofted: false,
      timing,
      timingDelta: effectiveDelta,
      exitSpeedKph: Math.round(48 + clampedPower * 36 + quality * 14),
      launchAngleDeg: pushRuns > 0 ? 4 : 2,
      distanceM: pushRuns > 0 ? 24 : 9,
      radarAngle: blockAngle,
      radarDistFrac: pushRuns > 0 ? 0.36 : 0.16,
      loftHeight: 0.05,
      outcomeReason: pushRuns > 0 ? 'defensive_gap_single' : 'defensive_block_dot',
      commentary: isEdge
        ? timingClass === 'EARLY'
          ? 'Leading edge off the defensive push — drops harmlessly.'
          : 'Thick outside edge defending late — rolls away safely.'
        : pushRuns > 0
          ? 'Soft hands! Tucked into the gap for a calm single.'
          : 'Solid defensive block right under the eyes.',
      ballLabel: delivery.label,
    });
  }

  // Continuous exit velocity & projected distance driven directly by swing power + quality + stadium pace
  const powerBoost = clamp(0.62 + clampedPower * 0.42, 0.72, 1.20);
  const exitSpeed = Math.round(
    (66 + quality * 64 * stadium.outfieldSpeed) *
      shot.powerMult *
      powerBoost *
      (isEdge ? 0.78 : 1.0)
  );
  const projectedDistM = Math.round(
    (16 + quality * 54 * stadium.outfieldSpeed) *
      shot.powerMult *
      clamp(0.76 + (clampedPower - 0.85) * 0.55, 0.76, 1.18) *
      (isEdge ? 0.64 : 1.0)
  );

  if (lofted) {
    const launchAngleDeg = Math.round(
      clamp(
        (resolvedIntent === 'hook' || resolvedIntent === 'cut' ? 25 : 29) +
          (timingClass === 'PERFECT' ? 2 : timingClass === 'EARLY' ? 5 : -4) -
          (1 - quality) * 8,
        14,
        44
      )
    );
    const dist = Math.round(
      (26 + quality * 62 * stadium.outfieldSpeed) *
        shot.powerMult *
        clamp(0.76 + (clampedPower - 0.85) * 0.58, 0.76, 1.22) *
        (isEdge ? 0.60 : 0.98)
    );

    // Achievable SIX on well-executed lofted attacking shots (not guaranteed on weak/extreme mistimes)
    const cleanSix =
      !isEdge &&
      dist >= 68 &&
      ((quality >= 0.70 && timing !== 'VERY EARLY' && timing !== 'VERY LATE') ||
        (quality >= 0.62 && clampedPower >= 1.06 && minAngularDiff >= 15));
    if (cleanSix) {
      return withContactMeta({
        runs: 6,
        isFour: false,
        isSix: true,
        isWide: false,
        dismissal: null,
        shotZone,
        shotLabel: resolvedLabel,
        lofted: true,
        timing,
        timingDelta: effectiveDelta,
        exitSpeedKph: Math.max(124, exitSpeed + 14),
        launchAngleDeg,
        distanceM: Math.max(71, dist),
        radarAngle,
        radarDistFrac: 1.09,
        loftHeight: clamp((launchAngleDeg - 10) / 34, 0.55, 1.0),
        outcomeReason: 'cleared_boundary_six',
        commentary: `${pick(SIX_LINES)} (${Math.max(71, dist)}m)`,
        ballLabel: delivery.label,
      });
    }

    // Valid catch ONLY when landing near an actual fielder inside catchable range
    const fielderCanReach = minAngularDiff <= 18 && dist >= 26 && dist <= 70;
    const catchChance = fielderCanReach
      ? timing === 'PERFECT'
        ? 0.06
        : isEdge
          ? 0.44
          : timingEval.severity === 'slight'
            ? 0.24
            : 0.45
      : 0;

    if (catchChance > 0 && Math.random() < catchChance) {
      return withContactMeta({
        runs: 0,
        isFour: false,
        isSix: false,
        isWide: false,
        dismissal: 'CAUGHT',
        shotZone,
        shotLabel: resolvedLabel,
        lofted: true,
        timing,
        timingDelta: effectiveDelta,
        exitSpeedKph: exitSpeed,
        launchAngleDeg,
        distanceM: dist,
        radarAngle,
        radarDistFrac: clamp(dist / 70, 0.45, 0.92),
        loftHeight: clamp((launchAngleDeg - 10) / 34, 0.48, 0.92),
        caughtBy: nearestFielder.name,
        outcomeReason: 'caught_by_fielder',
        commentary: isEdge
          ? `Top edge ${timingClass === 'EARLY' ? 'swung early' : 'swung late'}... ${nearestFielder.name} takes it cleanly!`
          : `In the air... ${nearestFielder.name} settles underneath and takes it!`,
        ballLabel: delivery.label,
      });
    }

    if (quality >= 0.50 && !isEdge) {
      const isFour = minAngularDiff > 14 || dist >= 62;
      return withContactMeta({
        runs: isFour ? 4 : 2,
        isFour,
        isSix: false,
        isWide: false,
        dismissal: null,
        shotZone,
        shotLabel: resolvedLabel,
        lofted: true,
        timing,
        timingDelta: effectiveDelta,
        exitSpeedKph: exitSpeed,
        launchAngleDeg: clamp(launchAngleDeg - 4, 12, 34),
        distanceM: isFour ? Math.max(64, dist) : Math.max(38, dist),
        radarAngle,
        radarDistFrac: isFour ? 1.0 : 0.74,
        loftHeight: 0.66,
        outcomeReason: isFour ? 'lofted_gap_four' : 'lofted_gap_two',
        commentary: isFour
          ? 'Clears the inner ring and bounces over the rope for four!'
          : 'Drops safely in the outfield gap — they hustle back for two.',
        ballLabel: delivery.label,
      });
    }

    const loftRuns = minAngularDiff < 12 && exitSpeed < 68 ? 0 : 1;
    return withContactMeta({
      runs: loftRuns,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal: null,
      shotZone,
      shotLabel: resolvedLabel,
      lofted: true,
      timing,
      timingDelta: effectiveDelta,
      exitSpeedKph: exitSpeed,
      launchAngleDeg: clamp(launchAngleDeg + 6, 18, 46),
      distanceM: dist,
      radarAngle,
      radarDistFrac: clamp(dist / 72, 0.24, 0.56),
      loftHeight: 0.45,
      outcomeReason: loftRuns > 0 ? 'lofted_mishit_safe_single' : 'lofted_mishit_dot',
      commentary: isEdge
        ? timingClass === 'EARLY'
          ? 'Mistimed early loft off the toe — lands short for a single.'
          : 'Sliced late off the edge — drops in safely for a single.'
        : loftRuns > 0
          ? 'Lofted off the toe of the bat — lands safely for a single.'
          : 'Mistimed pop-up drops harmlessly near the fielder.',
      ballLabel: delivery.label,
    });
  }

  // Grounded shots: deliberate power, gap placement, and timing can pierce the infield for FOUR!
  const groundLaunchAngleDeg = Math.round(
    clamp(3 + clampedPower * 4.5 - (timingClass === 'PERFECT' ? 0.5 : 0), 2, 11)
  );
  const canPierceForFour =
    !isEdge &&
    zoneScore >= 0.36 &&
    ((timingClass === 'PERFECT' && (minAngularDiff >= 13 || quality >= 0.80)) ||
      (timingEval.severity === 'slight' &&
        clampedPower >= 0.98 &&
        (minAngularDiff >= 17 || projectedDistM >= 64 || exitSpeed >= 134)));

  if (canPierceForFour) {
    let fourAngle = radarAngle;
    if (minAngularDiff < 18) {
      const fAng = nearestFielder.angle * mirrorSign;
      const pushDir = radarAngle >= fAng ? 1 : -1;
      fourAngle = clamp(fAng + pushDir * 21, -148, 148);
    }
    return withContactMeta({
      runs: 4,
      isFour: true,
      isSix: false,
      isWide: false,
      dismissal: null,
      shotZone,
      shotLabel: resolvedLabel,
      lofted: false,
      timing,
      timingDelta: effectiveDelta,
      exitSpeedKph: exitSpeed,
      launchAngleDeg: groundLaunchAngleDeg,
      distanceM: Math.max(64, projectedDistM),
      radarAngle: fourAngle,
      radarDistFrac: 1.02,
      loftHeight: 0.12,
      outcomeReason: 'pierced_gap_four',
      commentary: pick(FOUR_LINES),
      ballLabel: delivery.label,
    });
  }

  if (timing === 'PERFECT' && !isEdge && zoneScore >= 0.38) {
    const stopRuns = projectedDistM >= 54 ? 3 : 2;
    return withContactMeta({
      runs: stopRuns,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal: null,
      shotZone,
      shotLabel: resolvedLabel,
      lofted: false,
      timing,
      timingDelta: effectiveDelta,
      exitSpeedKph: exitSpeed,
      launchAngleDeg: groundLaunchAngleDeg,
      distanceM: Math.max(46, projectedDistM),
      radarAngle,
      radarDistFrac: stopRuns === 3 ? 0.88 : 0.78,
      loftHeight: 0.10,
      outcomeReason: 'deep_field_stop',
      commentary: `Crisp ${resolvedLabel.toLowerCase()} cut off near the rope by ${nearestFielder.name} — ${stopRuns} taken!`,
      ballLabel: delivery.label,
    });
  }

  // Clean bat-on-ball HIT with early or late timing (realistic mistimed shot, NOT automatic dot ball)
  if (!isEdge) {
    if (minAngularDiff >= 24 && projectedDistM >= 36) {
      const runs = projectedDistM >= 54 ? 3 : 2;
      return withContactMeta({
        runs,
        isFour: false,
        isSix: false,
        isWide: false,
        dismissal: null,
        shotZone,
        shotLabel: resolvedLabel,
        lofted: false,
        timing,
        timingDelta: effectiveDelta,
        exitSpeedKph: exitSpeed,
        launchAngleDeg: groundLaunchAngleDeg,
        distanceM: projectedDistM,
        radarAngle,
        radarDistFrac: runs === 3 ? 0.82 : 0.66,
        loftHeight: 0.09,
        outcomeReason: timingClass === 'EARLY' ? 'early_hit_gap_multi' : 'late_hit_gap_multi',
        commentary: `Placed ${timingClass === 'EARLY' ? 'early' : 'late'} into the gap past ${nearestFielder.name} for ${runs}.`,
        ballLabel: delivery.label,
      });
    }
    if (minAngularDiff >= 12 || projectedDistM >= 25) {
      return withContactMeta({
        runs: 1,
        isFour: false,
        isSix: false,
        isWide: false,
        dismissal: null,
        shotZone,
        shotLabel: resolvedLabel,
        lofted: false,
        timing,
        timingDelta: effectiveDelta,
        exitSpeedKph: exitSpeed,
        launchAngleDeg: groundLaunchAngleDeg,
        distanceM: Math.max(22, projectedDistM),
        radarAngle,
        radarDistFrac: 0.48,
        loftHeight: 0.08,
        outcomeReason: timingClass === 'EARLY' ? 'early_hit_single' : 'late_hit_single',
        commentary: `Worked ${timingClass === 'EARLY' ? 'early' : 'late'} into space past ${nearestFielder.name} for a single.`,
        ballLabel: delivery.label,
      });
    }
    return withContactMeta({
      runs: 0,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal: null,
      shotZone,
      shotLabel: resolvedLabel,
      lofted: false,
      timing,
      timingDelta: effectiveDelta,
      exitSpeedKph: exitSpeed,
      launchAngleDeg: groundLaunchAngleDeg,
      distanceM: Math.max(12, Math.min(26, projectedDistM)),
      radarAngle,
      radarDistFrac: 0.28,
      loftHeight: 0.07,
      outcomeReason: 'hit_straight_to_fielder_dot',
      commentary: `Mistimed ${timingClass.toLowerCase()} ${resolvedLabel.toLowerCase()} straight to ${nearestFielder.name}. Dot ball.`,
      ballLabel: delivery.label,
    });
  }

  // Grounded / deflected EDGE: physically consistent angle, catch ONLY if a real Slip/close fielder covers it
  const severityJitter = timingEval.severity === 'extreme' ? 14 : 6;
  const lateEdgeAngle =
    shot.side === 'LEG'
      ? clamp((-116 - Math.random() * severityJitter) * mirrorSign, -146, 146)
      : shot.side === 'OFF'
        ? clamp((118 + Math.random() * severityJitter) * mirrorSign, -146, 146)
        : clamp(radarAngle + (rawAngle >= 0 ? 34 : -34) * mirrorSign, -142, 142);

  const edgeAngle = timingClass === 'LATE' ? lateEdgeAngle : radarAngle;
  const cordonFielders = fielders.filter(
    (f) => f.name === 'Slip' || f.name === 'Gully'
  );
  let slipFielder = cordonFielders[0];
  let slipAngleDiff = 999;
  for (const cf of cordonFielders) {
    const d = angleDiffDeg(edgeAngle, cf.angle * mirrorSign);
    if (d < slipAngleDiff) {
      slipAngleDiff = d;
      slipFielder = cf;
    }
  }
  const edgeTowardSlip =
    slipFielder !== undefined &&
    shot.side === 'OFF' &&
    timingClass === 'LATE' &&
    slipAngleDiff <= 22;

  if (edgeTowardSlip && slipFielder && Math.random() < 0.22) {
    return withContactMeta({
      runs: 0,
      isFour: false,
      isSix: false,
      isWide: false,
      dismissal: 'CAUGHT',
      shotZone,
      shotLabel: `${shot.label} · Edge`,
      lofted: false,
      timing,
      timingDelta: effectiveDelta,
      exitSpeedKph: Math.max(58, exitSpeed),
      distanceM: 12,
      radarAngle: slipFielder.angle * mirrorSign,
      radarDistFrac: 0.34,
      loftHeight: 0.24,
      caughtBy: slipFielder.name,
      outcomeReason: 'edge_caught_slip',
      commentary: `Edged behind off a late swing! ${slipFielder.name} snaps it up!`,
      ballLabel: delivery.label,
    });
  }

  let nearestEdgeFielder = fielders[0];
  let minEdgeFielderDiff = 999;
  for (const f of fielders) {
    let diff = Math.abs(edgeAngle - f.angle * mirrorSign);
    if (diff > 180) diff = 360 - diff;
    if (diff < minEdgeFielderDiff) {
      minEdgeFielderDiff = diff;
      nearestEdgeFielder = f;
    }
  }
  const edgeFielderIsDeep = nearestEdgeFielder.dist >= 0.56;
  const edgeRuns =
    minEdgeFielderDiff >= 24 && exitSpeed >= 78
      ? 2
      : minEdgeFielderDiff >= 16 || (edgeFielderIsDeep && exitSpeed >= 54)
        ? 1
        : 0;
  return withContactMeta({
    runs: edgeRuns,
    isFour: false,
    isSix: false,
    isWide: false,
    dismissal: null,
    shotZone,
    shotLabel: `${shot.label} · Edge`,
    lofted: false,
    timing,
    timingDelta: effectiveDelta,
    exitSpeedKph: Math.max(48, exitSpeed),
    distanceM: edgeRuns === 2 ? Math.max(38, projectedDistM) : edgeRuns === 1 ? Math.max(24, projectedDistM) : Math.max(9, Math.min(18, projectedDistM)),
    radarAngle: edgeAngle,
    radarDistFrac: edgeRuns === 2 ? 0.64 : edgeRuns === 1 ? 0.48 : 0.20,
    loftHeight: 0.16,
    outcomeReason: edgeRuns >= 2 ? 'edge_gap_two' : edgeRuns === 1 ? 'edge_gap_single' : 'weak_edge_dot',
    commentary:
      timingClass === 'EARLY'
        ? edgeRuns >= 2
          ? 'Leading edge off an early swing — runs away into the deep for two!'
          : edgeRuns > 0
            ? 'Leading edge off an early swing — squirts away for a single.'
            : 'Played early off the toe of the bat — dies short of the fielder.'
        : edgeRuns >= 2
          ? shot.side === 'LEG'
            ? 'Deflected late fine past square — they hustle back for two!'
            : 'Late thick edge flies past the cordon to the deep — two runs!'
          : edgeRuns > 0
            ? shot.side === 'LEG'
              ? 'Glanced late off the pads/bat toward fine leg for a cheeky single.'
              : 'Late thick edge squeezed past the cordon for a cheeky single.'
            : 'Inside edge from a late swing — rolls safely near the pitch.',
    ballLabel: delivery.label,
  });
}

export function simulateBotShot(
  delivery: DeliverySpec,
  releaseQuality: number,
  stadiumId: StadiumId,
  difficulty: Difficulty,
  fieldPreset: FieldPresetId,
  handedness: Handedness = 'RHB'
): ShotOutcome {
  if (delivery.isWide) {
    return evaluateShot(delivery, null, 0, false, stadiumId, handedness, difficulty, fieldPreset);
  }

  // AI batter reads the delivery relative to their own stance (RHB/LHB) and chooses matching zone
  const effectiveLine = classifyLine(lineRelativeToHandedness(delivery.bounceX, handedness));
  let foot: 'FRONT' | 'BACK' = delivery.lengthBand === 'short' ? 'BACK' : 'FRONT';
  let side: 'OFF' | 'MIDDLE' | 'LEG' =
    effectiveLine === 'outside_off' || effectiveLine === 'wide_off'
      ? 'OFF'
      : effectiveLine === 'leg_stump' || effectiveLine === 'down_leg'
        ? 'LEG'
        : 'MIDDLE';

  // Good bowling quality tricks the AI batter into mistakes
  const mistakeChance = clamp(releaseQuality * 0.42 + (delivery.targetHitStumps ? 0.12 : 0), 0.12, 0.55);
  if (Math.random() < mistakeChance) {
    foot = foot === 'FRONT' ? 'BACK' : 'FRONT';
  }

  const shotZone = `${foot.toLowerCase()}_${side.toLowerCase()}` as ShotZone;
  const diffSkill = difficulty === 'legend' ? 0.72 : difficulty === 'pro' ? 0.58 : 0.45;
  const spread = (1 - diffSkill) * 0.45 + releaseQuality * 0.34;
  const timingDelta = clamp((Math.random() * 2 - 1) * spread, -0.92, 0.92);
  const lofted = releaseQuality < 0.55 && Math.random() < 0.42;

  return evaluateShot(delivery, shotZone, timingDelta, lofted, stadiumId, handedness, difficulty, fieldPreset);
}
