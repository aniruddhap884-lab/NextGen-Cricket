import type { BowlingSide, DeliverySpec, Handedness, ShotIntentClass, ShotZone } from '../types';

export type TrackingHealthState = 'GOOD' | 'LOW' | 'LOST' | 'CALIBRATING' | 'CAMERA_ERROR';

export type CalibrationStepId =
  | 'permission'
  | 'camera_check'
  | 'position_check'
  | 'hands_check'
  | 'stance_capture'
  | 'ready';

export type SwingPhase =
  | 'READY'
  | 'BACKLIFT'
  | 'DOWNSWING'
  | 'CONTACT'
  | 'FOLLOW_THROUGH';

export type ShotClass = ShotIntentClass;

export interface WristSample {
  x: number;
  y: number;
  t: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface CalibrationBaseline {
  shoulderMidX: number;
  shoulderMidY: number;
  shoulderWidth: number;
  hipMidX: number;
  hipMidY: number;
  torsoHeight: number;
  leftWristRest: Point2D;
  rightWristRest: Point2D;
  wristRestY: number;
  neutralElbowAngleDeg?: number;
  battingRangeX?: number;
  battingRangeY?: number;
  handedness: Handedness;
  mirrored: boolean;
  aspectRatio: number;
  qualityScore: number;
  capturedAt: number;
}

export interface FramingCheck {
  step: CalibrationStepId;
  hasPose: boolean;
  fpsReady: boolean;
  centered: boolean;
  upperBodyVisible: boolean;
  handsVisible: boolean;
  holdingStill: boolean;
  hint: string;
  allReady: boolean;
  qualityScore: number;
}

export interface LandmarkQualitySnapshot {
  health: 'GOOD' | 'LOW' | 'LOST';
  internalScore: number; // 0..100 internal metric (never displayed as accuracy %)
  frameAgeMs: number;
  stale: boolean;
  bothWristsOk: boolean;
  dominantWristOk: boolean;
  elbowsOk: boolean;
  shouldersOk: boolean;
  hipsOk: boolean;
  inPosition: boolean;
  sideOnDetected?: boolean;
  userHint: string;
  inPosCommand: string;
}

export interface BattingCommand {
  zone: ShotZone;
  shotClass?: ShotClass;
  lofted?: boolean;
  powerScale?: number;
  timingDeltaOverride?: number;
  source: 'camera' | 'swipe' | 'button' | 'keyboard';
  deliveryId?: number;
  swingTimestampMs?: number;
  estimatedContactAtMs?: number;
}

export interface LivePresenceStatus {
  inPosition: boolean;
  command: string;
  confidence: number; // 0..100 internal quality metric
  trackingState: 'good' | 'low' | 'lost';
  health: 'GOOD' | 'LOW' | 'LOST';
  hint: string;
  stale: boolean;
}

export interface MotionSnapshot {
  timestamp: number;
  dtSec: number;
  torso: number;
  shoulderMid: Point2D;
  shoulderWidth: number;
  shoulderTilt: number;
  wristSpeed: number; // torso-heights per sec
  netDisp: number; // normalized screen units
  dx: number;
  dy: number;
  vx: number; // torso-heights per sec (horizontal)
  vy: number; // torso-heights per sec (vertical)
  accel: number; // torso-heights per sec^2
  swingPlaneAngleDeg: number; // angle of swing vector relative to horizontal
  startY: number;
  endY: number;
  endX: number;
  wristAboveShoulderNorm: number; // positive when wrist is above shoulder
  elbowAngleDeg: number; // interior shoulder-elbow-wrist angle (0..180)
  elbowExtensionDelta: number; // positive = arm extending through ball
  elbowBendDelta: number; // positive = extending, negative = coiling back
  shoulderRotationDelta: number;
  signedShoulderRotDelta: number; // signed change in shoulder width/coil
  dominantSide: 'left' | 'right';
  dualWristSync: number; // 0..1 how coherently both hands move together
  outlierRejected?: boolean;
  heldLastGood?: boolean;
  activeTrail: WristSample[];
}

export interface SwingEventCandidate {
  deliveryId: number;
  timestamp: number;
  estimatedContactAt: number;
  phase: SwingPhase;
  normalizedSpeed: number;
  displacement: number;
  torso: number;
  dx: number;
  dy: number;
  startY: number;
  endY: number;
  endX: number;
  shoulderMid: Point2D;
  elbowAngleDeg: number;
  elbowExtensionDelta: number;
  shoulderRotationDelta: number;
  signedShoulderRotDelta: number;
  swingPlaneAngleDeg: number;
  wristAboveShoulderNorm?: number;
  dualWristSync: number;
  backliftDetected: boolean;
  backliftDurationMs: number;
  backliftPeakX: number;
  backliftPeakY: number;
  movementOrigin: 'backlift' | 'stance';
  trackingHealth: 'GOOD' | 'LOW';
  confidence: number; // 0..1
  intent: 'defensive' | 'normal' | 'fast' | 'lofted';
}

export interface DeliveryContext {
  deliveryId: number;
  delivery: DeliverySpec;
  flightProgress: number; // 0..1
  flightDurationSec: number;
}

export interface DetectedSwing {
  zone: ShotZone;
  shotClass: ShotClass;
  lofted: boolean;
  speed: number;
  powerScale: number; // 0.44..1.32 continuous kinematic power
  angleDeg: number;
  directionConfident?: boolean;
  timestamp: number;
  estimatedContactAt: number;
  confidence: number;
  trackingQuality: 'GOOD' | 'LOW';
  deliveryId: number;
  timingDeltaOverride?: number;
  swingDx?: number;
  swingDy?: number;
  dirX?: number;
}

export interface DetectedBowlRelease {
  targetX: number;
  targetZ: number;
  releaseQuality: number;
  speedKph: number;
  side: BowlingSide;
}

export interface TrackingDiagnosticsSnapshot {
  fps: number;
  inferenceMs: number;
  frameAgeMs: number;
  droppedFrames: number;
  health: TrackingHealthState;
  internalScore: number;
  swingPhase: SwingPhase;
  runtimeLabel: string;
  lastShotClass: ShotClass | null;
  lastTiming: string | null;
  lastDeliveryId: number | null;
  poseDetected: boolean;
  lastTimestampMs: number;
  lastError: string | null;
  sessionId: number;
  videoReadyState: number;
  videoWidth: number;
  videoHeight: number;
  streamStatus: 'active' | 'ended' | 'muted' | 'none';
  landmarkerStatus: 'uninitialized' | 'loading' | 'ready' | 'error';
  delegate: 'GPU' | 'CPU' | 'UNKNOWN';
  permissionStatus: 'granted' | 'denied' | 'prompt' | 'unknown';
  sideOnDetected: boolean;
}

export const LM = {
  NOSE: 0,
  L_SHOULDER: 11,
  R_SHOULDER: 12,
  L_ELBOW: 13,
  R_ELBOW: 14,
  L_WRIST: 15,
  R_WRIST: 16,
  L_HIP: 23,
  R_HIP: 24,
  L_KNEE: 25,
  R_KNEE: 26,
} as const;
