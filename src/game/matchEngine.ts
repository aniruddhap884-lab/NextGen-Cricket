import type {
  BallRecord,
  DeliverySpec,
  Handedness,
  InningsRole,
  MatchConfig,
  MatchResultSummary,
  ShotOutcome,
  ShotZone,
  UmpireSignal,
} from './types';

export interface BatterStats {
  name: string;
  handedness: Handedness;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
}

export interface InningsState {
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
  wides: number;
  noBalls: number;
  striker: BatterStats;
  nonStriker: BatterStats;
  nextBatterIdx: number;
  inningsEnded: boolean;
  endReason: 'all_out' | 'overs_complete' | 'target_chased' | null;
}

export function getBatterHandedness(batterNum: number): Handedness {
  // Authentic left/right batting order mix (#2, #5, #7 left-handers)
  return batterNum === 2 || batterNum === 5 || batterNum === 7 ? 'LHB' : 'RHB';
}

export function createInningsState(teamShort: string): InningsState {
  return {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    wides: 0,
    noBalls: 0,
    striker: { name: `${teamShort} #1`, handedness: getBatterHandedness(1), runs: 0, balls: 0, fours: 0, sixes: 0 },
    nonStriker: { name: `${teamShort} #2`, handedness: getBatterHandedness(2), runs: 0, balls: 0, fours: 0, sixes: 0 },
    nextBatterIdx: 3,
    inningsEnded: false,
    endReason: null,
  };
}

/**
 * Single source of truth mapping a resolved ShotOutcome to the official cricket umpire signal.
 * Never calculated independently from animations or UI state.
 */
export function resolveUmpireSignal(outcome: ShotOutcome | null): UmpireSignal {
  if (!outcome) return 'idle';
  if (outcome.isNoBall) return 'noball';
  if (outcome.isWide) return 'wide';
  if (outcome.dismissal !== null) return 'out';
  if (outcome.isSix) return 'six';
  if (outcome.isFour) return 'four';
  return 'idle';
}

export function getEffectiveMaxWickets(wicketsLimit: number): number {
  return Math.min(10, Math.max(1, Math.floor(wicketsLimit)));
}

export interface BallResolutionResult {
  next: InningsState;
  recorded: boolean;
  record: BallRecord | null;
}

/**
 * Pure, atomic cricket innings state transition:
 * - Hard-caps wickets at min(10, wicketsLimit) and locks innings immediately on 10th wicket / target / overs.
 * - Ignores any subsequent call once inningsEnded or wickets >= effectiveMaxWickets.
 * - Handles legal vs Wide / No-Ball deliveries, extras, strike rotation, and batter dismissals cleanly.
 */
