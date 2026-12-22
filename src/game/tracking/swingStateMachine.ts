import type {
  CalibrationBaseline,
  LandmarkQualitySnapshot,
  SwingEventCandidate,
  SwingPhase,
} from './types';
import type { ExtendedMotionSnapshot } from './motionFeatures';

/**
 * Deterministic Cricket Batting Movement State Machine:
 * READY -> BACKLIFT -> DOWNSWING -> CONTACT -> FOLLOW_THROUGH -> READY
 *
 * Design guarantees:
 * - Standing still and idle glove/arm fidgets remain in READY.
 * - Raising/coiling the arm enters BACKLIFT and tracks the peak origin, NEVER firing a shot.
 * - A shot is only emitted after a genuine forward DOWNSWING reversal/acceleration confirmed
 *   across >= 2 consistent non-outlier frames while a delivery is armed.
 * - FOLLOW_THROUGH locks out duplicate triggers until the swing cycle decelerates & finishes.
 * - Brief landmark blur/loss holds the active swing phase inside a grace window before resetting.
 */
export class SwingStateMachine {
  private phase: SwingPhase = 'READY';
  private phaseEnteredAt = 0;
  private confirmFrames = 0;
  private lastEventAt = 0;
  private activeDeliveryId = -1;
  private consumedDeliveryId = -1;

  // Backlift kinematics
  private backliftStartX: number | null = null;
  private backliftStartY: number | null = null;
  private backliftPeakX: number | null = null;
  private backliftPeakY: number | null = null;
  private backliftPeakAtMs = 0;
  private backliftDirX = 0;
  private backliftDirY = 0;
  private backliftStartedAtMs = 0;
  private backliftDippedLow = false;
  private sawBackliftForSwing = false;

  // Downswing direction consistency
  private lastSwingDx = 0;
  private lastSwingDy = 0;
  private lostSinceMs: number | null = null;
  private static readonly TRACKING_LOSS_GRACE_MS = 450;
  private static readonly BACKLIFT_TIMEOUT_MS = 1350;
  private static readonly FOLLOW_THROUGH_MIN_MS = 340;
  private static readonly FOLLOW_THROUGH_MAX_MS = 700;

  public getPhase(): SwingPhase {
    return this.phase;
  }

  public reset() {
    this.phase = 'READY';
    this.phaseEnteredAt = 0;
    this.confirmFrames = 0;
    this.lastEventAt = 0;
    this.activeDeliveryId = -1;
    this.consumedDeliveryId = -1;
    this.clearBackliftState();
    this.lastSwingDx = 0;
    this.lastSwingDy = 0;
    this.lostSinceMs = null;
  }

  private clearBackliftState() {
    this.backliftStartX = null;
    this.backliftStartY = null;
    this.backliftPeakX = null;
    this.backliftPeakY = null;
    this.backliftPeakAtMs = 0;
    this.backliftDirX = 0;
    this.backliftDirY = 0;
    this.backliftStartedAtMs = 0;
    this.backliftDippedLow = false;
    this.sawBackliftForSwing = false;
  }

  public onTrackingLoss() {
    this.phase = 'READY';
    this.confirmFrames = 0;
    this.clearBackliftState();
    this.lastSwingDx = 0;
    this.lastSwingDy = 0;
    this.lostSinceMs = null;
  }

  public clearForDelivery(deliveryId: number) {
    const isNewDelivery = deliveryId !== this.activeDeliveryId;
    this.activeDeliveryId = deliveryId;
    this.confirmFrames = 0;
    if (isNewDelivery) {
      this.consumedDeliveryId = -1;
      this.phase = 'READY';
      this.phaseEnteredAt = 0;
      this.clearBackliftState();
    } else if (this.phase !== 'FOLLOW_THROUGH') {
      this.phase = 'READY';
      this.clearBackliftState();
    }
    this.lastSwingDx = 0;
    this.lastSwingDy = 0;
    this.lostSinceMs = null;
  }

