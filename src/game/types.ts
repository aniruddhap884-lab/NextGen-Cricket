export type GameMode = 'quick' | 'nets' | 'scenario' | 'tournament';

export type ScreenState = 'MENU' | 'SETUP' | 'PLAYING' | 'TOURNAMENT' | 'RESULTS';

export type Handedness = 'RHB' | 'LHB';

export type Difficulty = 'club' | 'pro' | 'legend';

export type InningsRole = 'batting' | 'bowling';

export type ControlMode = 'camera' | 'swipe' | 'buttons';

export type ShotZone =
  | 'front_off'
  | 'front_middle'
  | 'front_leg'
  | 'back_off'
  | 'back_middle'
  | 'back_leg';

export type DeliveryKind =
  | 'fast'
  | 'inswing'
  | 'outswing'
  | 'bouncer'
  | 'yorker'
  | 'full_toss'
  | 'off_spin'
  | 'leg_spin'
  | 'googly';

export type BowlingSide = 'over' | 'around';

export type BowlingStyle = 'fast' | 'spin';

export type LengthBand = 'yorker' | 'full' | 'good' | 'short';

export type LineBand = 'wide_off' | 'outside_off' | 'off_stump' | 'middle' | 'leg_stump' | 'down_leg';

export type TimingRating =
  | 'PERFECT'
  | 'EARLY'
  | 'LATE'
  | 'VERY EARLY'
  | 'VERY LATE'
  | 'MISSED'
  | 'WRONG SHOT';

export type DismissalType = 'BOWLED' | 'CAUGHT' | 'LBW' | null;

export type UmpireSignal = 'idle' | 'four' | 'six' | 'out' | 'wide' | 'noball';

export type FieldPresetId = 'aggressive' | 'balanced' | 'defensive';

export type StadiumId = 'mumbai' | 'london' | 'dubai' | 'capetown' | 'islamabad';

export interface StadiumDef {
  id: StadiumId;
  name: string;
  city: string;
  country: string;
  pitchLabel: string;
  conditions: string;
  image: string;
  pitchBase: string;
  pitchShade: string;
  outfieldTint: string;
  bounceFactor: number;
  swingFactor: number;
  spinFactor: number;
  outfieldSpeed: number;
  ambientTone: 'warm' | 'day' | 'cool' | 'sunset' | 'dusk';
}

export interface TeamDef {
  id: string;
  name: string;
  short: string;
  primary: string;
  secondary: string;
  rating: number;
}

export interface ShotDef {
  id: ShotZone;
  label: string;
  foot: 'FRONT' | 'BACK';
  side: 'OFF' | 'MIDDLE' | 'LEG';
  keyHint: string;
  baseAngle: number; // degrees in wagon wheel (0 = straight down the ground, + = off side for RHB, - = leg side for RHB)
  idealLengths: LengthBand[];
  idealLines: LineBand[];
  powerMult: number;
}

export interface ScenarioDef {
  id: string;
  title: string;
  subtitle: string;
  stadiumId: StadiumId;
  playerTeamId: string;
  opponentTeamId: string;
  role: InningsRole;
  targetRuns: number;
  ballsRemaining: number;
  wicketsLeft: number;
  bowlingFocus: 'mixed' | 'fast' | 'spin' | 'yorker';
  difficultyLabel: string;
}

export interface FielderPos {
  name: string;
  angle: number; // degrees from straight (0 = straight, + = off side RHB, - = leg side RHB)
  dist: number;  // 0.25..0.95 of boundary
}

export interface DeliverySpec {
  kind: DeliveryKind;
  label: string;
  style: BowlingStyle;
  side: BowlingSide;
  speedKph: number;
  bounceX: number; // -1 (leg) to +1 (off) relative to RHB
  bounceZ: number; // 0 (bowler) to 1 (batter crease)
  lineBand: LineBand;
  lengthBand: LengthBand;
  swingAmount: number; // lateral acceleration in air
  spinTurn: number;    // lateral velocity shift off pitch
  bounceMult: number;  // restitution/height off pitch
  color: string;
  isWide?: boolean;
  isNoBall?: boolean;
  targetHitStumps: boolean;
}