export function applyBallOutcome(
  state: InningsState,
  outcome: ShotOutcome,
  delivery: DeliverySpec,
  role: InningsRole,
  teamShort: string,
  maxOvers: number,
  wicketsLimit: number,
  targetRuns: number | null
): BallResolutionResult {
  const maxWkts = getEffectiveMaxWickets(wicketsLimit);
  if (state.inningsEnded || state.wickets >= maxWkts) {
    return { next: state, recorded: false, record: null };
  }

  const isDeadBall = Boolean(outcome.isDeadBall);
  const isWide = !isDeadBall && Boolean(outcome.isWide);
  const isNoBall = !isDeadBall && Boolean(outcome.isNoBall);
  const isLegal = !isDeadBall && !isWide && !isNoBall;

  const overIdx = Math.floor(state.legalBalls / 6);
  const ballInOver = (state.legalBalls % 6) + (isLegal ? 1 : 0);

  const batRuns = isDeadBall || isWide ? 0 : isNoBall ? Math.max(0, outcome.runs - 1) : outcome.runs;
  const extraRuns = isDeadBall ? 0 : (isWide ? Math.max(1, outcome.runs) : 0) + (isNoBall ? 1 : 0);

  const nextRuns = state.runs + (isDeadBall ? 0 : outcome.runs);
  const nextLegalBalls = state.legalBalls + (isLegal ? 1 : 0);

  const validDismissal = isLegal ? outcome.dismissal : null;
  const nextWickets = validDismissal ? Math.min(maxWkts, state.wickets + 1) : state.wickets;

  const targetChased = targetRuns !== null && nextRuns >= targetRuns;
  const allOut = nextWickets >= maxWkts;
  const oversDone = maxOvers < 99 && nextLegalBalls >= maxOvers * 6;
  const inningsEnded = targetChased || allOut || oversDone;
  const endReason: InningsState['endReason'] = targetChased
    ? 'target_chased'
    : allOut
      ? 'all_out'
      : oversDone
        ? 'overs_complete'
        : null;

  let striker: BatterStats = {
    ...state.striker,
    runs: state.striker.runs + batRuns,
    balls: state.striker.balls + (isWide || isDeadBall ? 0 : 1),
    fours: state.striker.fours + (outcome.isFour ? 1 : 0),
    sixes: state.striker.sixes + (outcome.isSix ? 1 : 0),
  };
  let nonStriker: BatterStats = { ...state.nonStriker };
  let nextBatterIdx = state.nextBatterIdx;

  if (!inningsEnded) {
    if (validDismissal && nextBatterIdx <= 11) {
      striker = {
        name: `${teamShort} #${nextBatterIdx}`,
        handedness: getBatterHandedness(nextBatterIdx),
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
      };
      nextBatterIdx += 1;
    } else if (batRuns % 2 === 1) {
      const tmp = striker;
      striker = nonStriker;
      nonStriker = tmp;
    }

    // End of over strike swap
    if (isLegal && nextLegalBalls > 0 && nextLegalBalls % 6 === 0) {
      const tmp = striker;
      striker = nonStriker;
      nonStriker = tmp;
    }
  }

  const record: BallRecord = {
    over: overIdx,
    ballInOver,
    runs: outcome.runs,
    isWide,
    isNoBall,
    isFour: outcome.isFour,
    isSix: outcome.isSix,
    dismissal: validDismissal,
    shotLabel: outcome.shotLabel,
    timing: outcome.timing,
    deliveryLabel: delivery.label,
    speedKph: delivery.speedKph,
    distanceM: outcome.distanceM,
    radarAngle: outcome.radarAngle,
    radarDistFrac: outcome.radarDistFrac,
    commentary: outcome.commentary,
    role,
  };

  return {
    recorded: true,
    record,
    next: {
      runs: nextRuns,
      wickets: nextWickets,
      legalBalls: nextLegalBalls,
      extras: state.extras + extraRuns,
      wides: state.wides + (isWide ? 1 : 0),
      noBalls: state.noBalls + (isNoBall ? 1 : 0),
      striker,
      nonStriker,
      nextBatterIdx,
      inningsEnded,
      endReason,
    },
  };
}

export interface SwipeShotMapping {
  zone: ShotZone;
  lofted: boolean;
}

/**
 * Shared swipe-to-shot mapping supporting both short snappy flicks (>=26px)
 * and long sweeping lofts (>=105px upward), mirrored cleanly for RHB/LHB.
 */
export function mapSwipeToShot(
  dx: number,
  dy: number,
  handedness: Handedness,
  manualLoft: boolean
): SwipeShotMapping | null {
  const dist = Math.hypot(dx, dy);
  if (dist < 26) return null;

  const mirror = handedness === 'RHB' ? 1 : -1;
  const dirX = dx * mirror;
  const isUpwardBackFoot = dy < -20 && Math.abs(dy) >= Math.abs(dx) * 0.42;

  let zone: ShotZone;
  if (isUpwardBackFoot) {
    if (dirX > 24) zone = 'back_off';
    else if (dirX < -24) zone = 'back_leg';
    else zone = 'back_middle';
  } else {
    if (dirX > 24) zone = 'front_off';
    else if (dirX < -24) zone = 'front_leg';
    else zone = 'front_middle';
  }

  const lofted = manualLoft || (dist >= 105 && dy <= -48);
  return { zone, lofted };
}

