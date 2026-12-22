import { Trophy, Play, ArrowLeft } from 'lucide-react';
import { getStadium, getTeam } from '../game/data';
import type { TournamentBracketMatch, TournamentState } from '../game/types';

interface TournamentViewProps {
  tournament: TournamentState;
  onPlayMatch: (match: TournamentBracketMatch) => void;
  onBack: () => void;
  onReset: () => void;
}

export function TournamentView({ tournament, onPlayMatch, onBack, onReset }: TournamentViewProps) {
  const qfs = tournament.matches.filter((m) => m.round === 'QF');
  const sfs = tournament.matches.filter((m) => m.round === 'SF');
  const finalMatch = tournament.matches.find((m) => m.round === 'FINAL');
  const playerTeam = getTeam(tournament.playerTeamId);
  const champion = tournament.championId ? getTeam(tournament.championId) : null;

  const isPlayerNext = (m: TournamentBracketMatch) =>
    !m.winnerId &&
    m.round === tournament.currentRound &&
    (m.teamAId === tournament.playerTeamId || m.teamBId === tournament.playerTeamId);

  const renderMatch = (m: TournamentBracketMatch) => {
    const a = m.teamAId ? getTeam(m.teamAId) : null;
    const b = m.teamBId ? getTeam(m.teamBId) : null;
    const active = isPlayerNext(m);
    const stadium = getStadium(
      m.round === 'QF'
        ? tournament.stadiumOrder[0]
        : m.round === 'SF'
          ? tournament.stadiumOrder[1]
          : tournament.stadiumOrder[2]
    );

    return (
      <div
        key={m.id}
        className={`rounded-xl border p-3.5 transition-colors ${
          active
            ? 'border-[#78FF06]/70 bg-[#101D33]/95'
            : 'border-white/10 bg-[#0D1628]/85'
        }`}
      >
        <div className="flex items-center justify-between text-[11px] text-slate-400 mb-2">
          <span>{m.round}</span>
          <span>{stadium.city}</span>
        </div>

        <div className="space-y-1.5">
          {[a, b].map((t, idx) => {
            if (!t) {
              return (
                <div key={idx} className="flex items-center justify-between py-1 px-2 rounded bg-white/5 text-xs text-slate-500">
                  <span>TBD</span>
                </div>
              );
            }
            const won = m.winnerId === t.id;
            const isUser = t.id === tournament.playerTeamId;
            return (
              <div
                key={t.id}
                className={`flex items-center justify-between py-1.5 px-2.5 rounded-lg text-sm ${
                  won
                    ? 'bg-[#78FF06]/12 text-white font-semibold'
                    : m.winnerId
                      ? 'bg-white/5 text-slate-400'
                      : 'bg-white/5 text-slate-100'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: t.primary }} />
                  <span className="truncate">{t.name}</span>
                  {isUser && <span className="text-[10px] text-[#78FF06] font-mono-num">YOU</span>}
                </div>
                <span className="text-xs font-mono-num text-slate-400">{won ? 'WIN' : ''}</span>
              </div>
            );
          })}
        </div>

        {m.scoreSummary && (
          <div className="mt-2 text-[11px] text-slate-400 font-mono-num">{m.scoreSummary}</div>
        )}

        {active && (
          <button
            onClick={() => onPlayMatch(m)}
            className="mt-3 w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-[#78FF06] text-[#090F1B] font-semibold text-sm hover:brightness-105 transition-all cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            Play {m.round} Match
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-[var(--app-height,100dvh)] px-safe pt-safe pb-safe sm:px-8 py-6 sm:py-8 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 text-sm text-slate-300 hover:text-white border border-white/12 rounded-lg hover:bg-white/5 transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            Menu
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-3xl sm:text-4xl text-white leading-none truncate">Shadow Cup Bracket</h1>
            <p className="text-xs text-slate-400 mt-1 truncate">
              {playerTeam.name} · Knockout Championship · 2 Overs Per Match
            </p>
          </div>
        </div>
        <button
          onClick={onReset}
          className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white border border-white/12 rounded-lg hover:bg-white/5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          New Draw
        </button>
      </div>

      {champion && (
        <div className="mt-6 rounded-xl border border-[#FFC20F]/50 bg-[#1B180B]/85 p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Trophy className="w-10 h-10 text-[#FFC20F] shrink-0" />
            <div>
              <h2 className="font-display text-3xl text-[#FFC20F]">
                {champion.id === tournament.playerTeamId
                  ? `${champion.name} Are Shadow Cup Champions`
                  : `${champion.name} Lift The Trophy`}
              </h2>
              <p className="text-sm text-slate-300">
                {champion.id === tournament.playerTeamId
                  ? 'Flawless knockout run completed. Start a new draw to defend your title.'
                  : 'Better luck next tournament. Reset the draw to challenge again.'}
              </p>
            </div>
          </div>
          <button
            onClick={onReset}
            className="px-5 py-2.5 rounded-lg bg-[#FFC20F] text-[#090F1B] font-semibold text-sm hover:brightness-105 transition-all cursor-pointer whitespace-nowrap"
          >
            Play New Cup
          </button>
        </div>
      )}

      <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-6 items-center">
        <div className="space-y-4">
          <div className="text-xs font-mono-num text-slate-400">Quarterfinals</div>
          {qfs.map(renderMatch)}
        </div>
        <div className="space-y-6">
          <div className="text-xs font-mono-num text-slate-400">Semifinals</div>
          {sfs.map(renderMatch)}
        </div>
        <div className="space-y-4">
          <div className="text-xs font-mono-num text-[#FFC20F]">Grand Final</div>
          {finalMatch && renderMatch(finalMatch)}
        </div>
      </div>
    </div>
  );
}
