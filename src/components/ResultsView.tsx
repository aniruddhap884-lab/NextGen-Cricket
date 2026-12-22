import { RotateCcw, Home, ArrowRight, Trophy } from 'lucide-react';
import { formatOvers, getStadium, getTeam } from '../game/data';
import type { Handedness, MatchResultSummary } from '../game/types';
import { WagonWheel } from './WagonWheel';

interface ResultsViewProps {
  result: MatchResultSummary;
  handedness: Handedness;
  onPlayAgain: () => void;
  onMenu: () => void;
  onReturnToTournament?: () => void;
}

export function ResultsView({
  result,
  handedness,
  onPlayAgain,
  onMenu,
  onReturnToTournament,
}: ResultsViewProps) {
  const playerTeam = getTeam(result.config.playerTeamId);
  const opponentTeam = getTeam(result.config.opponentTeamId);
  const stadium = getStadium(result.config.stadiumId);
  const strikeRate =
    result.playerBalls > 0 ? ((result.playerRuns / result.playerBalls) * 100).toFixed(1) : '0.0';
  const battingBalls = result.ballLog.filter((b) => b.role === 'batting');
  const radarBalls = battingBalls.length > 0 ? battingBalls : result.ballLog;
  const radarTitle = battingBalls.length > 0 ? 'Shot Wagon Wheel' : 'Opponent Wagon Wheel';

  return (
    <div className="min-h-[var(--app-height,100dvh)] px-safe pt-safe pb-safe sm:px-8 py-6 sm:py-8 max-w-5xl mx-auto">
      {/* Header Banner */}
      <div className="rounded-2xl border border-white/10 bg-[#0D1628]/92 overflow-hidden">
        <div className="relative h-36 sm:h-44">
          <img
            src={stadium.image}
            alt={stadium.name}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0D1628] via-[#0D1628]/65 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 p-5 sm:p-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="text-xs text-slate-300 mb-1">
                {stadium.name} · {stadium.city}
                {result.earnedNewRecord ? ' · New High Score' : ''}
              </div>
              <h1
                className={`font-display text-4xl sm:text-5xl leading-none ${
                  result.didWin === true
                    ? 'text-[#78FF06]'
                    : result.didWin === false
                      ? 'text-red-400'
                      : 'text-[#FFC20F]'
                }`}
              >
                {result.title}
              </h1>
              <p className="text-sm text-slate-200 mt-1">{result.subtitle}</p>
            </div>
            {result.didWin === true && (
              <Trophy className="w-10 h-10 text-[#FFC20F] hidden sm:block" />
            )}
          </div>
        </div>

        {/* Scores Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10 border-t border-white/10">
          <div className="p-4">
            <div className="text-xs text-slate-400">{playerTeam.name}</div>
            <div className="font-display text-3xl text-white mt-0.5 tabular-nums">
              {result.playerRuns}/{result.playerWickets}
            </div>
            <div className="text-xs font-mono-num text-slate-400">{formatOvers(result.playerBalls)} ov</div>
          </div>
          {result.config.mode !== 'nets' ? (
            <div className="p-4">
              <div className="text-xs text-slate-400">{opponentTeam.name}</div>
              <div className="font-display text-3xl text-white mt-0.5 tabular-nums">
                {result.opponentRuns}/{result.opponentWickets}
              </div>
              <div className="text-xs font-mono-num text-slate-400">{formatOvers(result.opponentBalls)} ov</div>
            </div>
          ) : (
            <div className="p-4">
              <div className="text-xs text-slate-400">Perfect Timing</div>
              <div className="font-display text-3xl text-[#78FF06] mt-0.5 tabular-nums">
                {result.bestTimingCount}
              </div>
              <div className="text-xs text-slate-400">sweet-spot hits</div>
            </div>
          )}
          <div className="p-4">
            <div className="text-xs text-slate-400">Strike Rate</div>
            <div className="font-display text-3xl text-white mt-0.5 tabular-nums">{strikeRate}</div>
            <div className="text-xs text-slate-400">
              {result.fours} fours · {result.sixes} sixes
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-400">Longest Six</div>
            <div className="font-display text-3xl text-[#FFC20F] mt-0.5 tabular-nums">
              {result.longestSixM > 0 ? `${result.longestSixM}m` : '—'}
            </div>
            <div className="text-xs text-slate-400">
              {result.wicketsTaken > 0 ? `${result.wicketsTaken} wickets taken` : `${result.bestTimingCount} perfect`}
            </div>
          </div>
        </div>
      </div>

      {/* Radar + Ball Log */}
      <div className="mt-6 grid grid-cols-1 md:grid-cols-5 gap-6">
        <div className="md:col-span-2 rounded-xl border border-white/10 bg-[#0D1628]/88 p-5 flex flex-col items-center">
          <div className="w-full flex items-center justify-between mb-3">
            <h2 className="font-display text-xl text-white">{radarTitle}</h2>
            <span className="text-xs text-slate-400">{handedness}</span>
          </div>
          <WagonWheel
            balls={radarBalls}
            fieldPreset={result.config.fieldPreset}
            handedness={handedness}
            size={216}
            highlightLast={false}
          />
          <div className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-[#FFC20F] inline-block" /> Six
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-[#78FF06] inline-block" /> Four
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-[#38BDF8] inline-block" /> 2–3
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-red-500 inline-block" /> Wicket
            </span>
          </div>
        </div>

        <div className="md:col-span-3 rounded-xl border border-white/10 bg-[#0D1628]/88 p-5 flex flex-col">
          <h2 className="font-display text-xl text-white mb-3">Ball-by-Ball Recap</h2>
          <div className="overflow-y-auto max-h-72 divide-y divide-white/8 pr-1">
            {result.ballLog.length === 0 ? (
              <p className="text-sm text-slate-400 py-6 text-center">No deliveries faced yet.</p>
            ) : (
              [...result.ballLog].reverse().map((b, i) => (
                <div key={i} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono-num text-xs text-slate-400 w-9 shrink-0">
                      {b.over}.{b.ballInOver}
                    </span>
                    <span
                      className={`font-display text-lg w-8 text-center shrink-0 ${
                        b.dismissal
                          ? 'text-red-400'
                          : b.isSix
                            ? 'text-[#FFC20F]'
                            : b.isFour
                              ? 'text-[#78FF06]'
                              : b.isWide || b.isNoBall
                                ? 'text-rose-300'
                                : 'text-slate-200'
                      }`}
                    >
                      {b.dismissal ? 'W' : b.isWide ? 'Wd' : b.isNoBall ? 'Nb' : b.runs}
                    </span>
                    <div className="min-w-0">
                      <div className="text-slate-100 truncate">
                        {b.shotLabel} · {b.deliveryLabel}
                      </div>
                      <div className="text-xs text-slate-400 truncate">
                        {b.timing}
                        {b.distanceM > 0 ? ` · ${b.distanceM}m` : ''} · {b.speedKph} kph
                      </div>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono-num text-slate-500 shrink-0">
                    {b.role === 'batting' ? 'BAT' : 'BWL'}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Action Buttons */}
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3 pb-4">
        {onReturnToTournament ? (
          <button
            onClick={onReturnToTournament}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-3 rounded-lg bg-[#78FF06] text-[#090F1B] font-semibold text-sm hover:brightness-105 transition-all cursor-pointer"
          >
            Continue Shadow Cup
            <ArrowRight className="w-4 h-4" />
          </button>
        ) : (
          <button
            onClick={onPlayAgain}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-3 rounded-lg bg-[#78FF06] text-[#090F1B] font-semibold text-sm hover:brightness-105 transition-all cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Play Again
          </button>
        )}
        <button
          onClick={onMenu}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-3 rounded-lg border border-white/15 bg-white/5 text-white font-medium text-sm hover:bg-white/10 transition-colors cursor-pointer"
        >
          <Home className="w-4 h-4" />
          Main Menu
        </button>
      </div>
    </div>
  );
}
