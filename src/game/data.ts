import type {
  FielderPos,
  FieldPresetId,
  SavedStats,
  ScenarioDef,
  SettingsState,
  ShotDef,
  StadiumDef,
  TeamDef,
} from './types';

export const EMBLEM_IMAGE = '/src/assets/images/emblem_shadow_cricket_1797766890969.jpg';

export const STADIUMS: StadiumDef[] = [
  {
    id: 'mumbai',
    name: 'Wankhede Twilight',
    city: 'Mumbai',
    country: 'India',
    pitchLabel: 'Flat Batting Surface',
    conditions: 'Warm floodlights · Fast outfield · True bounce',
    image: '/src/assets/images/stadium_mumbai_twilight_1797766889462.jpg',
    pitchBase: '#C8AE82',
    pitchShade: '#A98E62',
    outfieldTint: 'rgba(12, 34, 24, 0.22)',
    bounceFactor: 1.0,
    swingFactor: 0.9,
    spinFactor: 0.95,
    outfieldSpeed: 1.12,
    ambientTone: 'warm',
  },
  {
    id: 'london',
    name: 'Lord’s Green',
    city: 'London',
    country: 'England',
    pitchLabel: 'Seam & Swing Track',
    conditions: 'Bright afternoon · Lateral swing · Lush grass',
    image: '/src/assets/images/stadium_london_green_1797766890375.jpg',
    pitchBase: '#9DB079',
    pitchShade: '#7F935E',
    outfieldTint: 'rgba(20, 48, 22, 0.14)',
    bounceFactor: 1.04,
    swingFactor: 1.32,
    spinFactor: 0.78,
    outfieldSpeed: 0.96,
    ambientTone: 'day',
  },
  {
    id: 'dubai',
    name: 'Ring Arena Night',
    city: 'Dubai',
    country: 'UAE',
    pitchLabel: 'Balanced Night Pitch',
    conditions: 'Cool LED ring · Crisp seam · Even pace',
    image: '/src/assets/images/stadium_dubai_night_1797766889591.jpg',
    pitchBase: '#C69E73',
    pitchShade: '#A47D54',
    outfieldTint: 'rgba(8, 20, 32, 0.26)',
    bounceFactor: 0.98,
    swingFactor: 1.05,
    spinFactor: 1.08,
    outfieldSpeed: 1.05,
    ambientTone: 'cool',
  },
  {
    id: 'capetown',
    name: 'Table Mountain Oval',
    city: 'Cape Town',
    country: 'South Africa',
    pitchLabel: 'Bouncy Pace Deck',
    conditions: 'Golden hour · Steep bounce · Quick carry',
    image: '/src/assets/images/stadium_capetown_sunset_1797766892255.jpg',
    pitchBase: '#BA8B64',
    pitchShade: '#966A48',
    outfieldTint: 'rgba(38, 24, 14, 0.18)',
    bounceFactor: 1.24,
    swingFactor: 1.12,
    spinFactor: 0.85,
    outfieldSpeed: 1.08,
    ambientTone: 'sunset',
  },
  {
    id: 'islamabad',
    name: 'Margalla Ridge Ground',
    city: 'Islamabad',
    country: 'Pakistan',
    pitchLabel: 'Dry Turning Pitch',
    conditions: 'Evening mist · Sharp grip · Low skid',
    image: '/src/assets/images/stadium_islamabad_evening_1797766890281.jpg',
    pitchBase: '#B5A894',
    pitchShade: '#8E8372',
    outfieldTint: 'rgba(10, 26, 36, 0.22)',
    bounceFactor: 0.9,
    swingFactor: 0.92,
    spinFactor: 1.38,
    outfieldSpeed: 1.0,
    ambientTone: 'dusk',
  },
];

