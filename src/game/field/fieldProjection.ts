import { FIELD_DIMENSIONS, type SharedFielder, type SharedFieldState } from './fieldState';
import type { InningsRole } from '../types';

export interface PitchProjectionGeom {
  w: number;
  h: number;
  topY: number;
  botY: number;
  topHalfW: number;
  botHalfW: number;
  cx: number;
}

export interface Projected2DPoint {
  px: number;
  py: number;
  scale: number;
}

/**
 * Single view-orientation sign:
 * - Batting POV looks from +Z toward -Z: +worldX sits on screen-RIGHT (+1).
 * - Bowling POV looks from -Z toward +Z: +worldX sits on screen-LEFT (-1).
 */
export function getWorldXViewSign(role: InningsRole): 1 | -1 {
  return role === 'bowling' ? -1 : 1;
}

/**
 * Converts normalized pitch X (-1..+1 in world coordinates, where +X = RHB off side)
 * into horizontal screen sign for the active POV.
 */
export function worldPitchXToViewX(worldNormX: number, role: InningsRole): number {
  return worldNormX * getWorldXViewSign(role);
}

/**
 * Inverse of worldPitchXToViewX for pointer hit-testing on the bowling target grid.
 */
export function viewXToWorldPitchX(viewNormX: number, role: InningsRole): number {
  return viewNormX * getWorldXViewSign(role);
}

/**
 * Projects an authoritative world fielder (worldX, worldZ in metres) into top-down radar space.
 */
export function worldToRadar2D(
  fielder: Pick<SharedFielder, 'worldX' | 'worldZ'>,
  cx: number,
  cy: number,
  outerR: number
): { px: number; py: number } {
  const dx = fielder.worldX;
  const dz = FIELD_DIMENSIONS.strikerCreaseZ - fielder.worldZ; // +dz = down the ground toward bowler
  const maxR = FIELD_DIMENSIONS.ropeRadiusM;
  return {
    px: cx + (dx / maxR) * outerR,
    py: cy - (dz / maxR) * outerR,
  };
}

/**
 * Projects an authoritative world fielder coordinate (worldX, worldZ in metres)
 * into the 2D tactical pitch canvas used by Bowling POV & fallback 2D Batting POV.
 */
export function projectSharedFielderToPitchCanvas(
  fielder: SharedFielder,
  g: PitchProjectionGeom,
  role: InningsRole,
  projectPitchFn: (geom: PitchProjectionGeom, x: number, z: number, y?: number) => Projected2DPoint
): {
  px: number;
  py: number;
  viewSignX: number;
  cosForward: number;
  facingUpPitch: boolean;
} {
  const viewSign = getWorldXViewSign(role);
  const rad = (fielder.angleDeg * Math.PI) / 180;
  const sinWorld = Math.sin(rad);
  const cosForward = Math.cos(rad);
  const viewLat = sinWorld * viewSign;

  if (role === 'bowling') {
    // Camera is behind bowler (-Z) looking toward far batter (+Z at screen top z=0.08).
    // Fielders sit laterally outside the pitch corridor at depth proportional to distance from batter.
    const zDepth = Math.max(0.14, Math.min(0.62, 0.12 + Math.max(0, cosForward) * 0.48 * fielder.distFrac));
    const pPos = projectPitchFn(g, 0, zDepth, 0);
    const laneSign = viewLat >= 0 ? 1 : -1;
    const latFrac = Math.max(0.24, Math.abs(sinWorld)) * (0.38 + fielder.distFrac * 0.56);
    const minClear = pPos.scale * 112 + 32;
    const rawOffset = laneSign * latFrac * g.w * 0.46;
    const px = Math.max(
      g.w * 0.06,
      Math.min(
        g.w * 0.94,
        Math.abs(rawOffset) < minClear ? g.cx + laneSign * minClear : g.cx + rawOffset
      )
    );
    return {
      px,
      py: pPos.py,
      viewSignX: laneSign,
      cosForward,
      facingUpPitch: zDepth > 0.18,
    };
  }

  // Fallback 2D Batting POV: camera at +Z looking toward -Z
  const rawFx = g.cx + viewLat * g.w * 0.45 * fielder.distFrac;
  const minPitchClear = g.topHalfW * 1.45;
  const px =
    Math.abs(rawFx - g.cx) < minPitchClear
      ? g.cx + (viewLat >= 0 ? 1 : -1) * minPitchClear
      : Math.max(g.w * 0.06, Math.min(g.w * 0.94, rawFx));
  const py = g.topY + 18 + Math.max(0, 1 - cosForward) * 78;

  return {
    px,
    py,
    viewSignX: viewLat >= 0 ? 1 : -1,
    cosForward,
    facingUpPitch: false,
  };
}

/**
 * Formats projected 2D coordinates for every fielder in a SharedFieldState (used by consistency tests & DBG HUD).
 */
export function projectAllFieldersForView(
  shared: SharedFieldState,
  g: PitchProjectionGeom,
  projectPitchFn: (geom: PitchProjectionGeom, x: number, z: number, y?: number) => Projected2DPoint
): Array<{
  id: string;
  name: string;
  side: SharedFielder['side'];
  worldX: number;
  worldZ: number;
  px: number;
  py: number;
}> {
  return shared.fielders.map((f) => {
    const p = projectSharedFielderToPitchCanvas(f, g, shared.role, projectPitchFn);
    return {
      id: f.id,
      name: f.name,
      side: f.side,
      worldX: f.worldX,
      worldZ: f.worldZ,
      px: Math.round(p.px),
      py: Math.round(p.py),
    };
  });
}
