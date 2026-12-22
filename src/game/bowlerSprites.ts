export type BowlerFrameKey = 'run_1' | 'run_2' | 'gather' | 'bound' | 'release' | 'follow';

export type CharacterSpriteKey =
  | BowlerFrameKey
  | 'fielder_ready'
  | 'fielder_run'
  | 'fielder_dive'
  | 'umpire_idle'
  | 'umpire_signal'
  | 'batsman_guard'
  | 'batsman_drive'
  | 'batsman_pull';

export interface BowlerSpriteFrame {
  key: CharacterSpriteKey;
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
}

const SPRITE_URLS: Record<CharacterSpriteKey, string> = {
  run_1: '/src/assets/images/bowler_run_1_1797767731096.jpg',
  run_2: '/src/assets/images/bowler_run_2_1797767732037.jpg',
  gather: '/src/assets/images/bowler_gather_1797767732085.jpg',
  bound: '/src/assets/images/bowler_bound_1797767731375.jpg',
  release: '/src/assets/images/bowler_release_1797767732896.jpg',
  follow: '/src/assets/images/bowler_follow_1797767733155.jpg',
  fielder_ready: '/src/assets/images/fielder_ready_1797779181812.jpg',
  fielder_run: '/src/assets/images/fielder_run_1797779180383.jpg',
  fielder_dive: '/src/assets/images/fielder_dive_1797779181801.jpg',
  umpire_idle: '/src/assets/images/umpire_idle_1797779181488.jpg',
  umpire_signal: '/src/assets/images/umpire_signal_1797779181741.jpg',
  batsman_guard: '/src/assets/images/batsman_guard_1797782460122.jpg',
  batsman_drive: '/src/assets/images/batsman_drive_1797782461692.jpg',
  batsman_pull: '/src/assets/images/batsman_pull_1797782460966.jpg',
};

const cache: Partial<Record<CharacterSpriteKey, BowlerSpriteFrame>> = {};
let loadPromise: Promise<Partial<Record<CharacterSpriteKey, BowlerSpriteFrame>>> | null = null;

function colorDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Strips uniform magenta background (and darker magenta floor shadows) per sprite using
 * corner sampling + magenta-excess masking + anti-aliased edge despill, then crops tightly
 * so each character's feet rest directly at y = h.
 */
function chromaKeyAndCrop(img: HTMLImageElement, key: CharacterSpriteKey): BowlerSpriteFrame {
  const maxDim = 520;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const sw = Math.max(1, Math.round(img.naturalWidth * scale));
  const sh = Math.max(1, Math.round(img.naturalHeight * scale));

  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return { key, canvas: tmp, w: sw, h: sh };

  tctx.drawImage(img, 0, 0, sw, sh);
  const imgData = tctx.getImageData(0, 0, sw, sh);
  const d = imgData.data;

  const sampleOffsets = [
    4,
    (sw - 3) * 4,
    ((sh - 3) * sw + 2) * 4,
    ((sh - 3) * sw + sw - 3) * 4,
  ];
  let br = 0;
  let bg = 0;
  let bb = 0;
  for (const off of sampleOffsets) {
    br += d[off];
    bg += d[off + 1];
    bb += d[off + 2];
  }
  br /= sampleOffsets.length;
  bg /= sampleOffsets.length;
  bb /= sampleOffsets.length;

  let minX = sw;
  let minY = sh;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];

      const dist = colorDist(r, g, b, br, bg, bb);
      const magentaExcess = Math.min(r, b) - g;

      // Also cleanly strips faint purple-magenta ground shadow ovals
      if (dist < 66 || (magentaExcess > 48 && g < 155)) {
        d[i + 3] = 0;
      } else if (dist < 124 || (magentaExcess > 24 && g < 175)) {
        const a1 = Math.max(0, Math.min(1, (dist - 66) / 58));
        const a2 = magentaExcess > 24 ? Math.max(0, Math.min(1, 1 - (magentaExcess - 24) / 28)) : 1;
        d[i + 3] = Math.round(Math.min(a1, a2) * 255);
        if (magentaExcess > 12) {
          const damp = Math.min(r, b) - g;
          d[i] = Math.max(g, Math.round(r - damp * 0.6));
          d[i + 2] = Math.max(g, Math.round(b - damp * 0.6));
        }
      }

      if (d[i + 3] > 36) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  tctx.putImageData(imgData, 0, 0);

  if (maxX <= minX || maxY <= minY) {
    return { key, canvas: tmp, w: sw, h: sh };
  }

  const pad = 4;
  const cx = Math.max(0, minX - pad);
  const cy = Math.max(0, minY - pad);
  const cw = Math.min(sw - cx, maxX - minX + pad * 2);
  const ch = Math.min(sh - cy, maxY - minY + pad * 2);

  const cropped = document.createElement('canvas');
  cropped.width = cw;
  cropped.height = ch;
  const cctx = cropped.getContext('2d');
  if (cctx) {
    cctx.drawImage(tmp, cx, cy, cw, ch, 0, 0, cw, ch);
  }
  return { key, canvas: cropped, w: cw, h: ch };
}

export function loadBowlerSprites(): Promise<Partial<Record<CharacterSpriteKey, BowlerSpriteFrame>>> {
  if (loadPromise) return loadPromise;

  const entries = Object.entries(SPRITE_URLS) as [CharacterSpriteKey, string][];
  loadPromise = Promise.all(
    entries.map(
      ([key, url]) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            cache[key] = chromaKeyAndCrop(img, key);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = url;
        })
    )
  ).then(() => cache);

  return loadPromise;
}

export function getCachedBowlerSprites(): Partial<Record<CharacterSpriteKey, BowlerSpriteFrame>> {
  return cache;
}

export function selectBowlerFrame(
  phase: 'ready' | 'runup' | 'flight' | 'result',
  phaseProgress: number
): BowlerFrameKey {
  if (phase === 'ready') return 'run_1';
  if (phase === 'runup') {
    if (phaseProgress < 0.2) return 'run_1';
    if (phaseProgress < 0.4) return 'run_2';
    if (phaseProgress < 0.56) return 'run_1';
    if (phaseProgress < 0.7) return 'run_2';
    if (phaseProgress < 0.84) return 'gather';
    return 'bound';
  }
  if (phase === 'flight') {
    if (phaseProgress < 0.24) return 'release';
    return 'follow';
  }
  return 'follow';
}