export const TEAMS: TeamDef[] = [
  { id: 'ind', name: 'India', short: 'IND', primary: '#1E64D8', secondary: '#FF822A', rating: 92 },
  { id: 'aus', name: 'Australia', short: 'AUS', primary: '#F4C300', secondary: '#0B7A3B', rating: 91 },
  { id: 'eng', name: 'England', short: 'ENG', primary: '#D71920', secondary: '#1B2D5B', rating: 88 },
  { id: 'pak', name: 'Pakistan', short: 'PAK', primary: '#006A4E', secondary: '#78FF06', rating: 87 },
  { id: 'sa', name: 'South Africa', short: 'RSA', primary: '#007A4D', secondary: '#FFC20F', rating: 89 },
  { id: 'nz', name: 'New Zealand', short: 'NZL', primary: '#1E293B', secondary: '#CBD5E1', rating: 86 },
  { id: 'wi', name: 'West Indies', short: 'WI', primary: '#7A003C', secondary: '#FFC20F', rating: 85 },
  { id: 'sl', name: 'Sri Lanka', short: 'SL', primary: '#003DA5', secondary: '#FFC20F', rating: 83 },
  { id: 'ban', name: 'Bangladesh', short: 'BAN', primary: '#006B3F', secondary: '#D62828', rating: 82 },
  { id: 'afg', name: 'Afghanistan', short: 'AFG', primary: '#0057B8', secondary: '#D62828', rating: 84 },
];

export const SHOTS: ShotDef[] = [
  {
    id: 'back_leg',
    label: 'Pull Shot',
    foot: 'BACK',
    side: 'LEG',
    keyHint: 'Q',
    baseAngle: -68,
    idealLengths: ['short'],
    idealLines: ['middle', 'leg_stump', 'down_leg', 'off_stump'],
    powerMult: 1.12,
  },
  {
    id: 'back_middle',
    label: 'Back-Foot Punch',
    foot: 'BACK',
    side: 'MIDDLE',
    keyHint: 'W',
    baseAngle: -8,
    idealLengths: ['short', 'good'],
    idealLines: ['off_stump', 'middle', 'leg_stump'],
    powerMult: 0.92,
  },
  {
    id: 'back_off',
    label: 'Cut Shot',
    foot: 'BACK',
    side: 'OFF',
    keyHint: 'E',
    baseAngle: 76,
    idealLengths: ['short', 'good'],
    idealLines: ['outside_off', 'wide_off', 'off_stump'],
    powerMult: 1.06,
  },
  {
    id: 'front_leg',
    label: 'Flick',
    foot: 'FRONT',
    side: 'LEG',
    keyHint: 'A',
    baseAngle: -46,
    idealLengths: ['full', 'yorker', 'good'],
    idealLines: ['middle', 'leg_stump', 'down_leg'],
    powerMult: 1.04,
  },
  {
    id: 'front_middle',
    label: 'Straight Drive',
    foot: 'FRONT',
    side: 'MIDDLE',
    keyHint: 'S',
    baseAngle: 2,
    idealLengths: ['full', 'good', 'yorker'],
    idealLines: ['off_stump', 'middle', 'leg_stump'],
    powerMult: 1.05,
  },
  {
    id: 'front_off',
    label: 'Cover Drive',
    foot: 'FRONT',
    side: 'OFF',
    keyHint: 'D',
    baseAngle: 44,
    idealLengths: ['full', 'good'],
    idealLines: ['outside_off', 'wide_off', 'off_stump'],
    powerMult: 1.08,
  },
];

export const FIELD_PRESETS: Record<FieldPresetId, { label: string; fielders: FielderPos[] }> = {
  aggressive: {
    label: 'Aggressive',
    fielders: [
      { name: 'Slip', angle: 145, dist: 0.34 },
      { name: 'Gully', angle: 118, dist: 0.38 },
      { name: 'Point', angle: 88, dist: 0.48 },
      { name: 'Cover', angle: 48, dist: 0.50 },
      { name: 'Mid-Off', angle: 16, dist: 0.52 },
      { name: 'Mid-On', angle: -18, dist: 0.52 },
      { name: 'Mid-Wicket', angle: -54, dist: 0.54 },
      { name: 'Square Leg', angle: -92, dist: 0.50 },
      { name: 'Fine Leg', angle: -138, dist: 0.72 },
    ],
  },
  balanced: {
    label: 'Balanced',
    fielders: [
      { name: 'Third Man', angle: 132, dist: 0.76 },
      { name: 'Point', angle: 86, dist: 0.56 },
      { name: 'Deep Cover', angle: 50, dist: 0.84 },
      { name: 'Mid-Off', angle: 18, dist: 0.58 },
      { name: 'Long-On', angle: -22, dist: 0.86 },
      { name: 'Mid-Wicket', angle: -58, dist: 0.62 },
      { name: 'Deep Square', angle: -94, dist: 0.86 },
      { name: 'Fine Leg', angle: -135, dist: 0.78 },
      { name: 'Extra Cover', angle: 34, dist: 0.60 },
    ],
  },
  defensive: {
    label: 'Defensive',
    fielders: [
      { name: 'Third Man', angle: 130, dist: 0.88 },
      { name: 'Deep Point', angle: 88, dist: 0.88 },
      { name: 'Deep Cover', angle: 52, dist: 0.90 },
      { name: 'Long-Off', angle: 18, dist: 0.92 },
      { name: 'Long-On', angle: -18, dist: 0.92 },
      { name: 'Cow Corner', angle: -52, dist: 0.90 },
      { name: 'Deep Square', angle: -90, dist: 0.90 },
      { name: 'Fine Leg', angle: -132, dist: 0.88 },
      { name: 'Cover Ring', angle: 40, dist: 0.52 },
    ],
  },
};

