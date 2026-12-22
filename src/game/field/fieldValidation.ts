import { FIELD_PRESETS } from '../data';
import { FIELD_DIMENSIONS, type SharedFieldState } from './fieldState';

export interface SceneFielderDebugEntry {
  id: string;
  name: string;
  side: 'OFF' | 'LEG' | 'STRAIGHT';
  worldX: number;
  worldZ: number;
  visible: boolean;
  inFrustum: boolean;
  distFromCameraM: number;
}

export interface SceneDebugSnapshot {
  fieldPreset: string;
  handedness: string;
  cameraPos: { x: number; y: number; z: number };
  lookTarget: { x: number; y: number; z: number };
  fovDeg: number;
  aspect: number;
  strikerStumpsZ: number;
  bowlerStumpsZ: number;
  strikerCreaseZ: number;
  ballPos: { x: number; y: number; z: number } | null;
  phase: string;
  fielders: SceneFielderDebugEntry[];
}

export interface FieldConsistencyReport {
  valid: boolean;
  errors: string[];
  activeFielderCount: number;
}

/**
 * Validates that every entry in FIELD_PRESETS[fieldPreset].fielders maps cleanly to an active
 * fielder inside the boundary rope and matches any 3D actor snapshots provided.
 */
export function validateFieldConsistency(
  shared: SharedFieldState,
  sceneFielders?: SceneFielderDebugEntry[]
): FieldConsistencyReport {
  const errors: string[] = [];
  const presetCount = FIELD_PRESETS[shared.fieldPreset]?.fielders.length ?? 0;

  if (shared.fielders.length !== presetCount) {
    errors.push(`Fielder count mismatch: shared=${shared.fielders.length} preset=${presetCount}`);
  }

  for (const f of shared.fielders) {
    if (!f.active) {
      errors.push(`Fielder ${f.id} (${f.name}) unexpectedly inactive`);
    }
    const radialDist = Math.hypot(f.worldX, FIELD_DIMENSIONS.strikerCreaseZ - f.worldZ);
    if (radialDist > FIELD_DIMENSIONS.ropeRadiusM) {
      errors.push(`Fielder ${f.id} outside boundary rope (${radialDist.toFixed(1)}m > ${FIELD_DIMENSIONS.ropeRadiusM}m)`);
    }
    const expectedMirror = shared.handedness === 'LHB' ? -1 : 1;
    if (f.side === 'OFF' && f.worldX * expectedMirror <= 0) {
      errors.push(`Fielder ${f.id} (${f.name}) expected on OFF side but worldX=${f.worldX.toFixed(2)}`);
    }
    if (f.side === 'LEG' && f.worldX * expectedMirror >= 0) {
      errors.push(`Fielder ${f.id} (${f.name}) expected on LEG side but worldX=${f.worldX.toFixed(2)}`);
    }
  }

  if (sceneFielders) {
    if (sceneFielders.length < shared.fielders.length) {
      errors.push(`3D actor pool (${sceneFielders.length}) smaller than shared fielders (${shared.fielders.length})`);
    }
    for (let i = 0; i < shared.fielders.length; i++) {
      const sf = shared.fielders[i];
      const af = sceneFielders[i];
      if (!af) continue;
      if (!af.visible) {
        errors.push(`3D Fielder ${sf.id} (${sf.name}) is hidden (root.visible=false)`);
      }
      if (Math.abs(af.worldX - sf.worldX) > 0.05 || Math.abs(af.worldZ - sf.worldZ) > 0.05) {
        errors.push(
          `3D Fielder ${sf.id} world mismatch: 3D=(${af.worldX.toFixed(2)},${af.worldZ.toFixed(2)}) shared=(${sf.worldX.toFixed(2)},${sf.worldZ.toFixed(2)})`
        );
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    activeFielderCount: shared.fielders.length,
  };
}
