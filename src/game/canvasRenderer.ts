import { getCachedBowlerSprites, selectBowlerFrame } from './bowlerSprites';
import { getStadium } from './data';
import {
  getWorldXViewSign,
  projectSharedFielderToPitchCanvas,
  viewXToWorldPitchX,
  worldPitchXToViewX,
} from './field/fieldProjection';
import { buildSharedFieldState } from './field/fieldState';
import type {
  DeliverySpec,
  FieldPresetId,
  Handedness,
  InningsRole,
  ShotOutcome,
  ShotZone,
  StadiumId,
  TeamDef,
  UmpireSignal,
} from './types';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export interface StumpDebris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  w: number;
  h: number;
  color: string;
}

export interface RenderState {
  stadiumId: StadiumId;
  playerTeam: TeamDef;
  opponentTeam: TeamDef;
  role: InningsRole;
  handedness: Handedness;
  opponentHandedness: Handedness;
  fieldPreset: FieldPresetId;
  showBounceRing: boolean;
  phase:
    | 'ready'
    | 'runup'
    | 'flight'
    | 'result'
    | 'bowling_side'
    | 'bowling_target'
    | 'bowling_release';
  phaseProgress: number; // 0..1
  delivery: DeliverySpec | null;
  outcome: ShotOutcome | null;
  activeShotZone: ShotZone | null;
  activeLofted: boolean;
  swingAnimProgress: number; // 0..1
  umpireSignal: UmpireSignal;
  umpireAnim: number;
  shake: number;
  flashAlpha: number;
  particles: Particle[];
  stumpDebris: StumpDebris[];
  stumpsBroken: boolean;
  bowlingSide: 'over' | 'around';
  bowlingRunupProgress?: number;
  targetX: number;
  targetZ: number;
  hoverX: number | null;
  hoverZ: number | null;
  showFieldDebug?: boolean;
  cameraActive?: boolean;
  nowMs: number;
}

export interface PitchGeom {
  w: number;
  h: number;
  topY: number;
  botY: number;
  topHalfW: number;
  botHalfW: number;
  cx: number;
}

export function getPitchGeom(w: number, h: number): PitchGeom {
  const cx = w * 0.5;
  const topY = h * 0.34;
  const botY = h * 0.98;
  const topHalfW = Math.min(w * 0.095, 102);
  const botHalfW = Math.min(w * 0.40, 380);
  return { w, h, topY, botY, topHalfW, botHalfW, cx };
}

export function projectPitch(
  g: PitchGeom,
  x: number,
  z: number,
  y = 0
): { px: number; py: number; scale: number } {
  const persp = Math.pow(Math.max(0, Math.min(1.4, z)), 1.72);
  const pyGround = g.topY + (g.botY - g.topY) * persp;
  const halfW = g.topHalfW + (g.botHalfW - g.topHalfW) * persp;
  const px = g.cx + x * halfW;
  const scale = 0.30 + persp * 1.18;
  const py = pyGround - y * (g.h * 0.34) * scale;
  return { px, py, scale };
}

/**
 * Maps physical pitch length (`0` = bowler crease, `1` = batter crease) into screen depth `z`
 * for Bowling POV where the camera sits behind the bowler (`screenZ = 0.84` clear above mobile bottom HUD)
 * looking toward the far batter (`screenZ = 0.08`).
 */
export function bowlingScreenZ(physZ: number): number {
  return Math.max(0.06, Math.min(0.96, 0.84 - physZ * 0.76));
}

export function screenToPitch(
  g: PitchGeom,
  sx: number,
  sy: number,
  role: InningsRole = 'bowling'
): { x: number; z: number } | null {
  if (sy < g.topY - 12 || sy > g.botY + 20) return null;
  const persp = Math.max(0.05, Math.min(1.02, (sy - g.topY) / (g.botY - g.topY)));
  const screenZ = Math.pow(persp, 1 / 1.72);
  const physZ = role === 'bowling' ? (0.84 - screenZ) / 0.76 : screenZ;
  const halfW = g.topHalfW + (g.botHalfW - g.topHalfW) * persp;
  const viewX = (sx - g.cx) / halfW;
  if (Math.abs(viewX) > 1.25) return null;
  const worldX = role === 'bowling' ? viewXToWorldPitchX(viewX, role) : viewX;
  return {
    x: Math.max(-0.92, Math.min(0.92, worldX)),
    z: Math.max(0.35, Math.min(0.96, physZ)),
  };
}

/**
 * Shared exact ball trajectory math used by BOTH the ball renderer AND Hawkeye tracking ribbon!
 */
function sampleFlightBallPos(
  g: PitchGeom,
  d: DeliverySpec,
  role: InningsRole,
  rawT: number
): { px: number; py: number; gx: number; gy: number; scale: number; x: number; z: number; y: number } {
  const worldStartX = d.side === 'over' ? 0.28 : -0.28;
  const physZ = 0.14 + rawT * 0.86;
  const z = role === 'bowling' ? bowlingScreenZ(physZ) : Math.max(0.14, 0.14 + rawT * 0.92);
  let worldX = worldStartX * (1 - rawT) + d.bounceX * rawT;
  let y = 0;

  if (role === 'bowling') {
    const bounceFrac = Math.max(0.20, Math.min(0.95, (d.bounceZ - 0.14) / 0.86));
    if (rawT <= bounceFrac) {
      const u = rawT / bounceFrac;
      worldX = worldStartX * (1 - u) + d.bounceX * u + d.swingAmount * Math.sin(u * Math.PI * 0.5) * 0.35;
      y = 0.48 * (1 - u * u);
    } else {
      const u = Math.min(1, (rawT - bounceFrac) / Math.max(0.06, 1 - bounceFrac));
      worldX = d.bounceX + d.swingAmount * 0.35 + d.spinTurn * u * 0.38;
      y = Math.max(0, 0.32 * d.bounceMult * Math.sin(u * Math.PI * 0.84));
    }
  } else if (z <= d.bounceZ) {
    const u = Math.max(0, (z - 0.14) / Math.max(0.12, d.bounceZ - 0.14));
    worldX = worldStartX * (1 - u) + d.bounceX * u + d.swingAmount * Math.sin(u * Math.PI * 0.5) * 0.45;
    y = 0.76 * (1 - u * u);
  } else {
    const u = (z - d.bounceZ) / Math.max(0.08, 1 - d.bounceZ);
    worldX = d.bounceX + d.swingAmount * 0.45 + d.spinTurn * u * 0.46;
    const peak = 0.38 * d.bounceMult;
    y = Math.max(0.04, peak * Math.sin(Math.min(1, u) * Math.PI * 0.85));
  }

  const viewX = worldPitchXToViewX(worldX, role);
  const groundP = projectPitch(g, viewX, z, 0);
  const ballP = projectPitch(g, viewX, z, y);
  return { px: ballP.px, py: ballP.py, gx: groundP.px, gy: groundP.py, scale: ballP.scale, x: viewX, z, y };
}

/**
 * Computes exact struck ball 3D-projected outfield target position & start origin for both Batting POV and Bowling POV.
 */
