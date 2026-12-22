import { worldToRadar2D } from '../game/field/fieldProjection';
import { buildSharedFieldState } from '../game/field/fieldState';
import type { BallRecord, FieldPresetId, Handedness } from '../game/types';

interface WagonWheelProps {
  balls: BallRecord[];
  fieldPreset?: FieldPresetId;
  handedness?: Handedness;
  size?: number;
  highlightLast?: boolean;
}

export function WagonWheel({
  balls,
  fieldPreset = 'balanced',
  handedness = 'RHB',
  size = 180,
  highlightLast = true,
}: WagonWheelProps) {
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.43;
  const innerR = outerR * 0.48;
  const sharedField = buildSharedFieldState({
    fieldPreset,
    handedness,
    role: 'batting',
  });

  const getColor = (b: BallRecord) => {
    if (b.dismissal) return '#EF4444';
    if (b.isSix) return '#FFC20F';
    if (b.isFour) return '#78FF06';
    if (b.runs >= 2) return '#38BDF8';
    if (b.runs === 1) return '#E2E8F0';
    return '#64748B';
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="select-none"
      aria-label="Shot Wagon Wheel Radar"
    >
      {/* Outfield turf gradient */}
      <defs>
        <radialGradient id="wwField" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#14532D" />
          <stop offset="100%" stopColor="#0A2818" />
        </radialGradient>
      </defs>
      <circle cx={cx} cy={cy} r={outerR} fill="url(#wwField)" stroke="rgba(255,255,255,0.28)" strokeWidth="1.5" />
      {/* 30-yard inner circle */}
      <circle
        cx={cx}
        cy={cy}
        r={innerR}
        fill="none"
        stroke="rgba(255,255,255,0.24)"
        strokeWidth="1"
        strokeDasharray="3 4"
      />
      {/* Pitch strip */}
      <rect
        x={cx - size * 0.018}
        y={cy - size * 0.075}
        width={size * 0.036}
        height={size * 0.15}
        rx="2"
        fill="#C8AE82"
        opacity="0.9"
      />

      {/* Side labels */}
      <text
        x={cx + (handedness === 'RHB' ? outerR * 0.72 : -outerR * 0.72)}
        y={cy + 3}
        textAnchor="middle"
        fill="rgba(255,255,255,0.42)"
        fontSize={Math.max(8, size * 0.052)}
        fontFamily="JetBrains Mono, monospace"
        fontWeight="700"
      >
        OFF
      </text>
      <text
        x={cx + (handedness === 'RHB' ? -outerR * 0.72 : outerR * 0.72)}
        y={cy + 3}
        textAnchor="middle"
        fill="rgba(255,255,255,0.42)"
        fontSize={Math.max(8, size * 0.052)}
        fontFamily="JetBrains Mono, monospace"
        fontWeight="700"
      >
        LEG
      </text>

      {/* Fielders positioned from shared authoritative world coordinates */}
      {sharedField.fielders.map((f) => {
        const pt = worldToRadar2D(f, cx, cy, outerR);
        return (
          <circle
            key={f.id}
            cx={pt.px}
            cy={pt.py}
            r={Math.max(2.2, size * 0.02)}
            fill="rgba(255,255,255,0.72)"
          />
        );
      })}

      {/* Shot lines */}
      {balls.map((b, idx) => {
        if (b.isWide || (b.runs === 0 && !b.dismissal && b.distanceM === 0)) return null;
        const isLast = highlightLast && idx === balls.length - 1;
        const rad = (b.radarAngle * Math.PI) / 180;
        const dist = Math.min(0.96, Math.max(0.18, b.radarDistFrac)) * outerR;
        const tx = cx + Math.sin(rad) * dist;
        const ty = cy - Math.cos(rad) * dist;
        const color = getColor(b);

        return (
          <g key={`${b.over}-${b.ballInOver}-${idx}`} opacity={highlightLast && !isLast ? 0.32 : 1}>
            {isLast && (
              <line
                x1={cx}
                y1={cy}
                x2={tx}
                y2={ty}
                stroke={color}
                strokeOpacity={0.28}
                strokeWidth={7}
                strokeLinecap="round"
              />
            )}
            <line
              x1={cx}
              y1={cy}
              x2={tx}
              y2={ty}
              stroke={color}
              strokeWidth={isLast ? 3.0 : b.isSix || b.isFour ? 2 : 1.3}
              strokeLinecap="round"
            />
            {isLast && <circle cx={tx} cy={ty} r={6.2} fill={color} fillOpacity={0.25} />}
            <circle cx={tx} cy={ty} r={isLast ? 3.8 : 2.1} fill={color} />
          </g>
        );
      })}
    </svg>
  );
}