export const SCENARIOS: ScenarioDef[] = [
  {
    id: 'last_over_18',
    title: 'Last Over: 18 Needed',
    subtitle: 'Six legal deliveries under Mumbai floodlights. Clear the rope twice to pull off the heist.',
    stadiumId: 'mumbai',
    playerTeamId: 'ind',
    opponentTeamId: 'aus',
    role: 'batting',
    targetRuns: 18,
    ballsRemaining: 6,
    wicketsLeft: 3,
    bowlingFocus: 'fast',
    difficultyLabel: 'Pro',
  },
  {
    id: 'yorker_test',
    title: 'Death-Over Yorker Test',
    subtitle: 'Face 12 pinpoint yorkers and swinging thunderbolts in Cape Town with only 2 wickets standing.',
    stadiumId: 'capetown',
    playerTeamId: 'sa',
    opponentTeamId: 'pak',
    role: 'batting',
    targetRuns: 20,
    ballsRemaining: 12,
    wicketsLeft: 2,
    bowlingFocus: 'yorker',
    difficultyLabel: 'Legend',
  },
  {
    id: 'spin_web',
    title: 'Spin Trap in Islamabad',
    subtitle: 'The ball grips and turns sharply. Read the ring and chase 16 runs in 12 balls against wrist spin.',
    stadiumId: 'islamabad',
    playerTeamId: 'pak',
    opponentTeamId: 'afg',
    role: 'batting',
    targetRuns: 16,
    ballsRemaining: 12,
    wicketsLeft: 4,
    bowlingFocus: 'spin',
    difficultyLabel: 'Pro',
  },
  {
    id: 'defend_10',
    title: 'Defend 10 Off the Final Over',
    subtitle: 'Switch to bowler POV in Dubai. Hit your yorkers and keep your nerve with 10 runs to spare.',
    stadiumId: 'dubai',
    playerTeamId: 'eng',
    opponentTeamId: 'ind',
    role: 'bowling',
    targetRuns: 11,
    ballsRemaining: 6,
    wicketsLeft: 4,
    bowlingFocus: 'mixed',
    difficultyLabel: 'Pro',
  },
  {
    id: 'powerplay_blitz',
    title: 'Powerplay Blitz',
    subtitle: 'Exploit the fielding circle at Lord’s! Smash 32 runs in 12 deliveries to win the thriller.',
    stadiumId: 'london',
    playerTeamId: 'wi',
    opponentTeamId: 'eng',
    role: 'batting',
    targetRuns: 32,
    ballsRemaining: 12,
    wicketsLeft: 5,
    bowlingFocus: 'mixed',
    difficultyLabel: 'Club',
  },
  {
    id: 'final_wicket',
    title: 'Final Wicket Showdown',
    subtitle: 'Last pair at the crease. Need 10 runs off 6 balls with zero margin for error.',
    stadiumId: 'mumbai',
    playerTeamId: 'nz',
    opponentTeamId: 'sa',
    role: 'batting',
    targetRuns: 10,
    ballsRemaining: 6,
    wicketsLeft: 1,
    bowlingFocus: 'mixed',
    difficultyLabel: 'Legend',
  },
];

export const DEFAULT_SETTINGS: SettingsState = {
  handedness: 'RHB',
  difficulty: 'pro',
  showBounceRing: true,
  soundEnabled: true,
  crowdEnabled: true,
  controlMode: 'swipe',
};