function computeShotEndpoint(
  g: PitchGeom,
  o: ShotOutcome,
  role: InningsRole,
  delivery: DeliverySpec | null
): { endX: number; endY: number; startX: number; startY: number; liftPeak: number; groundEndY: number } {
  const rad = (o.radarAngle * Math.PI) / 180;
  const viewSign = getWorldXViewSign(role);

  if (role === 'bowling') {
    // Ball is hit FROM the far-end batsman (z = 0.08) OUT into the field / past the bowler!
    const farImpactX = worldPitchXToViewX(delivery ? delivery.bounceX * 0.5 : 0, 'bowling');
    const startP = projectPitch(g, farImpactX, 0.08, 0.25);
    const horizReach = (o.isSix ? 0.44 : o.isFour ? 0.40 : Math.max(0.18, o.radarDistFrac * 0.34)) * g.w;
    const forwardPush = Math.cos(rad); // +1 = straight back past bowler toward bottom camera
    const endX = Math.max(g.w * 0.06, Math.min(g.w * 0.94, g.cx + Math.sin(rad) * viewSign * horizReach));
    const travelDist = o.isSix ? g.h * 0.55 : o.isFour ? g.h * 0.48 : g.h * (0.18 + o.radarDistFrac * 0.3);
    const groundEndY = Math.max(g.topY - 12, Math.min(g.h * 0.95, startP.py + forwardPush * travelDist));
    const endY = o.isSix ? Math.max(g.h * 0.16, groundEndY - 80) : groundEndY;
    const liftPeak = o.loftHeight * (o.isSix ? 210 : o.dismissal === 'CAUGHT' ? 140 : 70);
    return { endX, endY, groundEndY, startX: startP.px, startY: startP.py, liftPeak };
  }

  // Batting POV: impact happens near near-end crease (`z = 0.92`, offset slightly toward the delivery line)
  const impactX = delivery ? Math.max(-0.55, Math.min(0.55, delivery.bounceX * 0.55)) : 0;
  const startP = projectPitch(g, impactX, 0.92, 0.28);
  const startX = startP.px;
  const startY = startP.py;

  const horizReach = (o.isSix ? 0.45 : o.isFour ? 0.41 : Math.max(0.16, o.radarDistFrac * 0.35)) * g.w;
  const endX = Math.max(g.w * 0.06, Math.min(g.w * 0.94, g.cx + Math.sin(rad) * viewSign * horizReach));

  // Forward shots fly deep toward topY/boundary rope; behind-square shots sweep laterally rather than snapping forward
  const forwardCos = Math.cos(rad);
  const ropeY = g.topY + 12 + (1 - Math.abs(forwardCos)) * 18;
  const groundEndY = o.isSix
    ? g.topY - 22
    : o.isFour
      ? ropeY
      : Math.max(
          g.topY + 18,
          Math.min(g.botY - 90, g.botY - 95 - (forwardCos * 0.5 + 0.5) * (g.botY - g.topY - 125) * Math.min(1, o.radarDistFrac * 1.15))
        );
  const endY = o.isSix ? Math.max(g.h * 0.14, g.topY - 110) : groundEndY;
  const liftPeak = o.loftHeight * (o.isSix ? 245 : o.dismissal === 'CAUGHT' ? 165 : 78);
  return { endX, endY, groundEndY, startX, startY, liftPeak };
}

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bgImage: HTMLImageElement | null,
  state: RenderState
) {
  const stadium = getStadium(state.stadiumId);
  const g = getPitchGeom(w, h);
  const isFieldingChase =
    state.phase === 'result' && Boolean(state.outcome && state.outcome.distanceM > 4);

  ctx.save();

  // Dynamic VR lens zoom + directional shot-follow camera pan after contact
  let zoom = 1.0;
  let panX = 0;
  let panY = 0;
  if (isFieldingChase && state.outcome) {
    const ep = computeShotEndpoint(g, state.outcome, state.role, state.delivery);
    const chaseEase = Math.min(1, Math.pow(Math.max(0.02, state.phaseProgress) * 2.2, 0.72));
    panX = Math.max(-w * 0.32, Math.min(w * 0.32, (g.cx - ep.endX) * 0.58 * chaseEase));
    panY =
      state.role === 'batting'
        ? Math.max(-h * 0.05, Math.min(h * 0.14, (h * 0.35 - ep.groundEndY) * 0.22 * chaseEase))
        : 0;
    zoom = (state.role === 'bowling' ? 1.07 : 1.0) + 0.10 * chaseEase;
  } else if (state.role === 'batting') {
    if (state.phase === 'runup') zoom = 1.0 + state.phaseProgress * 0.025;
    else if (state.phase === 'flight') zoom = 1.025 + Math.pow(state.phaseProgress, 1.4) * 0.065;
  } else if (state.role === 'bowling') {
    const runupP = Math.max(0, Math.min(1, state.bowlingRunupProgress ?? 0));
    if (state.phase === 'bowling_release') {
      zoom = 1.0 + runupP * 0.065;
    } else if (state.phase === 'flight') {
      zoom = 1.065 + Math.pow(Math.max(0, state.phaseProgress), 0.85) * 0.055;
    } else if (state.phase === 'result') {
      zoom = 1.08;
    }
  }

  if (zoom > 1.001 || Math.abs(panX) > 0.5 || Math.abs(panY) > 0.5) {
    ctx.translate(w * 0.5 + panX, h * 0.46 + panY);
    ctx.scale(zoom, zoom);
    ctx.translate(-w * 0.5, -h * 0.46);
  }

  if (state.shake > 0.2) {
    ctx.translate(
      (Math.random() - 0.5) * state.shake * 2,
      (Math.random() - 0.5) * state.shake * 2
    );
  }

  // 1. Oversized Stadium Background Photography (bleeds past edges so directional pan never exposes black bars)
  const bleedW = w * 1.48;
  const bleedH = h * 1.32;
  const bleedX = -w * 0.24;
  const bleedY = -h * 0.16;

  if (bgImage && bgImage.complete && bgImage.naturalWidth > 0) {
    const ir = bgImage.naturalWidth / bgImage.naturalHeight;
    const cr = bleedW / bleedH;
    let dw = bleedW;
    let dh = bleedH;
    let dx = bleedX;
    let dy = bleedY;
    if (cr > ir) {
      dh = bleedW / ir;
      dy = bleedY + (bleedH - dh) * 0.42;
    } else {
      dw = bleedH * ir;
      dx = bleedX + (bleedW - dw) * 0.5;
    }
    ctx.drawImage(bgImage, dx, dy, dw, dh);
  } else {
    const fallbackGrad = ctx.createLinearGradient(0, bleedY, 0, bleedY + bleedH);
    fallbackGrad.addColorStop(0, '#0B1324');
    fallbackGrad.addColorStop(0.45, '#112536');
    fallbackGrad.addColorStop(1, '#0F3824');
    ctx.fillStyle = fallbackGrad;
    ctx.fillRect(bleedX, bleedY, bleedW, bleedH);
  }

  const topScrim = ctx.createLinearGradient(0, bleedY, 0, bleedY + bleedH);
  topScrim.addColorStop(0, 'rgba(6, 12, 24, 0.48)');
  topScrim.addColorStop(0.36, 'rgba(6, 12, 24, 0.14)');
  topScrim.addColorStop(0.44, stadium.outfieldTint);
  topScrim.addColorStop(1, 'rgba(6, 14, 20, 0.48)');
  ctx.fillStyle = topScrim;
  ctx.fillRect(bleedX, bleedY, bleedW, bleedH);

  // 2. Foreground mowed grass outfield
  const outfieldGrad = ctx.createLinearGradient(0, g.topY - 22, 0, h * 1.25);
  outfieldGrad.addColorStop(0, 'rgba(18, 66, 36, 0.0)');
  outfieldGrad.addColorStop(0.14, 'rgba(18, 68, 34, 0.52)');
  outfieldGrad.addColorStop(1, 'rgba(10, 42, 24, 0.92)');
  ctx.fillStyle = outfieldGrad;
  ctx.fillRect(bleedX, g.topY - 22, bleedW, h * 1.25 - (g.topY - 22));

  // Mowed stripes
  ctx.save();
  ctx.globalAlpha = 0.085;
  for (let i = -8; i <= 8; i++) {
    if (i % 2 === 0) continue;
    ctx.beginPath();
    ctx.moveTo(g.cx + i * 28, g.topY);
    ctx.lineTo(g.cx + (i + 1) * 28, g.topY);
    ctx.lineTo(g.cx + (i + 1) * 210, h * 1.2);
    ctx.lineTo(g.cx + i * 210, h * 1.2);
    ctx.closePath();
    ctx.fillStyle = '#D9F99D';
    ctx.fill();
  }
  ctx.restore();

  // 3. Illuminated Stadium Boundary Rope (pulses on FOUR / SIX!)
  drawBoundaryRope(ctx, g, state);

  // 4. Perspective 22-Yard Cricket Pitch
  drawPitch(ctx, g, stadium.pitchBase, stadium.pitchShade);

  // 5. Sightscreen backdrop
  drawSightscreen(ctx, g);

  // 6. Interactive Bowling Target Grid (bowling mode only)
  if (
    state.role === 'bowling' &&
    (state.phase === 'bowling_target' ||
      state.phase === 'bowling_side' ||
      state.phase === 'bowling_release')
  ) {
    drawBowlingTargetGrid(ctx, g, state);
  }

  // 7. Far-End Stumps
  drawStumps(ctx, g, 0.03, false, []);

  // 8. 2D Animated Umpire (idle / signaling sprites!)
  drawUmpire(ctx, g, state);

  // 9. Pitch Bounce Ring + Hawkeye Ground Prediction Line
  if (
    state.showBounceRing &&
    state.delivery &&
    (state.phase === 'flight' || (state.phase === 'runup' && state.role === 'batting'))
  ) {
    drawBounceRing(
      ctx,
      g,
      state.delivery,
      state.role,
      state.phase === 'flight' ? state.phaseProgress : 0,
      state.nowMs
    );
  }

  // 10. All 2D Animated Outfield Fielders (ready → sprint chase → heroic dive!)
  drawFielders(ctx, g, state);

  // 11. Realistic 2D Bowler (batting POV) OR Realistic 2D Front Batter + Rear Bowler (bowling POV)
  if (state.role === 'batting') {
    drawRealisticBowler(ctx, g, state);
  } else {
    drawBowlerPovBatsman(ctx, g, state);
    if (state.phase === 'flight' || state.phase === 'result') {
      drawBowlingPovBowler(ctx, g, state);
    }
  }

  // 12. Hawkeye Speed-Tracking Ribbon + Fast Ball Depth Streaks
  if (state.delivery && state.phase === 'flight') {
    drawHawkeyeTrail(ctx, g, state.delivery, state.role, state.phaseProgress);
    if (state.delivery.speedKph >= 124 && state.role === 'batting') {
      drawSpeedStreaks(ctx, w, h, state.phaseProgress, state.delivery.speedKph);
    }
  }

  // 13. Cricket Ball + Outfield Fielding Return Throw
  drawBall(ctx, g, state);

  // 14. Near-end stumps shatter particles + Bowling POV foreground bowler during aim/runup
  if (state.stumpsBroken || state.role === 'bowling') {
    drawStumps(ctx, g, state.role === 'bowling' ? 0.85 : 0.99, state.stumpsBroken, state.stumpDebris);
  }
  if (
    state.role === 'bowling' &&
    state.phase !== 'flight' &&
    state.phase !== 'result'
  ) {
    drawBowlingPovBowler(ctx, g, state);
  }

  // 15. First-Person Willow Bat Swing Slash Arc
  if (state.role === 'batting' && state.swingAnimProgress > 0 && state.swingAnimProgress < 1) {
    drawFirstPersonBatSlash(ctx, w, h, state);
  }

  // 16. Floating Hawkeye Pitch Bounce Readout (Batting POV; clean unobstructed pitch in Bowling flight)
  if (
    state.delivery &&
    ((state.role === 'batting' && (state.phase === 'flight' || state.phase === 'result')) ||
      (state.role === 'bowling' && state.phase === 'result'))
  ) {
    drawHawkeyeBadge(ctx, g, state.delivery, state.role, state.outcome);
  }

  // 17. Impact & Turf Particles
  for (const p of state.particles) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 18. Sweet-spot / Boundary Flash
  if (state.flashAlpha > 0.01) {
    ctx.fillStyle =
      state.umpireSignal === 'six'
        ? `rgba(255, 194, 15, ${state.flashAlpha * 0.22})`
        : `rgba(120, 255, 6, ${state.flashAlpha * 0.22})`;
    ctx.fillRect(0, 0, w, h);
  }

  ctx.restore();
}

function drawBoundaryRope(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const isFour = state.phase === 'result' && state.outcome?.isFour;
  const isSix = state.phase === 'result' && state.outcome?.isSix;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(g.cx, g.topY + 12, g.w * 0.48, 22, 0, Math.PI, Math.PI * 2);
  ctx.lineWidth = isFour || isSix ? 4 : 2;
  ctx.strokeStyle = isSix
    ? '#FFC20F'
    : isFour
      ? '#78FF06'
      : 'rgba(255, 255, 255, 0.34)';
  if (isFour || isSix) {
    ctx.shadowColor = isSix ? '#FFC20F' : '#78FF06';
    ctx.shadowBlur = 18;
  }
  ctx.stroke();
  ctx.restore();
}

