import { FIELD_PRESETS } from '../data';
import type { FieldPresetId, Handedness, InningsRole } from '../types';

/**
 * Authoritative World Coordinate Contract (metres):
 * - Origin (0, 0, 0) = center of pitch strip.
 * - +X = Off side for Right-Handed Batter (Leg side for LHB); screen-right from Striker POV.
 * - -X = Leg side for Right-Handed Batter (Off side for LHB); screen-left from Striker POV.
 * - +Z = Striker's end (strikerStumpsZ = +10.06, strikerCreaseZ = +8.84).
 * - -Z = Bowler's end (bowlerStumpsZ = -10.06, bowlerCreaseZ = -8.84).
 * - +Y = Height above ground (metres).
 */
export const FIELD_DIMENSIONS = {
  pitchLengthM: 20.12,
  pitchHalfLenM: 10.06,
  pitchWidthM: 3.05,
  pitchHalfWidthScale: 1.38, // maps normalized targetX (-1..+1) cleanly inside 3.05m strip
  pitchActiveSpanM: 19.4, // playable bounce/target Z span from -10.06 toward striker crease
  strikerCreaseZ: 8.84,
  bowlerCreaseZ: -8.84,
  strikerStumpsZ: 10.06,
  bowlerStumpsZ: -10.06,
  nonStrikerCreaseZ: -8.84,
  ropeRadiusM: 60,
  fieldRadiusM: 68,
  fielderMinDistM: 14,
  fielderDistSpanM: 42,
} as const;

/**
 * Converts normalized delivery target/bounce coordinates:
 * - normX: -0.94..+0.94 (+ = RHB off side / screen-right from striker POV)
 * - normZ:  0.18..0.96  (0 = bowler stumps, 1 = striker stumps)
 * into authoritative world (X, Z) metres on the 3D pitch.
 */
export function pitchNormToWorld(normX: number, normZ: number): { x: number; z: number } {
  const clampedZ = Math.max(0.18, Math.min(0.96, normZ));
  const clampedX = Math.max(-0.96, Math.min(0.96, normX));
  return {
    x: clampedX * FIELD_DIMENSIONS.pitchHalfWidthScale,
    z: -FIELD_DIMENSIONS.pitchHalfLenM + clampedZ * FIELD_DIMENSIONS.pitchActiveSpanM,
  };
}

/**
 * Inverse of pitchNormToWorld for 3D pitch-plane raycasting in Bowling POV.
 * Allows generous edge tap margin near the tramlines before clamping into legal target bounds.
 */
export function worldToPitchNorm(worldX: number, worldZ: number): { x: number; z: number } | null {
  const rawX = worldX / FIELD_DIMENSIONS.pitchHalfWidthScale;
  const rawZ = (worldZ + FIELD_DIMENSIONS.pitchHalfLenM) / FIELD_DIMENSIONS.pitchActiveSpanM;
  if (Math.abs(rawX) > 1.35 || rawZ < 0.24 || rawZ > 1.06) {
    return null;
  }
  return {
    x: Math.max(-0.92, Math.min(0.92, rawX)),
    z: Math.max(0.35, Math.min(0.96, rawZ)),
  };
}

export interface SharedPoint3 {
  x: number;
  y: number;
  z: number;
}

export interface SharedFielder {
  id: string; // F1..F9
  index: number;
  name: string;
  angleDeg: number; // signed world angle from -Z (straight down pitch); + = +X, - = -X
  distFrac: number; // preset 0..1 fraction of outfield
  distMetres: number; // world metres from striker crease
  worldX: number;
  worldZ: number;
  side: 'OFF' | 'LEG' | 'STRAIGHT';
  active: boolean;
}

export interface SharedFieldState {
  fieldPreset: FieldPresetId;
  handedness: Handedness;
  role: InningsRole;
  pitchLengthM: number;
  pitchWidthM: number;
  strikerCrease: SharedPoint3;
  nonStrikerCrease: SharedPoint3;
  bowlerEnd: SharedPoint3;
  strikerStumps: SharedPoint3;
  bowlerStumps: SharedPoint3;
  fielders: SharedFielder[];
  ballWorldPos: SharedPoint3 | null;
  phase: string;
}

export function buildSharedFieldState(params: {
  fieldPreset: FieldPresetId;
  handedness: Handedness;
  role: InningsRole;
  phase?: string;
  ballWorldPos?: SharedPoint3 | null;
}): SharedFieldState {
  const preset = FIELD_PRESETS[params.fieldPreset] ?? FIELD_PRESETS.balanced;
  // Single canonical LHB/RHB mirror applied once in world coordinates
  const mirror = params.handedness === 'LHB' ? -1 : 1;

  const fielders: SharedFielder[] = preset.fielders.map((entry, idx) => {
    const signedAngle = entry.angle * mirror;
    const rad = (signedAngle * Math.PI) / 180;
    const distMetres = FIELD_DIMENSIONS.fielderMinDistM + entry.dist * FIELD_DIMENSIONS.fielderDistSpanM;
    const clampedDist = Math.min(FIELD_DIMENSIONS.ropeRadiusM - 2, distMetres);
    const worldX = Math.sin(rad) * clampedDist;
    const worldZ = FIELD_DIMENSIONS.strikerCreaseZ - Math.cos(rad) * clampedDist;

    let side: SharedFielder['side'] = 'STRAIGHT';
    if (entry.angle > 8) side = 'OFF';
    else if (entry.angle < -8) side = 'LEG';

    return {
      id: `F${idx + 1}`,
      index: idx,
      name: entry.name,
      angleDeg: signedAngle,
      distFrac: entry.dist,
      distMetres: clampedDist,
      worldX,
      worldZ,
      side,
      active: true,
    };
  });

  return {
    fieldPreset: params.fieldPreset,
    handedness: params.handedness,
    role: params.role,
    pitchLengthM: FIELD_DIMENSIONS.pitchLengthM,
    pitchWidthM: FIELD_DIMENSIONS.pitchWidthM,
    strikerCrease: { x: 0, y: 0, z: FIELD_DIMENSIONS.strikerCreaseZ },
    nonStrikerCrease: { x: 0, y: 0, z: FIELD_DIMENSIONS.nonStrikerCreaseZ },
    bowlerEnd: { x: 0, y: 0, z: FIELD_DIMENSIONS.bowlerStumpsZ },
    strikerStumps: { x: 0, y: 0, z: FIELD_DIMENSIONS.strikerStumpsZ },
    bowlerStumps: { x: 0, y: 0, z: FIELD_DIMENSIONS.bowlerStumpsZ },
    fielders,
    ballWorldPos: params.ballWorldPos ?? null,
    phase: params.phase ?? 'ready',
  };
}