export const DEFAULT_STATS: SavedStats = {
  matchesPlayed: 0,
  matchesWon: 0,
  highScore: 0,
  totalRuns: 0,
  totalSixes: 0,
  totalFours: 0,
  totalWickets: 0,
  bestBowling: null,
  tournamentsWon: 0,
  scenariosCompleted: [],
  longestSixM: 0,
  perfectShots: 0,
};

const LEGACY_SETTINGS_KEY = 'shadow_cricket_settings_v1';
const SETTINGS_KEY = 'shadow_cricket_settings_v2';
const STATS_KEY = 'shadow_cricket_stats_v1';

export function loadSettings(): SettingsState {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SettingsState>;
      const mode =
        parsed.controlMode === 'camera' || parsed.controlMode === 'buttons' || parsed.controlMode === 'swipe'
          ? parsed.controlMode
          : 'swipe';
      return { ...DEFAULT_SETTINGS, ...parsed, controlMode: mode };
    }
    // One-time migration from v1: preserve user preferences, reset controlMode to Touch ('swipe')
    const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Partial<SettingsState>;
      return {
        ...DEFAULT_SETTINGS,
        handedness: legacy.handedness === 'LHB' ? 'LHB' : 'RHB',
        difficulty:
          legacy.difficulty === 'club' || legacy.difficulty === 'pro' || legacy.difficulty === 'legend'
            ? legacy.difficulty
            : DEFAULT_SETTINGS.difficulty,
        showBounceRing:
          typeof legacy.showBounceRing === 'boolean' ? legacy.showBounceRing : DEFAULT_SETTINGS.showBounceRing,
        soundEnabled:
          typeof legacy.soundEnabled === 'boolean' ? legacy.soundEnabled : DEFAULT_SETTINGS.soundEnabled,
        crowdEnabled:
          typeof legacy.crowdEnabled === 'boolean' ? legacy.crowdEnabled : DEFAULT_SETTINGS.crowdEnabled,
        controlMode: 'swipe',
      };
    }
    return DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(s: SettingsState): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // ignore storage quota errors
  }
}

export function loadStats(): SavedStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return DEFAULT_STATS;
    return { ...DEFAULT_STATS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_STATS;
  }
}

export function saveStats(s: SavedStats): void {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(s));
  } catch {
    // ignore storage quota errors
  }
}

export function getStadium(id: string): StadiumDef {
  return STADIUMS.find((s) => s.id === id) ?? STADIUMS[0];
}

export function getTeam(id: string): TeamDef {
  return TEAMS.find((t) => t.id === id) ?? TEAMS[0];
}

export function getShotDef(id: string): ShotDef {
  return SHOTS.find((s) => s.id === id) ?? SHOTS[4];
}

export function formatOvers(balls: number): string {
  const over = Math.floor(balls / 6);
  const rem = balls % 6;
  return `${over}.${rem}`;
}

export const XAPK_ANALYSIS_SECTIONS = [
  {
    title: 'Engine & Architecture',
    detail:
      'Original XAPK (Shadow Cricket v2.7.0, 144MB) runs on Flutter + Dart AOT (libapp.so), Google ML Kit Pose Detection (mlkit_pose) for body tracking, and SoLoud C++ audio (libflutter_soloud_plugin.so).',
  },
  {
    title: '6-Zone Batting Matrix',
    detail:
      'Extracted directly from demonstration specs: Front Foot (Cover Drive, Straight Drive, Flick) and Back Foot (Cut Shot, Back-Foot Punch, Pull Shot) plus a Lofted Power modifier and full RHB/LHB mirroring.',
  },
  {
    title: '3-Phase Bowling System',
    detail:
      'Bowler POV mirrors the original flow: Over/Around the wicket side select, interactive pitch target grid (Yorker, Full, Good Length, Short across Wide Off to Down Leg), and release timing meter.',
  },
  {
    title: 'Physics & Stadium Conditions',
    detail:
      'Real-time swing, spin turn, bounce height multipliers, and outfield speeds across Mumbai, London, Dubai, Cape Town, and Islamabad, paired with dynamic bounce rings and timing feedback bands.',
  },
  {
    title: 'Visuals, Audio & Radar',
    detail:
      'Bebas Neue broadcast numerals, electric lime (#78FF06) active cues on deep navy slates, animated stumps & bails shatter, umpire signals, contextual commentary, and post-shot Wagon Wheel radar.',
  },
];