function drawSightscreen(ctx: CanvasRenderingContext2D, g: PitchGeom) {
  const sw = Math.min(g.w * 0.22, 220);
  const sh = Math.min(g.h * 0.09, 64);
  const sx = g.cx - sw * 0.5;
  const sy = g.topY - sh + 2;

  ctx.save();
  ctx.fillStyle = 'rgba(241, 245, 249, 0.24)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(sx, sy, sw, sh, 4);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawPitch(ctx: CanvasRenderingContext2D, g: PitchGeom, baseColor: string, shadeColor: string) {
  const tl = projectPitch(g, -0.82, 0.0);
  const tr = projectPitch(g, 0.82, 0.0);
  const br = projectPitch(g, 0.82, 1.08);
  const bl = projectPitch(g, -0.82, 1.08);

  ctx.beginPath();
  ctx.moveTo(tl.px - 4, tl.py);
  ctx.lineTo(tr.px + 4, tr.py);
  ctx.lineTo(br.px + 12, br.py);
  ctx.lineTo(bl.px - 12, bl.py);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fill();

  const pg = ctx.createLinearGradient(0, tl.py, 0, bl.py);
  pg.addColorStop(0, shadeColor);
  pg.addColorStop(0.55, baseColor);
  pg.addColorStop(1, shadeColor);
  ctx.beginPath();
  ctx.moveTo(tl.px, tl.py);
  ctx.lineTo(tr.px, tr.py);
  ctx.lineTo(br.px, br.py);
  ctx.lineTo(bl.px, bl.py);
  ctx.closePath();
  ctx.fillStyle = pg;
  ctx.fill();

  ctx.save();
  ctx.globalAlpha = 0.14;
  ctx.fillStyle = '#3B2F1F';
  const wear1 = projectPitch(g, -0.18, 0.80);
  const wear2 = projectPitch(g, 0.20, 0.14);
  ctx.beginPath();
  ctx.ellipse(wear1.px, wear1.py, 32 * wear1.scale, 10 * wear1.scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(wear2.px, wear2.py, 18 * wear2.scale, 6 * wear2.scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const goodStart = projectPitch(g, -0.82, 0.52);
  const goodEnd = projectPitch(g, 0.82, 0.52);
  const fullStart = projectPitch(g, -0.82, 0.74);
  const fullEnd = projectPitch(g, 0.82, 0.74);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.setLineDash([6, 8]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(goodStart.px, goodStart.py);
  ctx.lineTo(goodEnd.px, goodEnd.py);
  ctx.moveTo(fullStart.px, fullStart.py);
  ctx.lineTo(fullEnd.px, fullEnd.py);
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = 'rgba(255,255,255,0.88)';
  ctx.lineWidth = 2;
  const fL = projectPitch(g, -0.70, 0.08);
  const fR = projectPitch(g, 0.70, 0.08);
  ctx.beginPath();
  ctx.moveTo(fL.px, fL.py);
  ctx.lineTo(fR.px, fR.py);
  ctx.stroke();

  const nL = projectPitch(g, -0.82, 0.90);
  const nR = projectPitch(g, 0.82, 0.90);
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(nL.px, nL.py);
  ctx.lineTo(nR.px, nR.py);
  ctx.stroke();

  const rL1 = projectPitch(g, -0.58, 0.90);
  const rL2 = projectPitch(g, -0.58, 1.05);
  const rR1 = projectPitch(g, 0.58, 0.90);
  const rR2 = projectPitch(g, 0.58, 1.05);
  ctx.beginPath();
  ctx.moveTo(rL1.px, rL1.py);
  ctx.lineTo(rL2.px, rL2.py);
  ctx.moveTo(rR1.px, rR1.py);
  ctx.lineTo(rR2.px, rR2.py);
  ctx.stroke();

  const wL1 = projectPitch(g, -0.70, 0.86);
  const wL2 = projectPitch(g, -0.70, 1.02);
  const wR1 = projectPitch(g, 0.70, 0.86);
  const wR2 = projectPitch(g, 0.70, 1.02);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.beginPath();
  ctx.moveTo(wL1.px, wL1.py);
  ctx.lineTo(wL2.px, wL2.py);
  ctx.moveTo(wR1.px, wR1.py);
  ctx.lineTo(wR2.px, wR2.py);
  ctx.stroke();
}

function drawBowlingTargetGrid(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const zones: { z0: number; z1: number; label: string; color: string }[] = [
    { z0: 0.35, z1: 0.52, label: 'SHORT', color: 'rgba(255, 87, 34, 0.14)' },
    { z0: 0.52, z1: 0.74, label: 'GOOD', color: 'rgba(120, 255, 6, 0.12)' },
    { z0: 0.74, z1: 0.88, label: 'FULL', color: 'rgba(56, 189, 248, 0.14)' },
    { z0: 0.88, z1: 0.97, label: 'YORKER', color: 'rgba(255, 194, 15, 0.20)' },
  ];

  const isReleasePhase = state.phase === 'bowling_release';
  ctx.save();
  ctx.globalAlpha = isReleasePhase ? 0.52 : 1.0;

  for (const zn of zones) {
    const sz0 = bowlingScreenZ(zn.z0);
    const sz1 = bowlingScreenZ(zn.z1);
    const a = projectPitch(g, -0.72, sz0);
    const b = projectPitch(g, 0.72, sz0);
    const c = projectPitch(g, 0.72, sz1);
    const d = projectPitch(g, -0.72, sz1);
    ctx.beginPath();
    ctx.moveTo(a.px, a.py);
    ctx.lineTo(b.px, b.py);
    ctx.lineTo(c.px, c.py);
    ctx.lineTo(d.px, d.py);
    ctx.closePath();
    ctx.fillStyle = zn.color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (!isReleasePhase) {
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(zn.label, (a.px + d.px) * 0.5 - 8, (a.py + d.py) * 0.5 + 3);
    }
  }

  if (!isReleasePhase) {
    // OFF / LEG crease markers consistent with opponentHandedness and bowling view orientation
    const offViewSign = worldPitchXToViewX(state.opponentHandedness === 'RHB' ? 1 : -1, 'bowling');
    const offEdge = projectPitch(g, offViewSign * 0.88, bowlingScreenZ(0.86));
    const legEdge = projectPitch(g, -offViewSign * 0.88, bowlingScreenZ(0.86));
    ctx.fillStyle = 'rgba(120, 255, 6, 0.78)';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('OFF', offEdge.px, offEdge.py - 8);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.78)';
    ctx.fillText('LEG', legEdge.px, legEdge.py - 8);
  }

  if (state.hoverX !== null && state.hoverZ !== null && state.phase === 'bowling_target') {
    const hp = projectPitch(g, worldPitchXToViewX(state.hoverX, 'bowling'), bowlingScreenZ(state.hoverZ));
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(hp.px, hp.py, 18 * hp.scale, 7 * hp.scale, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  const tp = projectPitch(g, worldPitchXToViewX(state.targetX, 'bowling'), bowlingScreenZ(state.targetZ));
  const pulse = 1 + Math.sin(state.nowMs * 0.008) * 0.14;
  ctx.strokeStyle = isReleasePhase ? '#38BDF8' : '#78FF06';
  ctx.lineWidth = 2.6;
  ctx.shadowColor = isReleasePhase ? '#38BDF8' : '#78FF06';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.ellipse(tp.px, tp.py, 22 * tp.scale * pulse, 8.2 * tp.scale * pulse, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = isReleasePhase ? '#38BDF8' : '#78FF06';
  ctx.beginPath();
  ctx.ellipse(tp.px, tp.py, 5.5 * tp.scale, 2.6 * tp.scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBounceRing(
  ctx: CanvasRenderingContext2D,
  g: PitchGeom,
  delivery: DeliverySpec,
  role: InningsRole,
  progress: number,
  nowMs: number
) {
  const visualBounceZ = role === 'bowling' ? bowlingScreenZ(delivery.bounceZ) : delivery.bounceZ;
  const bounceProg =
    role === 'bowling'
      ? Math.max(0.20, Math.min(0.95, (delivery.bounceZ - 0.14) / 0.86))
      : Math.max(0.4, delivery.bounceZ);
  const pos = projectPitch(g, worldPitchXToViewX(delivery.bounceX, role), visualBounceZ);
  const distToBounce = Math.max(0, 1 - progress / bounceProg);
  const ringScale = 0.62 + distToBounce * 1.15;
  const rx = 25 * pos.scale * ringScale;
  const ry = 9 * pos.scale * ringScale;
  const ringColor = role === 'bowling' ? '#38BDF8' : delivery.color;

  ctx.save();
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 2.8;
  ctx.globalAlpha = 0.95;
  ctx.shadowColor = ringColor;
  ctx.shadowBlur = 12;
  ctx.beginPath();
  ctx.ellipse(pos.px, pos.py, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = ringColor;
  ctx.globalAlpha = 0.30 + Math.sin(nowMs * 0.012) * 0.09;
  ctx.beginPath();
  ctx.ellipse(pos.px, pos.py, 11 * pos.scale, 4 * pos.scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws the smooth Hawkeye ball-speed tracking ribbon following the exact delivery arc!
 */
function drawHawkeyeTrail(
  ctx: CanvasRenderingContext2D,
  g: PitchGeom,
  d: DeliverySpec,
  role: InningsRole,
  progress: number
) {
  const steps = 18;
  const pts: { px: number; py: number; scale: number }[] = [];
  const startT = Math.max(0, progress - 0.52);
  for (let i = 0; i <= steps; i++) {
    const t = startT + ((progress - startT) * i) / steps;
    pts.push(sampleFlightBallPos(g, d, role, t));
  }
  if (pts.length < 2) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const alpha = (i / pts.length) * 0.72;
    ctx.strokeStyle = d.color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = Math.max(1.5, 11 * b.scale * (i / pts.length));
    ctx.beginPath();
    ctx.moveTo(a.px, a.py);
    ctx.lineTo(b.px, b.py);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSpeedStreaks(ctx: CanvasRenderingContext2D, w: number, h: number, prog: number, speedKph: number) {
  const intensity = Math.min(1, (speedKph - 120) / 30) * (0.28 + prog * 0.65);
  ctx.save();
  ctx.strokeStyle = `rgba(255, 255, 255, ${intensity * 0.42})`;
  ctx.lineWidth = 1.8;
  for (let i = 0; i < 10; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x1 = w * 0.5 + side * (w * 0.22 + (i * 41) % (w * 0.24));
    const y1 = h * (0.26 + ((i * 0.13 + prog * 0.9) % 0.6));
    const len = 42 + prog * 64;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 + side * len * 0.65, y1 + len * 0.55);
    ctx.stroke();
  }
  ctx.restore();
}

function drawHawkeyeBadge(
  ctx: CanvasRenderingContext2D,
  g: PitchGeom,
  d: DeliverySpec,
  role: InningsRole,
  outcome: ShotOutcome | null
) {
  const visualBounceZ = role === 'bowling' ? bowlingScreenZ(d.bounceZ) : d.bounceZ;
  const bp = projectPitch(g, worldPitchXToViewX(d.bounceX, role), visualBounceZ);
  const bx = Math.max(85, Math.min(g.w - 85, bp.px + 42));
  const by = Math.max(g.topY + 20, Math.min(g.botY - 60, bp.py - 12));
  const move = Math.abs(d.spinTurn) > 0.08 ? 'TURN' : Math.abs(d.swingAmount) > 0.08 ? 'SWING' : 'SEAM';
  const text = outcome && outcome.exitSpeedKph > 0
    ? `${d.speedKph} → ${outcome.exitSpeedKph} KPH`
    : `${d.speedKph} KPH · ${move}`;

  ctx.save();
  ctx.font = '700 10px "JetBrains Mono", monospace';
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(9, 15, 27, 0.78)';
  ctx.strokeStyle = d.color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(bx - tw * 0.5 - 8, by - 10, tw + 16, 18, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#F8FAFC';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx, by - 1);
  ctx.restore();
}

/**
 * Draws a three-quarter rear/inward fielding crouch for ring fielders in Bowling POV
 * so they realistically face the far-end batsman and play area rather than staring at the camera.
 */
function drawRearOrientedFielder(
  ctx: CanvasRenderingContext2D,
  fx: number,
  fy: number,
  scale: number,
  bob: number,
  faceDirX: number, // -1 = looking toward left-center (batter), +1 = looking toward right-center
  isThrowing: boolean
) {
  const h = 64 * scale;
  const dir = faceDirX >= 0 ? 1 : -1;
  ctx.save();
  ctx.translate(fx, fy + bob);
  ctx.scale(dir, 1);

  // Legs in wide athletic ready crouch
  ctx.strokeStyle = '#0F172A';
  ctx.fillStyle = '#1E293B';
  ctx.lineWidth = Math.max(1.2, 2.2 * scale);

  ctx.beginPath();
  ctx.roundRect(-11 * scale, -h * 0.44, 8.5 * scale, h * 0.42, 3 * scale);
  ctx.roundRect(2.5 * scale, -h * 0.44, 8.5 * scale, h * 0.42, 3 * scale);
  ctx.fill();
  ctx.stroke();

  // White spikes
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(-12 * scale, -4.5 * scale, 9.5 * scale, 4.5 * scale);
  ctx.fillRect(2.5 * scale, -4.5 * scale, 9.5 * scale, 4.5 * scale);

  // Torso (rear-angled dark jersey with lime shoulder trim)
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.roundRect(-12 * scale, -h * 0.80, 24 * scale, h * 0.40, 5 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#78FF06';
  ctx.fillRect(-11 * scale, -h * 0.80, 6 * scale, h * 0.08);
  ctx.fillRect(5 * scale, -h * 0.80, 6 * scale, h * 0.08);

  // Arms ready/throwing toward batter's crease
  ctx.strokeStyle = '#E5A97C';
  ctx.lineWidth = 4.2 * scale;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-11 * scale, -h * 0.72);
  ctx.lineTo(-14 * scale, -h * 0.48);
  ctx.moveTo(11 * scale, -h * 0.72);
  if (isThrowing) {
    ctx.lineTo(18 * scale, -h * 0.92);
  } else {
    ctx.lineTo(14 * scale, -h * 0.48);
  }
  ctx.stroke();

  // Cap & head turned inward toward batter
  ctx.fillStyle = '#D99B6C';
  ctx.beginPath();
  ctx.arc(1.5 * scale, -h * 0.89, 7 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(1 * scale, -h * 0.91, 7.4 * scale, Math.PI * 0.9, Math.PI * 2.1);
  ctx.fill();
  // Peak angled slightly toward batter/center
  ctx.fillRect(2 * scale, -h * 0.92, 9 * scale, 2.5 * scale);

  ctx.restore();
}

/**
 * Broadcast fielders with consistent visible roster (zero pop-in / teleportation):
 * - Batting POV: 5 well-spaced fielders around the ring/outfield facing the batter.
 * - Bowling POV: 5 fielders positioned around the far batsman facing INWARD/UP-PITCH toward the batsman.
 * - Single-chaser ball interception, diving catch/save, return throw to keeper/bowler, and smooth return to base.
 */
function drawFielders(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const sprites = getCachedBowlerSprites();
  const readySprite = sprites.fielder_ready;
  const runSprite = sprites.fielder_run;
  const diveSprite = sprites.fielder_dive;

  const activeHand = state.role === 'batting' ? state.handedness : state.opponentHandedness;
  const sharedField = buildSharedFieldState({
    fieldPreset: state.fieldPreset,
    handedness: activeHand,
    role: state.role,
    phase: state.phase,
  });
  const chaseActive = state.phase === 'result' && Boolean(state.outcome && state.outcome.distanceM > 4);
  const shotEnd =
    chaseActive && state.outcome
      ? computeShotEndpoint(g, state.outcome, state.role, state.delivery)
      : null;

  interface BaseFielder {
    idx: number;
    id: string;
    name: string;
    side: 'OFF' | 'LEG' | 'STRAIGHT';
    worldX: number;
    worldZ: number;
    fx: number;
    fy: number;
    visible: boolean;
    facingBatterUpPitch: boolean;
  }

  const baseCoords: BaseFielder[] = sharedField.fielders.map((sf, idx) => {
    const proj = projectSharedFielderToPitchCanvas(sf, g, state.role, projectPitch);
    // Keep every active fielder from the shared preset visible across both views
    return {
      idx,
      id: sf.id,
      name: sf.name,
      side: sf.side,
      worldX: sf.worldX,
      worldZ: sf.worldZ,
      fx: proj.px,
      fy: proj.py,
      visible: sf.active,
      facingBatterUpPitch: proj.facingUpPitch,
    };
  });

  // Choose single chaser strictly among visible fielders nearest the shot landing area
  let chaserIdx = -1;
  let bestDist = Infinity;
  if (chaseActive && shotEnd) {
    const targetYClamped = Math.max(g.topY + 12, Math.min(g.botY - 56, shotEnd.groundEndY));
    for (const b of baseCoords) {
      if (!b.visible) continue;
      const dist = Math.hypot(shotEnd.endX - b.fx, targetYClamped - b.fy);
      if (dist < bestDist) {
        bestDist = dist;
        chaserIdx = b.idx;
      }
    }
  }

  // Sort back-to-front so closer fielders overlap farther ones cleanly
  const visibleList = baseCoords.filter((b) => b.visible).sort((a, b) => a.fy - b.fy);

  for (const base of visibleList) {
    let fx = base.fx;
    let fy = base.fy;
    let sprite = readySprite;
    let flipX = false;
    let useRearPose = state.role === 'bowling' && base.facingBatterUpPitch;
    let isThrowing = false;
    let isDiving = false;

    // Natural athletic idle breathing + subtle pre-delivery trigger step just before impact
    const idleFreq = state.nowMs * 0.0042 + base.idx * 1.4;
    const preDeliveryCoil =
      state.phase === 'flight' ? Math.sin(Math.min(1, state.phaseProgress) * Math.PI) * 1.6 : 0;
    let bob = Math.sin(idleFreq) * 1.1 + preDeliveryCoil;

    // Idle orientation: face inward toward the batter's crease / play area (never track flying ball mid-pitch)
    const batterScreenPos = projectPitch(g, 0, state.role === 'batting' ? 0.92 : 0.08);
    const inwardSign = batterScreenPos.px >= base.fx ? 1 : -1;
    if (!useRearPose) {
      flipX = inwardSign < 0;
    }

    if (chaseActive && shotEnd && state.outcome) {
      const t = Math.min(1, state.phaseProgress);
      const isChaser = base.idx === chaserIdx;
      const o = state.outcome;
      const rawTargetX = shotEnd.endX;
      const rawTargetY = Math.max(g.topY + 14, Math.min(g.botY - 58, shotEnd.groundEndY));

      if (isChaser) {
        const dx = rawTargetX - base.fx;
        const dy = rawTargetY - base.fy;

        if (o.isSix) {
          // Track ball cleanly toward rope then stop and watch it sail into the stands
          const trackFrac = Math.min(0.45, (1 - Math.pow(1 - Math.min(1, t / 0.52), 1.6)) * 0.45);
          fx = base.fx + dx * trackFrac;
          fy = base.fy + dy * trackFrac * 0.45;
          useRearPose = false;
          if (t < 0.52) {
            sprite = runSprite ?? readySprite;
            flipX = dx >= 0; // runSprite natively faces left
            bob = -Math.abs(Math.sin(t * Math.PI * 6)) * 3.5;
          } else {
            sprite = readySprite;
            flipX = dx < 0;
            bob = 0;
          }
        } else if (o.dismissal === 'CAUGHT') {
          // Sprint to catch point, dive/grab at t = 0.46..0.72, then stand holding the catch
          const moveT = Math.min(1, t / 0.54);
          const easeMove = 1 - Math.pow(1 - moveT, 1.5);
          fx = base.fx + dx * easeMove;
          fy = base.fy + dy * easeMove;
          useRearPose = false;

          if (t >= 0.46 && t <= 0.72) {
            sprite = diveSprite ?? runSprite ?? readySprite;
            flipX = dx < 0; // diveSprite natively faces right
            bob = -Math.sin(((t - 0.46) / 0.26) * Math.PI) * 11;
            isDiving = true;
          } else if (t < 0.46) {
            sprite = runSprite ?? readySprite;
            flipX = dx >= 0;
            bob = -Math.abs(Math.sin(t * Math.PI * 7)) * 4.5;
          } else {
            sprite = readySprite;
            flipX = batterScreenPos.px < fx;
            bob = -Math.abs(Math.sin((t - 0.72) * Math.PI * 4)) * 2.5;
          }
        } else if (o.isFour) {
          // Sprint toward boundary intercept and dive just short as the ball races past
          const sideGap = base.fx >= rawTargetX ? 24 : -24;
          const stopX = Math.max(g.w * 0.08, Math.min(g.w * 0.92, rawTargetX + sideGap));
          const stopY = Math.min(g.botY - 54, rawTargetY + 14);
          const chaseDx = stopX - base.fx;
          const chaseT = Math.min(1, t / 0.72);
          const easeChase = 1 - Math.pow(1 - chaseT, 1.5);
          fx = base.fx + chaseDx * easeChase;
          fy = base.fy + (stopY - base.fy) * easeChase;
          useRearPose = false;

          if (t > 0.48 && t < 0.78) {
            sprite = diveSprite ?? runSprite ?? readySprite;
            flipX = chaseDx < 0;
            bob = -Math.sin(((t - 0.48) / 0.30) * Math.PI) * 8.5;
            isDiving = true;
          } else if (t <= 0.48) {
            sprite = runSprite ?? readySprite;
            flipX = chaseDx >= 0;
            bob = -Math.abs(Math.sin(t * Math.PI * 7)) * 4.5;
          } else {
            sprite = readySprite;
            flipX = batterScreenPos.px < fx;
            bob = 0;
          }
        } else {
          // Complete 4-stage ground fielding cycle: Intercept -> Gather -> Throw to Keeper/Bowler -> Return to Base
          if (t < 0.50) {
            const u = t / 0.50;
            const ease = 1 - Math.pow(1 - u, 1.55);
            fx = base.fx + dx * ease;
            fy = base.fy + dy * ease;
            useRearPose = false;
            sprite = runSprite ?? readySprite;
            flipX = dx >= 0;
            bob = -Math.abs(Math.sin(u * Math.PI * 4.5)) * 4.5;
          } else if (t < 0.64) {
            fx = rawTargetX;
            fy = rawTargetY;
            useRearPose = false;
            sprite = readySprite;
            flipX = batterScreenPos.px < fx;
            bob = 3.5; // Low gather crouch
          } else if (t < 0.78) {
            fx = rawTargetX;
            fy = rawTargetY;
            const throwDirX = g.cx - fx;
            if (state.role === 'batting' || fy < batterScreenPos.py) {
              useRearPose = false;
              sprite = readySprite;
              flipX = throwDirX < 0;
            } else {
              useRearPose = true;
              isThrowing = true;
              flipX = throwDirX < 0;
            }
            bob = -Math.sin(((t - 0.64) / 0.14) * Math.PI) * 4;
          } else {
            // Smooth jog back toward base fielding position (zero snap!)
            const retU = (t - 0.78) / 0.22;
            const easeRet = 1 - Math.pow(1 - retU, 1.4);
            const retX = rawTargetX + (base.fx - rawTargetX) * easeRet;
            const retY = rawTargetY + (base.fy - rawTargetY) * easeRet;
            const backDx = base.fx - rawTargetX;
            fx = retX;
            fy = retY;
            useRearPose = false;
            sprite = retU > 0.88 ? readySprite : (runSprite ?? readySprite);
            flipX = retU > 0.88 ? inwardSign < 0 : backDx >= 0;
            bob = retU > 0.88 ? 0 : -Math.abs(Math.sin(retU * Math.PI * 2.5)) * 2.8;
          }
        }
      } else {
        // Non-chaser fielders: subtle alert weight shift or minimal backup without sliding across screen
        const backupShift =
          !o.isSix && (o.isFour || o.distanceM > 32)
            ? Math.sin(Math.min(1, t) * Math.PI) * 8 * (rawTargetX >= base.fx ? 1 : -1)
            : 0;
        fx = base.fx + backupShift;
      }
    }

    const s =
      state.role === 'bowling' && base.facingBatterUpPitch
        ? 0.44 + (fy - g.topY) * 0.0014
        : 0.54 + (fy - g.topY) * 0.0034;

    // Ground shadow
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.beginPath();
    ctx.ellipse(fx, fy + 2, (isDiving ? 26 : 13) * s, 4.2 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    if (useRearPose) {
      drawRearOrientedFielder(ctx, fx, fy, s, bob, inwardSign, isThrowing);
    } else if (sprite) {
      const targetH = (isDiving ? 52 : 68) * s;
      const targetW = (sprite.w / sprite.h) * targetH;
      ctx.save();
      ctx.translate(fx, fy + bob);
      if (flipX) ctx.scale(-1, 1);
      ctx.drawImage(sprite.canvas, -targetW * 0.5, -targetH, targetW, targetH);
      ctx.restore();
    } else {
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(fx - 6 * s, fy - 24 * s, 12 * s, 24 * s);
    }

    if (state.showFieldDebug) {
      ctx.save();
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      const label = `${base.id} ${base.side}`;
      const tw = ctx.measureText(label).width + 8;
      ctx.fillStyle = 'rgba(9, 15, 27, 0.85)';
      ctx.fillRect(fx - tw * 0.5, fy - 42 * s - 12, tw, 12);
      ctx.fillStyle = '#78FF06';
      ctx.fillText(label, fx, fy - 42 * s - 3);
      ctx.restore();
    }
  }
}

function drawStumps(
  ctx: CanvasRenderingContext2D,
  g: PitchGeom,
  z: number,
  broken: boolean,
  debris: StumpDebris[]
) {
  const stumpPositions = [-0.19, 0, 0.19];
  const baseH = z > 0.5 ? 64 : 38;

  if (broken && z > 0.5) {
    stumpPositions.forEach((sx, idx) => {
      const p = projectPitch(g, sx, z);
      const sh = baseH * p.scale;
      ctx.save();
      ctx.translate(p.px, p.py);
      ctx.rotate(idx === 0 ? -0.22 : idx === 2 ? 0.52 : -0.34);
      ctx.fillStyle = '#F3D299';
      ctx.fillRect(-2.6 * p.scale, -sh, 5.2 * p.scale, sh);
      ctx.fillStyle = '#C69754';
      ctx.fillRect(0.6 * p.scale, -sh, 2 * p.scale, sh);
      ctx.restore();
    });
    for (const d of debris) {
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.rot);
      ctx.fillStyle = d.color;
      ctx.fillRect(-d.w / 2, -d.h / 2, d.w, d.h);
      ctx.restore();
    }
    return;
  }

  for (const sx of stumpPositions) {
    const p = projectPitch(g, sx, z);
    const sh = baseH * p.scale;
    const sw = (z > 0.5 ? 5.2 : 3.4) * p.scale;

    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(p.px, p.py + 2, sw * 1.1, 2.5 * p.scale, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = z > 0.5 ? 'rgba(243, 210, 153, 0.9)' : '#F3D299';
    ctx.fillRect(p.px - sw / 2, p.py - sh, sw, sh);
    ctx.fillStyle = '#C69754';
    ctx.fillRect(p.px, p.py - sh, sw / 2, sh);
  }

  const leftTop = projectPitch(g, stumpPositions[0], z);
  const rightTop = projectPitch(g, stumpPositions[2], z);
  const sh = baseH * leftTop.scale;
  ctx.fillStyle = '#FF5722';
  ctx.fillRect(leftTop.px - 2, leftTop.py - sh - 3, rightTop.px - leftTop.px + 4, 3.2 * leftTop.scale);
}

/**
 * Event-driven International Cricket Umpire with distinct, unambiguous animations for all 6 signals:
 * - 'idle': calm clasped stance (used for Dot Balls & normal runs)
 * - 'six': both arms raised vertically above head
 * - 'four': one arm waving rhythmically horizontally across chest
 * - 'out': one arm raised vertically with single index finger extended
 * - 'noball': one arm extended horizontally straight out
 * - 'wide': both arms extended horizontally straight out
 */
function drawUmpire(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const sprites = getCachedBowlerSprites();
  const sig = state.umpireSignal;
  const pos = projectPitch(g, state.role === 'batting' ? -0.58 : -0.82, state.role === 'batting' ? 0.045 : 0.055);
  const s = pos.scale * (state.role === 'batting' ? 1.95 : 2.15);
  const x = pos.px;
  const y = pos.py;
  const idleSway = sig === 'idle' ? Math.sin(state.nowMs * 0.003) * 0.6 : 0;

  // In Bowling POV behind-the-bowler run-up, draw a crisp rear-view non-striker end umpire beside the stumps
  // who smoothly glides off past the camera on release so flight stays 100% unobstructed.
  if (
    state.role === 'bowling' &&
    (state.phase === 'bowling_target' || state.phase === 'bowling_release')
  ) {
    const runupP = Math.max(0, Math.min(1, state.bowlingRunupProgress ?? 0));
    const fadeOut = state.phase === 'bowling_release' ? Math.max(0, 1 - Math.max(0, (runupP - 0.72) / 0.28)) : 1;
    if (fadeOut > 0.04) {
      const upPos = projectPitch(g, state.bowlingSide === 'over' ? 0.14 : -0.14, 0.77);
      const us = upPos.scale * 1.12;
      const uh = 56 * us;
      ctx.save();
      ctx.globalAlpha = fadeOut * 0.86;
      ctx.translate(upPos.px, upPos.py);
      // Shadow
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath();
      ctx.ellipse(0, 2, 12 * us, 4 * us, 0, 0, Math.PI * 2);
      ctx.fill();
      // Rear trousers
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.roundRect(-8 * us, -uh * 0.43, 6.8 * us, uh * 0.41, 2 * us);
      ctx.roundRect(1.2 * us, -uh * 0.43, 6.8 * us, uh * 0.41, 2 * us);
      ctx.fill();
      // White umpire coat
      ctx.fillStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.roundRect(-9.5 * us, -uh * 0.76, 19 * us, uh * 0.36, 4 * us);
      ctx.fill();
      // Hands clasped behind back
      ctx.fillStyle = '#CBD5E1';
      ctx.beginPath();
      ctx.arc(0, -uh * 0.47, 3.2 * us, 0, Math.PI * 2);
      ctx.fill();
      // Sun hat (rear)
      ctx.fillStyle = '#F8FAFC';
      ctx.beginPath();
      ctx.ellipse(0, -uh * 0.86, 10.5 * us, 3.2 * us, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-5.5 * us, -uh * 0.96, 11 * us, 7 * us, 3 * us);
      ctx.fill();
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(-5.3 * us, -uh * 0.89, 10.6 * us, 2 * us);
      ctx.restore();
    }
  }

  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.beginPath();
  ctx.ellipse(x, y + 1.5, 13 * s, 4.2 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  if (sig === 'idle') {
    const idleSprite = sprites.umpire_idle;
    if (idleSprite) {
      const targetH = 56 * s;
      const targetW = (idleSprite.w / idleSprite.h) * targetH;
      ctx.save();
      ctx.translate(x, y + idleSway);
      ctx.drawImage(idleSprite.canvas, -targetW * 0.5, -targetH, targetW, targetH);
      ctx.restore();
      return;
    }
  }

  // Smoothly animate signal extension (0 -> 1 over first ~0.32s of result phase)
  const raise = Math.min(1, Math.max(0.08, state.umpireAnim * 3.1));
  const h = 56 * s;
  const shY = -h * 0.71;
  const shSpread = 8.5 * s;

  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Trousers
  ctx.fillStyle = '#334155';
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(1, 1.3 * s);
  ctx.beginPath();
  ctx.roundRect(-7.5 * s, -h * 0.42, 6.4 * s, h * 0.40, 2 * s);
  ctx.roundRect(1.1 * s, -h * 0.42, 6.4 * s, h * 0.40, 2 * s);
  ctx.fill();
  ctx.stroke();

  // Shoes
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(-8.2 * s, -3 * s, 7.2 * s, 3 * s);
  ctx.fillRect(1.0 * s, -3 * s, 7.2 * s, 3 * s);

  // White umpire coat & tie
  ctx.fillStyle = '#F8FAFC';
  ctx.beginPath();
  ctx.roundRect(-9 * s, -h * 0.75, 18 * s, h * 0.36, 3.5 * s);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#1E3A8A';
  ctx.beginPath();
  ctx.moveTo(-1.4 * s, -h * 0.74);
  ctx.lineTo(1.4 * s, -h * 0.74);
  ctx.lineTo(1.0 * s, -h * 0.56);
  ctx.lineTo(0, -h * 0.52);
  ctx.lineTo(-1.0 * s, -h * 0.56);
  ctx.closePath();
  ctx.fill();

  const drawArm = (side: -1 | 1, elbowX: number, elbowY: number, handX: number, handY: number, mode: 'palm' | 'finger') => {
    const sx = side * shSpread;
    // White sleeve to elbow
    ctx.strokeStyle = '#F8FAFC';
    ctx.lineWidth = 4.6 * s;
    ctx.beginPath();
    ctx.moveTo(sx, shY);
    ctx.lineTo(elbowX, elbowY);
    ctx.stroke();
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = Math.max(0.8, 1.0 * s);
    ctx.stroke();

    // Forearm to hand
    ctx.strokeStyle = '#E5A97C';
    ctx.lineWidth = 3.4 * s;
    ctx.beginPath();
    ctx.moveTo(elbowX, elbowY);
    ctx.lineTo(handX, handY);
    ctx.stroke();

    // Hand / Finger detail
    ctx.fillStyle = '#E5A97C';
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = Math.max(0.8, 0.9 * s);
    if (mode === 'finger') {
      // Closed fist + single vertical index finger pointing straight up!
      ctx.beginPath();
      ctx.arc(handX, handY, 2.7 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#FDE68A';
      ctx.lineWidth = 2.6 * s;
      ctx.beginPath();
      ctx.moveTo(handX, handY - 1.5 * s);
      ctx.lineTo(handX, handY - 9.5 * s);
      ctx.stroke();
      ctx.strokeStyle = '#E5A97C';
      ctx.lineWidth = 1.9 * s;
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(handX, handY, 2.8 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  };

  if (sig === 'six') {
    // Both arms raised straight vertically overhead
    const lAng = Math.PI * 0.5 - raise * Math.PI * 0.96; // side down -> straight up
    const armLen = 19 * s;
    const lx = -shSpread + Math.sin(lAng) * -armLen * 0.25 - (1 - raise) * 4 * s;
    const ly = shY - raise * armLen + (1 - raise) * 12 * s;
    const rx = shSpread + Math.sin(lAng) * armLen * 0.25 + (1 - raise) * 4 * s;
    const ry = ly;
    drawArm(-1, -shSpread - 3 * s, shY - raise * 8 * s + (1 - raise) * 6 * s, lx, ly, 'palm');
    drawArm(1, shSpread + 3 * s, shY - raise * 8 * s + (1 - raise) * 6 * s, rx, ry, 'palm');
  } else if (sig === 'four') {
    // Left arm down, right arm extended out & waving horizontally across chest!
    drawArm(-1, -shSpread - 2 * s, shY + 8 * s, -shSpread - 1 * s, shY + 15 * s, 'palm');
    const wave = Math.sin(state.umpireAnim * Math.PI * 5.5);
    const rx = shSpread + (11 + wave * 9) * s * raise;
    const ry = shY + 1.5 * s - Math.abs(wave) * 2.5 * s;
    drawArm(1, shSpread + 9 * s * raise, shY + 2 * s, rx, ry, 'palm');
  } else if (sig === 'out') {
    // Left arm down, right arm raised vertically with ONE index finger pointing up!
    drawArm(-1, -shSpread - 2 * s, shY + 8 * s, -shSpread - 1 * s, shY + 15 * s, 'palm');
    const ry = shY - raise * 18 * s + (1 - raise) * 12 * s;
    drawArm(1, shSpread + 3.5 * s, shY - raise * 8 * s + (1 - raise) * 6 * s, shSpread + 2.5 * s, ry, 'finger');
  } else if (sig === 'noball') {
    // Left arm down, right arm extended straight horizontally out!
    drawArm(-1, -shSpread - 2 * s, shY + 8 * s, -shSpread - 1 * s, shY + 15 * s, 'palm');
    const ext = 20 * s * raise;
    drawArm(1, shSpread + ext * 0.52, shY + 1 * s, shSpread + ext, shY + 1 * s, 'palm');
  } else if (sig === 'wide') {
    // BOTH arms extended straight out horizontally (T-signal)!
    const ext = 20 * s * raise;
    drawArm(-1, -shSpread - ext * 0.52, shY + 1 * s, -shSpread - ext, shY + 1 * s, 'palm');
    drawArm(1, shSpread + ext * 0.52, shY + 1 * s, shSpread + ext, shY + 1 * s, 'palm');
  } else {
    drawArm(-1, -shSpread - 2 * s, shY + 8 * s, -shSpread - 1 * s, shY + 15 * s, 'palm');
    drawArm(1, shSpread + 2 * s, shY + 8 * s, shSpread + 1 * s, shY + 15 * s, 'palm');
  }

  // Head & Brimmed Umpire Sun Hat (drawn after arms so hat rim stays crisp)
  ctx.fillStyle = '#E5A97C';
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(0.9, 1.1 * s);
  ctx.beginPath();
  ctx.arc(0, -h * 0.83, 5.2 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Hat brim
  ctx.fillStyle = '#F8FAFC';
  ctx.beginPath();
  ctx.ellipse(0, -h * 0.88, 10.5 * s, 3.1 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Hat crown & dark band
  ctx.beginPath();
  ctx.roundRect(-5.6 * s, -h * 0.98, 11.2 * s, 7.2 * s, 3 * s);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#1E293B';
  ctx.fillRect(-5.4 * s, -h * 0.91, 10.8 * s, 2.1 * s);

  ctx.restore();
}

function drawRealisticBowler(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const sprites = getCachedBowlerSprites();
  const side = state.delivery?.side ?? 'over';
  const baseSideX = side === 'over' ? 0.25 : -0.25;

  // Bowler starts BEHIND the far-end bowling crease (z = -0.24), releases RIGHT behind the crease (z = 0.075),
  // and follows through laterally off the pitch strip without ever running down the middle of the pitch!
  let z = -0.24;
  let sideX = baseSideX;
  let bob = 0;

  if (state.phase === 'ready') {
    z = -0.24;
    bob = Math.sin(state.nowMs * 0.006) * 1.2;
  } else if (state.phase === 'runup') {
    z = -0.24 + state.phaseProgress * 0.315; // reaches z = 0.075 right at the bowling crease!
    if (state.phaseProgress > 0.78) {
      bob = -Math.sin(((state.phaseProgress - 0.78) / 0.22) * Math.PI) * 10;
    } else {
      bob = -Math.abs(Math.sin(state.phaseProgress * Math.PI * 4)) * 3.5;
    }
  } else if (state.phase === 'flight') {
    const ft = Math.min(1, state.phaseProgress * 1.4);
    z = 0.075 + ft * 0.055; // stays near popping crease (z <= 0.13) and drifts sideways out of danger zone
    sideX = baseSideX * (1 + ft * 0.55);
  } else {
    z = 0.13;
    sideX = baseSideX * 1.55;
  }

  // Clamp persp nicely for negative z behind the far stumps
  const perspScale = 0.28 + Math.max(-0.08, z) * 0.42;
  const pyGround = g.topY + (g.botY - g.topY) * (z < 0 ? z * 0.38 : Math.pow(z, 1.72));
  const halfW = g.topHalfW + (g.botHalfW - g.topHalfW) * Math.max(0, Math.pow(Math.max(0, z), 1.72));
  const px = g.cx + sideX * halfW;
  const py = pyGround;

  const frameKey = selectBowlerFrame(
    state.phase === 'flight' || state.phase === 'runup' || state.phase === 'result' ? state.phase : 'ready',
    state.phaseProgress
  );
  const frame = sprites[frameKey];

  // Realistic human-to-stumps scale at 22 yards (~2.6x umpire/stumps height, never gigantic)
  const targetH = (frameKey === 'release' ? 235 : 210) * perspScale * (g.h / 820 + 0.28);

  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.ellipse(px, py + 2, targetH * 0.18, 4 + Math.max(0, z) * 14, 0, 0, Math.PI * 2);
  ctx.fill();

  if (frame) {
    const targetW = (frame.w / frame.h) * targetH;

    ctx.save();
    ctx.translate(px, py + bob);
    if (side === 'around') ctx.scale(-1, 1);
    ctx.shadowColor = 'rgba(120, 255, 6, 0.18)';
    ctx.shadowBlur = frameKey === 'release' ? 12 : 6;
    ctx.drawImage(frame.canvas, -targetW * 0.5, -targetH, targetW, targetH);
    ctx.restore();
    return;
  }

  ctx.fillStyle = '#0F172A';
  ctx.fillRect(px - targetH * 0.15, py - targetH, targetH * 0.3, targetH);
}

/**
 * Rear-view articulated player bowler for Bowling POV:
 * - Stands in ready stance at the bowling mark (`bowling_target`), in `playerTeam` colors
 * - Sprints forward along `over` (-X) or `around` (+X) lane during `bowling_release` with rhythmic stride + gather
 * - Whips overhead release arm cleanly at delivery release (`flight`) and follows through off the pitch lane
 */
function drawBowlingPovBowler(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const side = state.delivery?.side ?? state.bowlingSide;
  const baseLaneX = side === 'over' ? -0.25 : 0.25;
  const runupP = Math.max(0, Math.min(1, state.bowlingRunupProgress ?? 0));

  let z = 0.81;
  let laneX = baseLaneX;
  let bob = 0;
  let stride = 0;
  let armPhase = 0; // 0 = ready, 0..1 = gather/release whip, >1 = follow-through
  let alpha = 1;

  if (state.phase === 'bowling_target' || state.phase === 'bowling_side') {
    z = 0.81;
    bob = Math.sin(state.nowMs * 0.005) * 1.5;
    stride = 0.08;
    armPhase = 0;
  } else if (state.phase === 'bowling_release') {
    z = 0.81 - runupP * 0.11; // runs smoothly forward from z=0.81 toward bowling crease z=0.70, clear above HUD!
    stride = Math.sin(runupP * Math.PI * 5.2);
    bob =
      runupP > 0.78
        ? -Math.sin(((runupP - 0.78) / 0.22) * Math.PI) * 8
        : -Math.abs(stride) * 4;
    armPhase = runupP > 0.74 ? (runupP - 0.74) / 0.26 : 0.15;
  } else if (state.phase === 'flight') {
    const ft = Math.min(1, state.phaseProgress * 2.2);
    z = 0.70 - ft * 0.07; // slight follow-through momentum forward and out of pitch center
    laneX = baseLaneX * (1 + ft * 0.72);
    stride = (1 - ft) * 0.7;
    armPhase = 1 + Math.min(1, state.phaseProgress * 3.2);
    alpha = Math.max(0.28, 1 - ft * 0.58);
  } else {
    // Result phase: bowler calmly resetting off the side of the pitch
    z = 0.66;
    laneX = baseLaneX * 1.72;
    stride = 0;
    armPhase = 2;
    alpha = 0.55;
  }

  const pos = projectPitch(g, laneX, z);
  const s = pos.scale * (g.h / 740 * 0.36 + 0.54);
  const h = 104 * s;
  const jerseyPrimary = state.playerTeam.primary;
  const jerseySecondary = state.playerTeam.secondary;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Ground shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
  ctx.beginPath();
  ctx.ellipse(pos.px, pos.py + 2, 16 * s, 5.2 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(pos.px, pos.py + bob);
  // Flip horizontally for around-the-wicket so bowling arm sits cleanly on the pitch-side
  const mirror = side === 'over' ? 1 : -1;
  ctx.scale(mirror, 1);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Articulated running legs + spikes
  const leftSwing = stride * 12 * s;
  const rightSwing = -stride * 12 * s;

  // Back/left leg
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(1.5, 2 * s);
  ctx.fillStyle = '#E2E8F0';
  ctx.beginPath();
  ctx.roundRect(-10 * s, -h * 0.45 + leftSwing * 0.25, 8.2 * s, h * 0.43 - Math.abs(stride) * 3 * s, 3 * s);
  ctx.fill();
  ctx.stroke();

  // Front/right leg
  ctx.fillStyle = '#F8FAFC';
  ctx.beginPath();
  ctx.roundRect(1.8 * s, -h * 0.45 + rightSwing * 0.25, 8.2 * s, h * 0.43 - Math.abs(stride) * 3 * s, 3 * s);
  ctx.fill();
  ctx.stroke();

  // White spiked shoes
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(-10.8 * s, -5 * s + leftSwing * 0.3, 9.5 * s, 5 * s);
  ctx.fillRect(1.4 * s, -5 * s + rightSwing * 0.3, 9.5 * s, 5 * s);

  // Athletic back torso in player team colors
  const lean = armPhase >= 1 && armPhase < 1.7 ? 0.08 : armPhase > 0.2 ? -0.04 : 0;
  ctx.save();
  ctx.rotate(lean);

  ctx.fillStyle = jerseyPrimary;
  ctx.strokeStyle = '#090F1B';
  ctx.lineWidth = Math.max(1.5, 2.2 * s);
  ctx.beginPath();
  ctx.roundRect(-13.5 * s, -h * 0.80, 27 * s, h * 0.39, 6 * s);
  ctx.fill();
  ctx.stroke();

  // Shoulder & side jersey trim
  ctx.fillStyle = jerseySecondary;
  ctx.fillRect(-13 * s, -h * 0.80, 7 * s, h * 0.09);
  ctx.fillRect(6 * s, -h * 0.80, 7 * s, h * 0.09);
  ctx.fillRect(-13 * s, -h * 0.72, 2.5 * s, h * 0.26);
  ctx.fillRect(10.5 * s, -h * 0.72, 2.5 * s, h * 0.26);

  // Jersey squad badge bar on upper back
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.fillRect(-7 * s, -h * 0.71, 14 * s, 3 * s);

  // Left balance/leading arm
  const shY = -h * 0.75;
  const leadLift = armPhase >= 0.7 && armPhase < 1.3 ? -12 * s : stride * 6 * s;
  ctx.strokeStyle = jerseyPrimary;
  ctx.lineWidth = 6 * s;
  ctx.beginPath();
  ctx.moveTo(-12.5 * s, shY);
  ctx.lineTo(-17.5 * s, shY + 12 * s + leadLift);
  ctx.stroke();
  ctx.strokeStyle = '#E5A97C';
  ctx.lineWidth = 4.6 * s;
  ctx.beginPath();
  ctx.moveTo(-17.5 * s, shY + 12 * s + leadLift);
  ctx.lineTo(-15 * s, shY + 23 * s + leadLift);
  ctx.stroke();

  // Right bowling arm (high whip overhead at release!)
  let bowlElbowX = 16 * s;
  let bowlElbowY = shY + 11 * s - stride * 5 * s;
  let bowlHandX = 13 * s;
  let bowlHandY = shY + 22 * s - stride * 7 * s;

  if (armPhase > 0.2 && armPhase <= 1.0) {
    const gP = (armPhase - 0.2) / 0.8;
    bowlElbowX = (16 - gP * 8) * s;
    bowlElbowY = shY + (11 - gP * 26) * s;
    bowlHandX = (13 - gP * 7) * s;
    bowlHandY = shY + (22 - gP * 48) * s;
  } else if (armPhase > 1.0 && armPhase < 2.0) {
    const fP = armPhase - 1.0;
    bowlElbowX = (8 - fP * 18) * s;
    bowlElbowY = shY + (-15 + fP * 28) * s;
    bowlHandX = (6 - fP * 22) * s;
    bowlHandY = shY + (-26 + fP * 46) * s;
  }

  ctx.strokeStyle = jerseyPrimary;
  ctx.lineWidth = 6 * s;
  ctx.beginPath();
  ctx.moveTo(12.5 * s, shY);
  ctx.lineTo(bowlElbowX, bowlElbowY);
  ctx.stroke();
  ctx.strokeStyle = '#E5A97C';
  ctx.lineWidth = 4.6 * s;
  ctx.beginPath();
  ctx.moveTo(bowlElbowX, bowlElbowY);
  ctx.lineTo(bowlHandX, bowlHandY);
  ctx.stroke();

  // Crimson cricket ball visible in bowler's hand prior to release
  if (state.phase !== 'flight' && state.phase !== 'result') {
    ctx.fillStyle = '#DC2626';
    ctx.beginPath();
    ctx.arc(bowlHandX, bowlHandY, 3.8 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  // Head & hair (rear view)
  ctx.fillStyle = '#D99B6C';
  ctx.beginPath();
  ctx.arc(0, -h * 0.88, 6.8 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(0, -h * 0.90, 7.1 * s, Math.PI * 0.92, Math.PI * 2.08);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
  ctx.restore();
}

/**
 * Draws a crisp, properly oriented 2D batting guard stance (RHB/LHB mirrored)
 * with two-handed bat grip, balanced knees/feet at the crease, subtle bat-tap idle,
 * and coiled pre-delivery backlift facing directly down the pitch toward the bowler.
 */
function drawOpponentBattingStance(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  handedness: Handedness,
  crouch: number, // 0..1 pre-delivery trigger bend
  backlift: number, // 0..1 bat raise preparing to swing
  batTap: number, // gentle crease tap offset in idle
  leaveUp: boolean // true when batter shoulders arms on a wide/safe leave
) {
  const s = scale;
  const h = 68 * s;
  // RHB stands slightly left of stumps (-x) with off-side on screen-left (from bowler's POV: off-side is batter's right = screen left!).
  // Wait: camera is at bowler's end looking AT the batter:
  // For RHB facing the bowler, the batter's LEFT (front/leg side) is on the viewer's RIGHT (+x), and batter's RIGHT (off/back side) is on the viewer's LEFT (-x)!
  // Flipping horizontally cleanly mirrors LHB!
  const mirror = handedness === 'RHB' ? 1 : -1;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(mirror, 1);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const kneeDrop = crouch * 4.5 * s;

  // Back foot & front foot with spiked shoes & navy batting pads (side-on guard facing bowler)
  // Back leg (screen left, planted near crease)
  ctx.fillStyle = '#E2E8F0';
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(1, 1.3 * s);
  ctx.fillRect(-13 * s, -4.5 * s, 9.5 * s, 4.5 * s); // back shoe
  ctx.fillRect(3.5 * s, -4.5 * s, 10 * s, 4.5 * s); // front shoe

  // Navy Cricket Pads on both legs
  ctx.fillStyle = '#1E293B';
  ctx.beginPath();
  ctx.roundRect(-12.5 * s, -h * 0.44 + kneeDrop * 0.6, 8.8 * s, h * 0.41 - kneeDrop * 0.4, 3 * s);
  ctx.roundRect(3.5 * s, -h * 0.44 + kneeDrop * 0.6, 8.8 * s, h * 0.41 - kneeDrop * 0.4, 3 * s);
  ctx.fill();
  ctx.stroke();

  // Horizontal pad straps/ribs
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = Math.max(0.8, 1.0 * s);
  ctx.beginPath();
  ctx.moveTo(-12 * s, -h * 0.28 + kneeDrop * 0.5);
  ctx.lineTo(-4 * s, -h * 0.28 + kneeDrop * 0.5);
  ctx.moveTo(4 * s, -h * 0.28 + kneeDrop * 0.5);
  ctx.lineTo(12 * s, -h * 0.28 + kneeDrop * 0.5);
  ctx.stroke();

  // White cricket trousers hips
  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(1, 1.3 * s);
  ctx.beginPath();
  ctx.roundRect(-11.5 * s, -h * 0.53 + kneeDrop * 0.8, 23 * s, h * 0.16, 4 * s);
  ctx.fill();
  ctx.stroke();

  // Torso leaning slightly toward front foot / bowler in balanced stance
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(-10.5 * s, -h * 0.83 + kneeDrop, 21 * s, h * 0.34, 4.5 * s);
  ctx.fill();
  ctx.stroke();
  // Collar detail
  ctx.fillStyle = '#1E293B';
  ctx.beginPath();
  ctx.moveTo(-4 * s, -h * 0.83 + kneeDrop);
  ctx.lineTo(4 * s, -h * 0.83 + kneeDrop);
  ctx.lineTo(1 * s, -h * 0.77 + kneeDrop);
  ctx.closePath();
  ctx.fill();

  // Willow Cricket Bat (two-handed grip!)
  const gripX = -3.5 * s + backlift * -3 * s;
  const gripY = -h * 0.52 + kneeDrop - backlift * 10 * s - (leaveUp ? 12 * s : 0);
  const batAngle = leaveUp
    ? -0.75
    : 0.28 + backlift * 0.82; // 0.28 = blade resting smoothly near crease/back toes; 1.1 = coiled backlift!

  ctx.save();
  ctx.translate(gripX, gripY);
  ctx.rotate(batAngle);
  // Bat Handle
  ctx.fillStyle = '#1E293B';
  ctx.fillRect(-1.8 * s, -12 * s, 3.6 * s, 14 * s);
  // Willow Blade
  ctx.fillStyle = '#E6C280';
  ctx.strokeStyle = '#78350F';
  ctx.lineWidth = Math.max(0.9, 1.1 * s);
  ctx.beginPath();
  ctx.roundRect(-3.8 * s, 2 * s - batTap * 0.35, 7.6 * s, 26 * s, 1.8 * s);
  ctx.fill();
  ctx.stroke();
  // Red bat sticker accent
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(-2 * s, 7 * s, 4 * s, 7 * s);
  ctx.restore();

  // Top Arm & Bottom Arm gripping the handle with batting gloves
  ctx.strokeStyle = '#E5A97C';
  ctx.lineWidth = 3.8 * s;
  ctx.beginPath();
  // Front/top arm
  ctx.moveTo(8 * s, -h * 0.78 + kneeDrop);
  ctx.lineTo(gripX + 2.5 * s, gripY - 2 * s);
  // Back/bottom arm
  ctx.moveTo(-8.5 * s, -h * 0.77 + kneeDrop);
  ctx.lineTo(gripX - 1.5 * s, gripY + 2 * s);
  ctx.stroke();

  // White/navy batting gloves wrapped securely around handle
  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#1E3A8A';
  ctx.lineWidth = Math.max(0.8, 1.0 * s);
  ctx.beginPath();
  ctx.arc(gripX + 1.5 * s, gripY - 2 * s, 3.1 * s, 0, Math.PI * 2);
  ctx.arc(gripX - 1.0 * s, gripY + 2 * s, 3.0 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Head & Cricket Helmet + Protective Grill facing straight down pitch at bowler
  const headY = -h * 0.91 + kneeDrop * 0.85;
  ctx.fillStyle = '#D99B6C';
  ctx.beginPath();
  ctx.arc(1 * s, headY + 1.5 * s, 5.5 * s, 0, Math.PI * 2);
  ctx.fill();

  // Navy helmet shell
  ctx.fillStyle = '#1E293B';
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = Math.max(1, 1.1 * s);
  ctx.beginPath();
  ctx.arc(0.5 * s, headY, 6.6 * s, Math.PI * 0.85, Math.PI * 2.18);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Helmet peak & steel face grill facing forward toward bowler
  ctx.fillRect(-5 * s, headY - 1.5 * s, 12.5 * s, 2.2 * s);
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = Math.max(0.9, 1.1 * s);
  ctx.beginPath();
  ctx.moveTo(-3 * s, headY + 1.8 * s);
  ctx.lineTo(5 * s, headY + 1.8 * s);
  ctx.moveTo(-2.5 * s, headY + 4.0 * s);
  ctx.lineTo(4.5 * s, headY + 4.0 * s);
  ctx.moveTo(1.5 * s, headY + 0.5 * s);
  ctx.lineTo(1.5 * s, headY + 5.2 * s);
  ctx.stroke();

  ctx.restore();
}

/**
 * Animated Opponent Batsman for Bowling POV:
 * - Stands in authentic two-handed batting guard (`drawOpponentBattingStance`) watching the bowler
 * - Coils into pre-delivery backlift during release & early flight (RHB/LHB supported)
 * - Executes full drive (`batsman_drive`), pull (`batsman_pull`), or shoulder-arms leave on ball arrival!
 */
function drawBowlerPovBatsman(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  const sprites = getCachedBowlerSprites();
  const o = state.outcome;
  const activeHand = state.opponentHandedness;
  const viewSign = getWorldXViewSign('bowling');
  // In Bowling POV looking toward far striker, RHB stands on LEG side (screen-right = +0.18), LHB on screen-left (-0.18)
  const sideX = activeHand === 'RHB' ? 0.18 : -0.18;
  const pos = projectPitch(g, sideX, 0.082);
  const s = pos.scale * 2.1;
  const x = pos.px;
  const y = pos.py;

  const isLeaveOrWide = Boolean(o && o.shotZone === null && !o.dismissal);
  const isPullShot = Boolean(
    o && (Math.abs(o.radarAngle) > 60 || /pull|hook|cut|sweep/i.test(o.shotLabel))
  );
  const isSwinging =
    !isLeaveOrWide &&
    (state.phase === 'result' || (state.phase === 'flight' && state.phaseProgress >= 0.74));

  ctx.fillStyle = 'rgba(0,0,0,0.36)';
  ctx.beginPath();
  ctx.ellipse(x, y + 2, 16 * s, 5 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  if (!isSwinging) {
    // Natural idle breathing + bat tap during target/ready; coiled backlift during release/early flight
    const idlePulse = Math.sin(state.nowMs * 0.0045) * 0.5 + 0.5;
    const batTap =
      state.phase === 'bowling_target' || state.phase === 'ready'
        ? Math.abs(Math.sin(state.nowMs * 0.0042)) * 4
        : 0;
    const crouch =
      state.phase === 'bowling_release'
        ? 0.55
        : state.phase === 'flight'
          ? Math.min(1, 0.45 + state.phaseProgress * 0.75)
          : 0.15 + idlePulse * 0.1;
    const backlift =
      state.phase === 'bowling_release'
        ? 0.45
        : state.phase === 'flight'
          ? Math.min(1, 0.35 + state.phaseProgress * 0.85)
          : 0.08 + idlePulse * 0.06;

    drawOpponentBattingStance(
      ctx,
      x,
      y,
      pos.scale * 2.05,
      activeHand,
      crouch,
      backlift,
      batTap,
      isLeaveOrWide && state.phase === 'result'
    );
    return;
  }

  const sprite = (isPullShot ? sprites.batsman_pull : sprites.batsman_drive) ?? sprites.batsman_guard;

  let swingShiftX = 0;
  let swingTilt = 0;
  if (state.phase === 'result' && o && o.distanceM > 0) {
    const swingEase = Math.sin(Math.min(1, state.swingAnimProgress * 1.5) * Math.PI);
    swingShiftX = (o.radarAngle > 0 ? 1 : -1) * viewSign * swingEase * 5 * pos.scale;
    swingTilt = (o.radarAngle > 0 ? 1 : -1) * viewSign * swingEase * 0.08;
  }

  // Match sprite swing direction with bowling-POV orientation & shot side
  const shotViewAngle = (o?.radarAngle ?? 0) * viewSign;
  const flipX =
    o
      ? activeHand === 'RHB'
        ? shotViewAngle < -18
        : shotViewAngle <= 18
      : activeHand === 'LHB';

  if (sprite) {
    const targetH = 68 * s;
    const targetW = (sprite.w / sprite.h) * targetH;
    ctx.save();
    ctx.translate(x + swingShiftX, y);
    if (flipX) ctx.scale(-1, 1);
    ctx.rotate(swingTilt);
    ctx.drawImage(sprite.canvas, -targetW * 0.5, -targetH, targetW, targetH);
    ctx.restore();
  } else {
    drawOpponentBattingStance(ctx, x + swingShiftX, y, pos.scale * 2.05, activeHand, 0.8, 1.0, 0, false);
  }

  // Far-end bat swing flash arc right on contact in Bowling POV
  if (state.phase === 'result' && o && o.distanceM > 0 && state.swingAnimProgress < 0.72) {
    const arcAlpha = Math.sin((state.swingAnimProgress / 0.72) * Math.PI);
    ctx.save();
    ctx.strokeStyle = o.isSix
      ? `rgba(255, 194, 15, ${arcAlpha * 0.85})`
      : `rgba(120, 255, 6, ${arcAlpha * 0.78})`;
    ctx.lineWidth = Math.max(2, 4.5 * pos.scale);
    ctx.lineCap = 'round';
    ctx.beginPath();
    const cx = x + (o.radarAngle > 0 ? 8 : -8) * s;
    const cy = y - 28 * s;
    ctx.arc(cx, cy, 24 * s, Math.PI * 0.1, Math.PI * 0.9, o.radarAngle < 0);
    ctx.stroke();
    ctx.restore();
  }
}

function drawFirstPersonBatSlash(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: RenderState
) {
  const p = state.swingAnimProgress;
  const ease = Math.sin(p * Math.PI);
  const mirror = state.handedness === 'RHB' ? 1 : -1;
  const zone = state.activeShotZone ?? 'front_middle';

  let startX = w * 0.52;
  let startY = h * 0.94;
  let endX = w * 0.52;
  let endY = h * 0.52;
  let ctrlX = w * 0.5;
  let ctrlY = h * 0.72;

  if (zone === 'front_off') {
    startX = w * (0.5 - 0.16 * mirror);
    endX = w * (0.5 + 0.30 * mirror);
    endY = h * 0.56;
    ctrlX = w * (0.5 + 0.16 * mirror);
    ctrlY = h * 0.80;
  } else if (zone === 'front_leg') {
    startX = w * (0.5 + 0.18 * mirror);
    endX = w * (0.5 - 0.30 * mirror);
    endY = h * 0.54;
    ctrlX = w * (0.5 - 0.16 * mirror);
    ctrlY = h * 0.80;
  } else if (zone === 'back_off') {
    startX = w * (0.5 - 0.12 * mirror);
    startY = h * 0.62;
    endX = w * (0.5 + 0.36 * mirror);
    endY = h * 0.66;
    ctrlX = w * (0.5 + 0.16 * mirror);
    ctrlY = h * 0.56;
  } else if (zone === 'back_leg') {
    startX = w * (0.5 + 0.24 * mirror);
    startY = h * 0.54;
    endX = w * (0.5 - 0.36 * mirror);
    endY = h * 0.58;
    ctrlX = w * (0.5 - 0.08 * mirror);
    ctrlY = h * 0.44;
  } else if (zone === 'back_middle') {
    startX = w * 0.5;
    startY = h * 0.84;
    endX = w * 0.5;
    endY = h * 0.48;
    ctrlX = w * (0.5 + 0.08 * mirror);
    ctrlY = h * 0.66;
  }

  if (state.activeLofted) endY -= h * 0.12;

  ctx.save();
  ctx.strokeStyle = state.activeLofted
    ? `rgba(255, 194, 15, ${ease * 0.72})`
    : `rgba(120, 255, 6, ${ease * 0.68})`;
  ctx.lineWidth = 22 * ease;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
  ctx.stroke();

  ctx.strokeStyle = `rgba(255, 255, 255, ${ease * 0.9})`;
  ctx.lineWidth = 5 * ease;
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
  ctx.stroke();

  const t = Math.min(1, p * 1.15);
  const bx = (1 - t) * (1 - t) * startX + 2 * (1 - t) * t * ctrlX + t * t * endX;
  const by = (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * ctrlY + t * t * endY;
  const tx = 2 * (1 - t) * (ctrlX - startX) + 2 * t * (endX - ctrlX);
  const ty = 2 * (1 - t) * (ctrlY - startY) + 2 * t * (endY - ctrlY);
  const ang = Math.atan2(ty, tx);

  ctx.translate(bx, by);
  ctx.rotate(ang + Math.PI * 0.5);
  ctx.globalAlpha = ease * 0.92;
  ctx.fillStyle = '#E6C280';
  ctx.strokeStyle = state.activeLofted ? '#FFC20F' : '#78FF06';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(-14, -52, 28, 92, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(-5, 38, 10, 44);
  ctx.restore();
}

function drawBall(ctx: CanvasRenderingContext2D, g: PitchGeom, state: RenderState) {
  if (!state.delivery) return;
  const d = state.delivery;

  // 1. Flight phase
  if (state.phase === 'flight') {
    const rawT = Math.max(0, Math.min(1.06, state.phaseProgress));
    const bp = sampleFlightBallPos(g, d, state.role, rawT);
    const radius = state.role === 'bowling' ? Math.max(4.0, 10.5 * bp.scale) : Math.max(4.5, 16 * bp.scale);

    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.46)';
    ctx.beginPath();
    ctx.ellipse(bp.gx, bp.gy, radius * 0.95, radius * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();

    // High-speed motion blur ghost echo behind rapid pace balls
    if (d.speedKph >= 126 && rawT > 0.14) {
      const prevBp = sampleFlightBallPos(g, d, state.role, Math.max(0, rawT - 0.065));
      ctx.save();
      ctx.fillStyle = d.color;
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.arc(prevBp.px, prevBp.py, radius * 0.84, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // High-contrast red leather ball with outer speed halo
    ctx.save();
    ctx.shadowColor = d.color;
    ctx.shadowBlur = d.speedKph >= 138 ? 14 : 10;
    const bg = ctx.createRadialGradient(
      bp.px - radius * 0.32,
      bp.py - radius * 0.32,
      radius * 0.14,
      bp.px,
      bp.py,
      radius
    );
    bg.addColorStop(0, '#FF8080');
    bg.addColorStop(0.55, '#DC2626');
    bg.addColorStop(1, '#7F1D1D');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(bp.px, bp.py, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Crisp spinning white seam
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = Math.max(1.3, radius * 0.22);
    ctx.beginPath();
    ctx.arc(
      bp.px,
      bp.py,
      radius * 0.72,
      state.nowMs * 0.028,
      state.nowMs * 0.028 + Math.PI * 0.95
    );
    ctx.stroke();
    return;
  }

  // 2. Post-hit realistic 3D ball physics + synchronized outfield chase, catch & throw-back sequence
  if (state.phase === 'result' && state.outcome && state.outcome.distanceM > 4) {
    const o = state.outcome;
    const ep = computeShotEndpoint(g, o, state.role, state.delivery);
    const rawP = Math.max(0, Math.min(1, state.phaseProgress));

    const isCaughtHeld = o.dismissal === 'CAUGHT' && rawP >= 0.58;
    const isReturnThrow = !o.isSix && !o.isFour && !o.dismissal && rawP > 0.66;
    let bx: number;
    let by: number;
    let groundY: number;
    let r: number;

    if (isCaughtHeld) {
      // Ball stays held safely in the catcher's hands once intercepted
      bx = ep.endX;
      groundY = Math.max(g.topY + 14, Math.min(g.botY - 58, ep.groundEndY));
      by = groundY - 12;
      r = state.role === 'batting' ? 4.2 : 8.5;
    } else if (isReturnThrow) {
      const rt = Math.min(1, (rawP - 0.66) / 0.24);
      const clampedEndY = Math.max(g.topY + 14, Math.min(g.botY - 58, ep.groundEndY));
      const throwEnd = projectPitch(g, 0, state.role === 'batting' ? 0.96 : 0.08, 0.22);
      bx = ep.endX + (throwEnd.px - ep.endX) * rt;
      groundY = clampedEndY + (throwEnd.py - clampedEndY) * rt;
      by = groundY - Math.sin(rt * Math.PI) * 36;
      r = 4.2 + rt * (state.role === 'batting' ? 3.5 : 0.8);
    } else {
      const durFrac = o.isSix || o.isFour ? 0.86 : o.dismissal === 'CAUGHT' ? 0.58 : 0.54;
      const linT = Math.min(1, rawP / durFrac);
      // Fast exit burst off the bat followed by realistic aerodynamic drag / grass friction!
      const travelT = 1 - Math.pow(1 - linT, o.isFour ? 1.55 : o.isSix ? 1.25 : 1.75);

      const samplePos = (u: number) => {
        const px = ep.startX + (ep.endX - ep.startX) * u;
        const gy = ep.startY + (ep.groundEndY - ep.startY) * u;
        let lift = 0;
        if (o.isSix || o.loftHeight > 0.35) {
          // True ballistic gravity parabola 4*h*u*(1-u) scaled cleanly by depth!
          lift = 4 * u * (1 - u) * ep.liftPeak;
        } else {
          // Realistic cricket boundary FOUR / ground drive: 2 crisp early bounces then skims fast along turf!
          if (u < 0.22) {
            lift = Math.sin((u / 0.22) * Math.PI) * 26;
          } else if (u < 0.42) {
            lift = Math.sin(((u - 0.22) / 0.2) * Math.PI) * 11;
          } else {
            lift = 0;
          }
        }
        return { px, py: gy - lift, gy };
      };

      const cur = samplePos(travelT);
      bx = cur.px;
      groundY = cur.gy;
      by = cur.py;

      // Perspective size shrink into the deep outfield / crowd stands (or grow in Bowling POV!)
      const startR = state.role === 'batting' ? 14.5 : 5.5;
      const endR = state.role === 'batting' ? (o.isSix ? 2.4 : 3.4) : o.isSix ? 14 : 11;
      const heightBoost = (groundY - by) * 0.015;
      r = Math.max(2.4, startR + (endR - startR) * travelT + heightBoost);

      // Tapered curved Hawkeye trajectory ribbon following the actual 3D arc
      ctx.save();
      const segs = 14;
      const startU = Math.max(0, travelT - 0.55);
      const col = o.isSix
        ? 'rgba(255, 194, 15,'
        : o.isFour
          ? 'rgba(120, 255, 6,'
          : o.dismissal
            ? 'rgba(239, 68, 68,'
            : 'rgba(255, 255, 255,';
      ctx.lineCap = 'round';
      for (let i = 1; i <= segs; i++) {
        const u0 = startU + ((travelT - startU) * (i - 1)) / segs;
        const u1 = startU + ((travelT - startU) * i) / segs;
        const p0 = samplePos(u0);
        const p1 = samplePos(u1);
        const frac = i / segs;
        ctx.strokeStyle = `${col} ${frac * 0.85})`;
        ctx.lineWidth = Math.max(1.5, r * 1.4 * frac);
        ctx.beginPath();
        ctx.moveTo(p0.px, p0.py);
        ctx.lineTo(p1.px, p1.py);
        ctx.stroke();
      }
      ctx.restore();

      // Subtle grass spray particles when skimming along the turf for a Four
      if (o.isFour && travelT > 0.42 && travelT < 0.96) {
        ctx.save();
        ctx.fillStyle = 'rgba(220, 252, 231, 0.55)';
        ctx.beginPath();
        ctx.arc(bx - (ep.endX - ep.startX) * 0.018, groundY, Math.max(1.5, r * 0.55), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Bat-impact shockwave ring in the first 0.25s
    if (rawP < 0.22) {
      const ringP = rawP / 0.22;
      ctx.save();
      ctx.strokeStyle = o.isSix ? '#FFC20F' : o.isFour ? '#78FF06' : '#FFFFFF';
      ctx.globalAlpha = (1 - ringP) * 0.72;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(ep.startX, ep.startY, 12 + ringP * 38, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Ground shadow directly below aerial ball (fades & softens as ball climbs higher!)
    const heightNorm = Math.min(1, (groundY - by) / 180);
    ctx.fillStyle = `rgba(0,0,0,${0.36 * (1 - heightNorm * 0.65)})`;
    ctx.beginPath();
    ctx.ellipse(bx, groundY, r * (0.9 + heightNorm * 0.5), r * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();

    // Leather cricket ball with specular shading
    ctx.save();
    ctx.fillStyle = isReturnThrow ? '#FFFFFF' : o.isSix ? '#FFD166' : '#DC2626';
    if (o.isSix || o.isFour) {
      ctx.shadowColor = o.isSix ? '#FFC20F' : '#78FF06';
      ctx.shadowBlur = 10;
    }
    ctx.beginPath();
    ctx.arc(bx, by, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