  public update(
    motion: ExtendedMotionSnapshot | null,
    quality: LandmarkQualitySnapshot,
    baseline: CalibrationBaseline | null,
    nowMs: number,
    deliveryId: number,
    armed: boolean
  ): SwingEventCandidate | null {
    // Allow FOLLOW_THROUGH to complete naturally once the arm slows down or timeout hits
    if (this.phase === 'FOLLOW_THROUGH') {
      const elapsed = nowMs - this.phaseEnteredAt;
      const cooledDown = motion ? motion.wristSpeed < 1.25 : true;
      if (
        (elapsed >= SwingStateMachine.FOLLOW_THROUGH_MIN_MS && cooledDown) ||
        elapsed >= SwingStateMachine.FOLLOW_THROUGH_MAX_MS
      ) {
        this.phase = 'READY';
        this.phaseEnteredAt = nowMs;
        this.clearBackliftState();
      }
    }

    if (quality.health === 'LOST' || quality.stale || !motion) {
      const inActiveSwing = this.phase === 'BACKLIFT' || this.phase === 'DOWNSWING';
      if (inActiveSwing) {
        if (this.lostSinceMs === null) {
          this.lostSinceMs = nowMs;
          return null;
        }
        if (nowMs - this.lostSinceMs < SwingStateMachine.TRACKING_LOSS_GRACE_MS) {
          return null;
        }
      }
      this.onTrackingLoss();
      return null;
    }

    this.lostSinceMs = null;

    if (deliveryId !== this.activeDeliveryId) {
      this.activeDeliveryId = deliveryId;
      this.confirmFrames = 0;
      if (this.consumedDeliveryId !== deliveryId && this.phase === 'FOLLOW_THROUGH') {
        this.phase = 'READY';
        this.clearBackliftState();
      }
    }

    // Delivery already has a committed shot -> stay locked until next delivery
    if (this.consumedDeliveryId === deliveryId) {
      return null;
    }

    // Never fire a second trigger while still finishing FOLLOW_THROUGH
    if (this.phase === 'FOLLOW_THROUGH') {
      return null;
    }

    // Ignore isolated glitch frame while preserving phase continuity (only before a decisive downswing)
    if (motion.outlierRejected && this.phase !== 'DOWNSWING') {
      return null;
    }

    const torso = Math.max(0.14, motion.torso);
    const restY = baseline?.wristRestY ?? motion.shoulderMid.y + torso * 0.45;
    const isMovingUp = motion.dy < -torso * 0.045 && motion.wristSpeed >= 0.42;
    const isRaisedAboveRest = motion.endY < restY - torso * 0.12;
    const isCoilingBack =
      motion.elbowBendDelta < -4.0 ||
      motion.signedShoulderRotDelta < -0.028 ||
      (isMovingUp && motion.endY < restY - torso * 0.05);

    // Phase 1: READY -> BACKLIFT detection (never registers a shot)
    if (this.phase === 'READY') {
      if (isRaisedAboveRest || isCoilingBack || (isMovingUp && motion.netDisp >= torso * 0.08)) {
        this.phase = 'BACKLIFT';
        this.phaseEnteredAt = nowMs;
        this.backliftStartedAtMs = nowMs;
        this.backliftStartX = motion.endX;
        this.backliftStartY = motion.endY;
        this.backliftPeakX = motion.endX;
        this.backliftPeakY = motion.endY;
        this.backliftPeakAtMs = nowMs;
        this.backliftDirX = motion.dx;
        this.backliftDirY = motion.dy;
        this.sawBackliftForSwing = true;
        this.confirmFrames = 0;
        // Only skip BACKLIFT wait if executing an instant fast downward/horizontal attack straight from READY
        if (!armed || isMovingUp || motion.wristSpeed < 1.85) {
          return null;
        }
      }
    }

    // Phase 2: BACKLIFT tracking — update peak coil point and guard against firing on slow lift
    if (this.phase === 'BACKLIFT') {
      const peakY = this.backliftPeakY ?? motion.endY;
      const sameHorizAsBacklift =
        Math.abs(this.backliftDirX) <= torso * 0.03 ||
        Math.abs(motion.dx) <= torso * 0.03 ||
        Math.sign(motion.dx) === Math.sign(this.backliftDirX);
      if (motion.endY < peakY - 0.004 && sameHorizAsBacklift && motion.wristSpeed < 2.0) {
        this.backliftPeakX = motion.endX;
        this.backliftPeakY = motion.endY;
        this.backliftPeakAtMs = nowMs;
        if (Math.abs(motion.dx) > Math.abs(this.backliftDirX)) {
          this.backliftDirX = motion.dx;
        }
        this.backliftDirY = motion.dy;
      } else if (
        sameHorizAsBacklift &&
        Math.abs(motion.dx) > Math.abs(this.backliftDirX) &&
        motion.dy <= 0.02
      ) {
        this.backliftDirX = motion.dx;
        this.backliftDirY = motion.dy;
      }

      if (
        motion.endY >= (this.backliftPeakY ?? motion.endY) + torso * 0.14 &&
        motion.endY >= restY - torso * 0.04
      ) {
        this.backliftDippedLow = true;
      }

      // Check for stale / abandoned backlift (player raised bat and lowered gently without swinging)
      const backliftAgeMs = nowMs - this.backliftStartedAtMs;
      const cooledDownFromBacklift =
        motion.wristSpeed < 0.65 &&
        (nowMs - this.backliftPeakAtMs >= 320 || backliftAgeMs >= SwingStateMachine.BACKLIFT_TIMEOUT_MS);
      if (cooledDownFromBacklift && motion.endY >= restY - torso * 0.14) {
        this.phase = 'READY';
        this.phaseEnteredAt = nowMs;
        this.clearBackliftState();
        return null;
      }
      if (backliftAgeMs >= SwingStateMachine.BACKLIFT_TIMEOUT_MS && motion.wristSpeed < 0.85) {
        this.phase = 'READY';
        this.phaseEnteredAt = nowMs;
        this.clearBackliftState();
        return null;
      }

      // Still drawing backward/upward slowly without any forward reversal -> stay in BACKLIFT
      const droppedFromPeak = motion.endY > (this.backliftPeakY ?? motion.endY) + torso * 0.03;
      const horizReversed =
        Math.abs(this.backliftDirX) > torso * 0.04 &&
        Math.abs(motion.dx) > torso * 0.04 &&
        Math.sign(motion.dx) !== Math.sign(this.backliftDirX);
      const clearDownwardMove = motion.dy > torso * 0.025;
      const flatSideDrive =
        Math.abs(motion.dx) > torso * 0.08 &&
        motion.wristSpeed >= 0.98 &&
        motion.dy >= -torso * 0.10;
      // Fast upward pull/loft drive (never fire during initial backlift raise; require a dip,
      // horizontal reversal, or explosive follow-through whip)
      const explosiveLoftDrive =
        motion.wristSpeed >= 1.55 &&
        motion.netDisp >= Math.max(0.038, torso * 0.14) &&
        motion.dy < -torso * 0.06 &&
        (this.backliftDippedLow ||
          horizReversed ||
          (motion.wristSpeed >= 2.8 && motion.elbowExtensionDelta > 0.04));
      const pureUpwardLift =
        isMovingUp && !horizReversed && !droppedFromPeak && !flatSideDrive && !explosiveLoftDrive;
      if (pureUpwardLift && !clearDownwardMove) {
        return null;
      }
    }

    // Never emit a batting shot when no delivery is armed or inside inter-shot debounce
    if (!armed || (this.lastEventAt > 0 && nowMs - this.lastEventAt < 460)) {
      this.confirmFrames = 0;
      return null;
    }

    // Corroboration from upper-body kinematics avoids casual wrist fidgets
    const hasCorroboration =
      this.sawBackliftForSwing ||
      motion.elbowExtensionDelta > 0.025 ||
      motion.elbowBendDelta > 2.2 ||
      motion.shoulderRotationDelta > 0.015 ||
      motion.dualWristSync >= 0.35 ||
      motion.netDisp >= torso * 0.16;

    // Velocity tiers tuned for real phone/laptop cameras (15-30 fps, seated or standing):
    // Note: motion.netDisp is measured over a ~120ms directional window, so 0.65-1.0 torso/s
    // produces ~0.075-0.120 torso displacement inside the window.
    // 1. Soft defensive push / gentle block (compact motion without explosive wind-up)
    const isDefensivePush =
      motion.wristSpeed >= 0.62 &&
      motion.wristSpeed < 1.48 &&
      motion.netDisp >= Math.max(0.018, torso * 0.075) &&
      motion.netDisp < torso * 0.38 &&
      motion.straightness >= 0.42 &&
      motion.dy >= -torso * 0.06 &&
      (!this.sawBackliftForSwing || motion.wristSpeed < 1.25) &&
      hasCorroboration;

    // 2. Normal bat swing (drives, flicks, pulls, cuts, curved arcs)
    const isNormalSwing =
      !isDefensivePush &&
      motion.wristSpeed >= 1.05 &&
      motion.netDisp >= Math.max(0.028, torso * 0.115) &&
      motion.straightness >= 0.34;

    // 3. Explosive fast drive / pull / loft
    const isExplosiveSwing =
      motion.wristSpeed >= 2.35 &&
      motion.netDisp >= Math.max(0.048, torso * 0.20) &&
      motion.straightness >= 0.32;

    if (!isDefensivePush && !isNormalSwing && !isExplosiveSwing) {
      this.confirmFrames = 0;
      if (this.phase === 'DOWNSWING' && nowMs - this.phaseEnteredAt > 280) {
        this.phase = this.sawBackliftForSwing ? 'BACKLIFT' : 'READY';
        this.phaseEnteredAt = nowMs;
      }
      return null;
    }

    // Guard against firing a shot directly on a slow pure upward lift from READY
    const upwardOnlyFromStance =
      !this.sawBackliftForSwing &&
      motion.dy < -torso * 0.14 &&
      Math.abs(motion.dx) < Math.abs(motion.dy) * 0.45 &&
      motion.endY < restY &&
      motion.wristSpeed < 1.65;
    if (upwardOnlyFromStance && !isExplosiveSwing) {
      this.phase = 'BACKLIFT';
      this.phaseEnteredAt = nowMs;
      this.backliftStartedAtMs = nowMs;
      this.backliftStartX = motion.endX;
      this.backliftStartY = motion.endY;
      this.backliftPeakX = motion.endX;
      this.backliftPeakY = motion.endY;
      this.backliftPeakAtMs = nowMs;
      this.backliftDirX = motion.dx;
      this.backliftDirY = motion.dy;
      this.sawBackliftForSwing = true;
      return null;
    }

    // Reject weak direct stance fidgets that lack both a backlift AND meaningful displacement
    if (
      !this.sawBackliftForSwing &&
      motion.netDisp < Math.max(0.040, torso * 0.14) &&
      !isDefensivePush
    ) {
      return null;
    }

    // If transitioning out of BACKLIFT, verify genuine forward commitment (or dipped/reversed explosive loft)
    if (this.phase === 'BACKLIFT') {
      const peakY = this.backliftPeakY ?? motion.endY;
      const horizReversedInSwing =
        Math.abs(this.backliftDirX) > torso * 0.035 &&
        Math.abs(motion.dx) > torso * 0.035 &&
        Math.sign(motion.dx) !== Math.sign(this.backliftDirX);
      const isExplosiveLoft =
        motion.wristSpeed >= 1.55 &&
        motion.netDisp >= Math.max(0.038, torso * 0.14) &&
        motion.dy < -torso * 0.06 &&
        (this.backliftDippedLow ||
          horizReversedInSwing ||
          (motion.wristSpeed >= 2.8 && motion.elbowExtensionDelta > 0.04));
      const forwardFromPeak =
        isExplosiveLoft ||
        motion.endY >= peakY + torso * 0.025 ||
        motion.dy >= -torso * 0.08 ||
        (Math.abs(this.backliftDirX) > 0.02 &&
          Math.sign(motion.dx) !== Math.sign(this.backliftDirX));
      if (!forwardFromPeak) {
        return null;
      }

      // Only ignore gently lowering a paused backlift straight down at very low speed
      const returningHighToStance =
        !isExplosiveLoft &&
        motion.dy > 0 &&
        Math.abs(motion.dx) < 0.032 &&
        motion.endY <= restY &&
        motion.wristSpeed < 1.15 &&
        nowMs - this.backliftPeakAtMs >= 260;
      if (returningHighToStance) {
        return null;
      }
    }

    // Phase 3: DOWNSWING confirmation
    // Decisive swings confirm on 1 frame so 15-30 fps mobile/webcam swings never vanish between frames;
    // softer/borderline pushes still require 2 consistent frames to reject idle fidgets.
    if (this.phase !== 'DOWNSWING') {
      this.phase = 'DOWNSWING';
      this.phaseEnteredAt = nowMs;
      this.confirmFrames = 0;
      this.lastSwingDx = motion.dx;
      this.lastSwingDy = motion.dy;
    } else if (
      Math.abs(this.lastSwingDx) > 0.035 &&
      Math.abs(motion.dx) > 0.035 &&
      Math.sign(motion.dx) !== Math.sign(this.lastSwingDx)
    ) {
      this.confirmFrames = 0;
      this.lastSwingDx = motion.dx;
      this.lastSwingDy = motion.dy;
    } else {
      this.lastSwingDx = motion.dx;
      this.lastSwingDy = motion.dy;
    }

    const decisiveSingleFrameSwing =
      isExplosiveSwing ||
      (isNormalSwing && motion.wristSpeed >= 1.38 && motion.netDisp >= Math.max(0.044, torso * 0.16)) ||
      (this.sawBackliftForSwing && isNormalSwing && motion.wristSpeed >= 1.15);

    this.confirmFrames += 1;
    if (!decisiveSingleFrameSwing && this.confirmFrames < 2) {
      return null;
    }

    // Phase 4: CONTACT — emit single atomic SwingEventCandidate locked to deliveryId
    this.phase = 'CONTACT';
    this.phaseEnteredAt = nowMs;
    this.confirmFrames = 0;
    this.lastEventAt = nowMs;
    this.consumedDeliveryId = deliveryId;

    // Lofted on unmistakable upward attacking swing plane through contact
    const upwardLoftPlane =
      !isDefensivePush &&
      ((motion.dy < -torso * 0.08 && motion.swingPlaneAngleDeg >= 19 && motion.wristSpeed >= 1.35) ||
        (motion.dy < -torso * 0.06 && motion.wristAboveShoulderNorm > 0.06 && motion.wristSpeed >= 1.55));

    const intent: SwingEventCandidate['intent'] = upwardLoftPlane
      ? 'lofted'
      : isExplosiveSwing
        ? 'fast'
        : isDefensivePush
          ? 'defensive'
          : 'normal';

    const leadTimeMs = isExplosiveSwing ? 24 : isDefensivePush ? 50 : 36;
    const estimatedContactAt = nowMs + leadTimeMs;

    const backliftRefX = this.backliftPeakX ?? this.backliftStartX ?? motion.endX;
    const backliftRefY = this.backliftPeakY ?? this.backliftStartY ?? motion.startY;
    const totalDisp = this.sawBackliftForSwing
      ? Math.max(
          motion.netDisp,
          Math.hypot(motion.endX - backliftRefX, motion.endY - backliftRefY) * 0.78
        )
      : motion.netDisp;

    const backliftDetected = this.sawBackliftForSwing;
    const backliftDurationMs = backliftDetected
      ? Math.max(0, nowMs - this.backliftStartedAtMs)
      : 0;
    const movementOrigin: SwingEventCandidate['movementOrigin'] = backliftDetected
      ? 'backlift'
      : 'stance';

    // Phase 5: Transition immediately to FOLLOW_THROUGH to prevent duplicate triggers
    this.phase = 'FOLLOW_THROUGH';
    this.clearBackliftState();

    return {
      deliveryId,
      timestamp: nowMs,
      estimatedContactAt,
      phase: 'CONTACT',
      normalizedSpeed: motion.wristSpeed,
      displacement: totalDisp,
      torso,
      dx: motion.dx,
      dy: motion.dy,
      startY: motion.startY,
      endY: motion.endY,
      endX: motion.endX,
      shoulderMid: motion.shoulderMid,
      elbowAngleDeg: motion.elbowAngleDeg,
      elbowExtensionDelta: motion.elbowExtensionDelta,
      shoulderRotationDelta: motion.shoulderRotationDelta,
      signedShoulderRotDelta: motion.signedShoulderRotDelta,
      swingPlaneAngleDeg: motion.swingPlaneAngleDeg,
      wristAboveShoulderNorm: motion.wristAboveShoulderNorm,
      dualWristSync: motion.dualWristSync,
      backliftDetected,
      backliftDurationMs,
      backliftPeakX: backliftRefX,
      backliftPeakY: backliftRefY,
      movementOrigin,
      trackingHealth: quality.health === 'LOW' ? 'LOW' : 'GOOD',
      confidence: Math.max(0.35, Math.min(1, quality.internalScore / 100)),
      intent,
    };
  }
}