export function resolveMatchOutcome(
  config: MatchConfig,
  playerName: string,
  opponentName: string,
  finalPlayerRuns: number,
  finalPlayerWkts: number,
  finalPlayerBalls: number,
  finalOppRuns: number,
  finalOppWkts: number,
  finalOppBalls: number,
  lastRole: InningsRole,
  inningsNum: 1 | 2,
  log: BallRecord[]
): MatchResultSummary {
  let didWin: boolean | null = null;
  let isTie = false;
  let title = 'Session Complete';
  let subtitle = 'Great practice work in the nets.';
  const maxWkts = getEffectiveMaxWickets(config.wicketsLimit);

  if (config.mode !== 'nets') {
    if (config.mode === 'scenario') {
      const target = config.targetRuns ?? 18;
      if (config.role === 'batting') {
        didWin = finalPlayerRuns >= target;
        title = didWin ? 'Scenario Cleared' : 'Scenario Failed';
        subtitle = didWin
          ? `Chased ${target} in ${Math.floor(finalPlayerBalls / 6)}.${finalPlayerBalls % 6} overs!`
          : `Finished ${target - finalPlayerRuns} runs short.`;
      } else {
        didWin = finalOppRuns < target;
        title = didWin ? 'Victory Defended' : 'Target Reached';
        subtitle = didWin
          ? `Held ${opponentName} to ${finalOppRuns}/${finalOppWkts}!`
          : `${opponentName} chased it down.`;
      }
    } else if (!config.twoInnings) {
      if (config.role === 'batting') {
        didWin = finalPlayerWkts < maxWkts || finalPlayerRuns > 0 ? true : null;
        title = `${playerName} Innings Complete`;
        subtitle = `Posted ${finalPlayerRuns}/${finalPlayerWkts} in ${Math.floor(finalPlayerBalls / 6)}.${finalPlayerBalls % 6} overs.`;
      } else {
        didWin = true;
        title = `${playerName} Bowling Complete`;
        subtitle = `Restricted ${opponentName} to ${finalOppRuns}/${finalOppWkts}.`;
      }
    } else {
      if (finalPlayerRuns > finalOppRuns) {
        didWin = true;
        const wicketsLeft = Math.max(0, maxWkts - finalPlayerWkts);
        title = `${playerName} Win`;
        subtitle =
          lastRole === 'batting' && inningsNum === 2
            ? `Won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}.`
            : `Won by ${finalPlayerRuns - finalOppRuns} run${finalPlayerRuns - finalOppRuns === 1 ? '' : 's'}.`;
      } else if (finalPlayerRuns < finalOppRuns) {
        didWin = false;
        const oppWktsLeft = Math.max(0, maxWkts - finalOppWkts);
        title = `${opponentName} Win`;
        subtitle =
          lastRole === 'bowling' && inningsNum === 2
            ? `Chased down with ${oppWktsLeft} wicket${oppWktsLeft === 1 ? '' : 's'} in hand.`
            : `Fell short by ${finalOppRuns - finalPlayerRuns} run${finalOppRuns - finalPlayerRuns === 1 ? '' : 's'}.`;
      } else {
        didWin = false;
        isTie = true;
        title = 'Match Tied';
        subtitle = 'An extraordinary dead-heat finish.';
      }
    }
  }

  const battingLogs = log.filter((b) => b.role === 'batting');
  const bowlingLogs = log.filter((b) => b.role === 'bowling');

  return {
    config,
    playerRuns: finalPlayerRuns,
    playerWickets: finalPlayerWkts,
    playerBalls: finalPlayerBalls,
    opponentRuns: finalOppRuns,
    opponentWickets: finalOppWkts,
    opponentBalls: finalOppBalls,
    didWin,
    isTie,
    title,
    subtitle,
    ballLog: log,
    bestTimingCount: battingLogs.filter((b) => b.timing === 'PERFECT').length,
    longestSixM: Math.max(0, ...battingLogs.filter((b) => b.isSix).map((b) => b.distanceM)),
    fours: battingLogs.filter((b) => b.isFour).length,
    sixes: battingLogs.filter((b) => b.isSix).length,
    wicketsTaken: bowlingLogs.filter((b) => Boolean(b.dismissal)).length,
  };
}