export type ShotIntentClass =
  | 'defensive'
  | 'straight_drive'
  | 'power_drive'
  | 'off_drive'
  | 'leg_flick'
  | 'sweep'
  | 'pull'
  | 'hook'
  | 'cut'
  | 'lofted';

export interface ShotOutcome {
  runs: number;
  isFour: boolean;
  isSix: boolean;
  isWide: boolean;
  isNoBall?: boolean;
  isDeadBall?: boolean;
  dismissal: DismissalType;
  shotZone: ShotZone | null;
  shotLabel: string;
  intentClass?: ShotIntentClass;
  lofted: boolean;
  timing: TimingRating;
  timingDelta: number; // -1 early .. 0 perfect .. +1 late
  exitSpeedKph: number;
  launchAngleDeg?: number;
  distanceM: number;
  radarAngle: number; // degrees, 0 = straight down ground, + = right (off for RHB), - = left (leg for RHB)
  radarDistFrac: number; // 0.1..1.15
  loftHeight: number; // 0..1 peak arc height
  caughtBy?: string;
  commentary: string;
  ballLabel: string;
  timingClass?: 'EARLY' | 'PERFECT' | 'LATE' | 'MISSED';
  contactResult?: 'HIT' | 'EDGE' | 'MISS';
  contactReason?: string;
  outcomeReason?: string;
  collisionDistance?: number;
  timingOffsetMs?: number;
}

export interface BallRecord {
  over: number;
  ballInOver: number;
  runs: number;
  isWide: boolean;
  isNoBall?: boolean;
  isFour: boolean;
  isSix: boolean;
  dismissal: DismissalType;
  shotLabel: string;
  timing: TimingRating;
  deliveryLabel: string;
  speedKph: number;
  distanceM: number;
  radarAngle: number;
  radarDistFrac: number;
  commentary: string;
  role: InningsRole;
}

export interface MatchConfig {
  mode: GameMode;
  stadiumId: StadiumId;
  playerTeamId: string;
  opponentTeamId: string;
  overs: number;
  role: InningsRole; // starting role
  twoInnings: boolean;
  targetRuns?: number;
  wicketsLimit: number;
  netsFilter?: 'mixed' | 'fast' | 'spin';
  scenarioId?: string;
  fieldPreset: FieldPresetId;
}

export interface SettingsState {
  handedness: Handedness;
  difficulty: Difficulty;
  showBounceRing: boolean;
  soundEnabled: boolean;
  crowdEnabled: boolean;
  controlMode: ControlMode;
  cameraInvertX?: boolean;
}

export interface SavedStats {
  matchesPlayed: number;
  matchesWon: number;
  highScore: number;
  totalRuns: number;
  totalSixes: number;
  totalFours: number;
  totalWickets: number;
  bestBowling: { wickets: number; runs: number } | null;
  tournamentsWon: number;
  scenariosCompleted: string[];
  longestSixM: number;
  perfectShots: number;
}

export interface TournamentBracketMatch {
  id: string;
  round: 'QF' | 'SF' | 'FINAL';
  teamAId: string | null;
  teamBId: string | null;
  winnerId: string | null;
  scoreSummary?: string;
}

export interface TournamentState {
  playerTeamId: string;
  stadiumOrder: StadiumId[];
  matches: TournamentBracketMatch[];
  currentRound: 'QF' | 'SF' | 'FINAL' | 'DONE';
  championId: string | null;
}

export interface MatchResultSummary {
  config: MatchConfig;
  playerRuns: number;
  playerWickets: number;
  playerBalls: number;
  opponentRuns: number;
  opponentWickets: number;
  opponentBalls: number;
  didWin: boolean | null; // null for nets
  isTie: boolean;
  title: string;
  subtitle: string;
  ballLog: BallRecord[];
  bestTimingCount: number;
  longestSixM: number;
  fours: number;
  sixes: number;
  wicketsTaken: number;
  earnedNewRecord?: boolean;
}
