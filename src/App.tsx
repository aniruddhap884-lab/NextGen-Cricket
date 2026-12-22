// Shadow Cricket / NEXTGEN CRICKET
import { useEffect, useRef, useState } from 'react';
import {
  Play,
  Trophy,
  Target,
  Crosshair,
  Settings,
  Volume2,
  VolumeX,
  Check,
  X,
  ArrowRight,
  ChevronRight,
} from 'lucide-react';
import { MatchView } from './components/MatchView';
import { ResultsView } from './components/ResultsView';
import { TournamentView } from './components/TournamentView';
import { soundEngine } from './game/audio';
import {
  EMBLEM_IMAGE,
  FIELD_PRESETS,
  SCENARIOS,
  STADIUMS,
  TEAMS,
  XAPK_ANALYSIS_SECTIONS,
  getStadium,
  getTeam,
  loadSettings,
  loadStats,
  saveSettings,
  saveStats,
} from './game/data';
import type {
  ControlMode,
  Difficulty,
  FieldPresetId,
  InningsRole,
  MatchConfig,
  MatchResultSummary,
  SavedStats,
  ScenarioDef,
  ScreenState,
  SettingsState,
  StadiumId,
  TournamentBracketMatch,
  TournamentState,
} from './game/types';

function createTournament(playerTeamId: string): TournamentState {
  const others = TEAMS.filter((t) => t.id !== playerTeamId)
    .sort(() => Math.random() - 0.5)
    .slice(0, 7)
    .map((t) => t.id);
  const participants = [playerTeamId, ...others];
  const stadiumOrder: StadiumId[] = ['london', 'dubai', 'mumbai'];
  return {
    playerTeamId,
    stadiumOrder,
    currentRound: 'QF',
    championId: null,
    matches: [
      { id: 'qf1', round: 'QF', teamAId: participants[0], teamBId: participants[1], winnerId: null },
      { id: 'qf2', round: 'QF', teamAId: participants[2], teamBId: participants[3], winnerId: null },
      { id: 'qf3', round: 'QF', teamAId: participants[4], teamBId: participants[5], winnerId: null },
      { id: 'qf4', round: 'QF', teamAId: participants[6], teamBId: participants[7], winnerId: null },
      { id: 'sf1', round: 'SF', teamAId: null, teamBId: null, winnerId: null },
      { id: 'sf2', round: 'SF', teamAId: null, teamBId: null, winnerId: null },
      { id: 'final', round: 'FINAL', teamAId: null, teamBId: null, winnerId: null },
    ],
  };
}

function simulateWinner(teamAId: string, teamBId: string): { winnerId: string; summary: string } {
  const a = getTeam(teamAId);
  const b = getTeam(teamBId);
  const scoreA = a.rating + Math.random() * 18;
  const scoreB = b.rating + Math.random() * 18;
  const winner = scoreA >= scoreB ? a : b;
  const runs = 20 + Math.floor(Math.random() * 16);
  const margin = 2 + Math.floor(Math.random() * 9);
  return { winnerId: winner.id, summary: `${winner.short} won (${runs} vs ${Math.max(8, runs - margin)})` };
}

export default function App() {
  const [screen, setScreen] = useState<ScreenState>('MENU');
  const [activeTab, setActiveTab] = useState<'play' | 'scenarios' | 'analysis'>('play');
  const [settings, setSettings] = useState<SettingsState>(() => loadSettings());
  const [stats, setStats] = useState<SavedStats>(() => loadStats());
  const statsRef = useRef<SavedStats>(stats);
  statsRef.current = stats;
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  // Match setup state
  const [stadiumId, setStadiumId] = useState<StadiumId>('mumbai');
  const [playerTeamId, setPlayerTeamId] = useState('ind');
  const [opponentTeamId, setOpponentTeamId] = useState('aus');
  const [overs, setOvers] = useState(2);
  const [startRole, setStartRole] = useState<InningsRole>('batting');
  const [twoInnings, setTwoInnings] = useState(true);
  const [fieldPreset, setFieldPreset] = useState<FieldPresetId>('balanced');

  const [matchConfig, setMatchConfig] = useState<MatchConfig | null>(null);
  const [matchKey, setMatchKey] = useState(0);
  const [lastResult, setLastResult] = useState<MatchResultSummary | null>(null);

  const [tournament, setTournament] = useState<TournamentState>(() => createTournament('ind'));
  const [activeTournamentMatchId, setActiveTournamentMatchId] = useState<string | null>(null);

  const activeStadium = getStadium(stadiumId);

  useEffect(() => {
    soundEngine.configure(settings.soundEnabled, settings.crowdEnabled);
    saveSettings(settings);
  }, [settings]);

  const updateSettings = (patch: Partial<SettingsState>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const launchMatch = (cfg: MatchConfig) => {
    soundEngine.playClick();
    setMatchConfig(cfg);
    setMatchKey((k) => k + 1);
    setScreen('PLAYING');
  };

  const launchQuickMatch = () => {
    const opp = opponentTeamId === playerTeamId ? TEAMS.find((t) => t.id !== playerTeamId)!.id : opponentTeamId;
    launchMatch({
      mode: 'quick',
      stadiumId,
      playerTeamId,
      opponentTeamId: opp,
      overs,
      role: startRole,
      twoInnings,
      wicketsLimit: Math.min(10, Math.max(3, overs * 2)),
      fieldPreset,
    });
  };

  const launchNets = (filter: 'mixed' | 'fast' | 'spin' = 'mixed') => {
    const opp = opponentTeamId === playerTeamId ? TEAMS.find((t) => t.id !== playerTeamId)!.id : opponentTeamId;
    launchMatch({
      mode: 'nets',
      stadiumId,
      playerTeamId,
      opponentTeamId: opp,
      overs: 99,
      role: 'batting',
      twoInnings: false,
      wicketsLimit: 99,
      netsFilter: filter,
      fieldPreset: 'balanced',
    });
  };

  const launchScenario = (sc: ScenarioDef) => {
    launchMatch({
      mode: 'scenario',
      stadiumId: sc.stadiumId,
      playerTeamId: sc.playerTeamId,
      opponentTeamId: sc.opponentTeamId,
      overs: Math.ceil(sc.ballsRemaining / 6),
      role: sc.role,
      twoInnings: false,
      targetRuns: sc.targetRuns,
      wicketsLimit: sc.wicketsLeft,
      scenarioId: sc.id,
      fieldPreset: sc.role === 'bowling' ? 'defensive' : 'balanced',
    });
  };

  const handleTournamentMatchStart = (m: TournamentBracketMatch) => {
    if (!m.teamAId || !m.teamBId) return;
    const oppId = m.teamAId === tournament.playerTeamId ? m.teamBId : m.teamAId;
    const stId =
      m.round === 'QF'
        ? tournament.stadiumOrder[0]
        : m.round === 'SF'
          ? tournament.stadiumOrder[1]
          : tournament.stadiumOrder[2];
    setActiveTournamentMatchId(m.id);
    launchMatch({
      mode: 'tournament',
      stadiumId: stId,
      playerTeamId: tournament.playerTeamId,
      opponentTeamId: oppId,
      overs: 2,
      role: 'batting',
      twoInnings: true,
      wicketsLimit: 4,
      fieldPreset: 'balanced',
    });
  };

  const advanceTournament = (matchId: string, didWin: boolean, summaryText: string) => {
    setTournament((prev) => {
      const nextMatches = prev.matches.map((m) => ({ ...m }));
      const cur = nextMatches.find((m) => m.id === matchId);
      if (!cur || !cur.teamAId || !cur.teamBId) return prev;
      const oppId = cur.teamAId === prev.playerTeamId ? cur.teamBId : cur.teamAId;
      cur.winnerId = didWin ? prev.playerTeamId : oppId;
      cur.scoreSummary = summaryText;

      // Simulate sibling matches in the same round
      for (const m of nextMatches) {
        if (m.round === cur.round && m.id !== cur.id && !m.winnerId && m.teamAId && m.teamBId) {
          const sim = simulateWinner(m.teamAId, m.teamBId);
          m.winnerId = sim.winnerId;
          m.scoreSummary = sim.summary;
        }
      }

      // Populate next round slots
      let nextRound: TournamentState['currentRound'] = prev.currentRound;
      let championId: string | null = prev.championId;

      if (cur.round === 'QF') {
        const qf1 = nextMatches.find((m) => m.id === 'qf1')!;
        const qf2 = nextMatches.find((m) => m.id === 'qf2')!;
        const qf3 = nextMatches.find((m) => m.id === 'qf3')!;
        const qf4 = nextMatches.find((m) => m.id === 'qf4')!;
        const sf1 = nextMatches.find((m) => m.id === 'sf1')!;
        const sf2 = nextMatches.find((m) => m.id === 'sf2')!;
        sf1.teamAId = qf1.winnerId;
        sf1.teamBId = qf2.winnerId;
        sf2.teamAId = qf3.winnerId;
        sf2.teamBId = qf4.winnerId;
        nextRound = didWin ? 'SF' : 'DONE';
        if (!didWin) {
          // Simulate remaining to finish bracket
          const s1 = simulateWinner(sf1.teamAId!, sf1.teamBId!);
          const s2 = simulateWinner(sf2.teamAId!, sf2.teamBId!);
          sf1.winnerId = s1.winnerId;
          sf1.scoreSummary = s1.summary;
          sf2.winnerId = s2.winnerId;
          sf2.scoreSummary = s2.summary;
          const fn = nextMatches.find((m) => m.id === 'final')!;
          fn.teamAId = sf1.winnerId;
          fn.teamBId = sf2.winnerId;
          const fSim = simulateWinner(fn.teamAId, fn.teamBId);
          fn.winnerId = fSim.winnerId;
          fn.scoreSummary = fSim.summary;
          championId = fSim.winnerId;
        }
      } else if (cur.round === 'SF') {
        const sf1 = nextMatches.find((m) => m.id === 'sf1')!;
        const sf2 = nextMatches.find((m) => m.id === 'sf2')!;
        const fn = nextMatches.find((m) => m.id === 'final')!;
        fn.teamAId = sf1.winnerId;
        fn.teamBId = sf2.winnerId;
        if (didWin) {
          nextRound = 'FINAL';
        } else {
          const fSim = simulateWinner(fn.teamAId!, fn.teamBId!);
          fn.winnerId = fSim.winnerId;
          fn.scoreSummary = fSim.summary;
          championId = fSim.winnerId;
          nextRound = 'DONE';
        }
      } else if (cur.round === 'FINAL') {
        championId = cur.winnerId;
        nextRound = 'DONE';
      }

      return { ...prev, matches: nextMatches, currentRound: nextRound, championId };
    });
  };

  const handleMatchComplete = (summary: MatchResultSummary) => {
    summary.earnedNewRecord =
      summary.config.mode !== 'nets' && summary.playerRuns > statsRef.current.highScore;

    setStats((prev) => {
      const updatedStats: SavedStats = {
        ...prev,
        matchesPlayed: prev.matchesPlayed + (summary.config.mode === 'nets' ? 0 : 1),
        matchesWon: prev.matchesWon + (summary.didWin ? 1 : 0),
        highScore: Math.max(prev.highScore, summary.playerRuns),
        totalRuns: prev.totalRuns + summary.playerRuns,
        totalSixes: prev.totalSixes + summary.sixes,
        totalFours: prev.totalFours + summary.fours,
        totalWickets: prev.totalWickets + summary.wicketsTaken,
        longestSixM: Math.max(prev.longestSixM, summary.longestSixM),
        perfectShots: prev.perfectShots + summary.bestTimingCount,
        scenariosCompleted:
          summary.config.mode === 'scenario' && summary.didWin && summary.config.scenarioId
            ? Array.from(new Set([...prev.scenariosCompleted, summary.config.scenarioId]))
            : prev.scenariosCompleted,
        tournamentsWon:
          summary.config.mode === 'tournament' &&
          summary.didWin &&
          activeTournamentMatchId === 'final'
            ? prev.tournamentsWon + 1
            : prev.tournamentsWon,
      };
      statsRef.current = updatedStats;
      saveStats(updatedStats);
      return updatedStats;
    });

    if (summary.config.mode === 'tournament' && activeTournamentMatchId) {
      advanceTournament(
        activeTournamentMatchId,
        Boolean(summary.didWin),
        `${summary.playerRuns}/${summary.playerWickets} vs ${summary.opponentRuns}/${summary.opponentWickets}`
      );
    }

    setLastResult(summary);
    setScreen('RESULTS');
  };

  // ACTIVE PLAY SCREEN
  if (screen === 'PLAYING' && matchConfig) {
    return (
      <MatchView
        key={matchKey}
        config={matchConfig}
        settings={settings}
        cameraEnabled={settings.controlMode === 'camera'}
        onUpdateSettings={updateSettings}
        onComplete={handleMatchComplete}
        onRestart={() => setMatchKey((k) => k + 1)}
        onExit={() => {
          soundEngine.stopAmbientCrowd();
          setScreen(matchConfig.mode === 'tournament' ? 'TOURNAMENT' : 'MENU');
        }}
      />
    );
  }

  // TOURNAMENT BRACKET SCREEN
  if (screen === 'TOURNAMENT') {
    return (
      <div className="min-h-screen bg-[#090F1B] text-slate-100">
        <TournamentView
          tournament={tournament}
          onPlayMatch={handleTournamentMatchStart}
          onBack={() => setScreen('MENU')}
          onReset={() => {
            setTournament(createTournament(playerTeamId));
            setActiveTournamentMatchId(null);
          }}
        />
      </div>
    );
  }

  // RESULTS SCREEN
  if (screen === 'RESULTS' && lastResult) {
    return (
      <div className="min-h-screen bg-[#090F1B] text-slate-100">
        <ResultsView
          result={lastResult}
          handedness={settings.handedness}
          onPlayAgain={() => {
            setMatchKey((k) => k + 1);
            setScreen('PLAYING');
          }}
          onMenu={() => setScreen('MENU')}
          onReturnToTournament={
            lastResult.config.mode === 'tournament'
              ? () => setScreen('TOURNAMENT')
              : undefined
          }
        />
      </div>
    );
  }

  // MAIN MENU & SETUP
  return (
    <div className="min-h-[var(--app-height,100dvh)] bg-[#090F1B] text-slate-100 flex flex-col">
      {/* Top Bar Contract: 1-line brand — nav links — 1 primary action */}
      <header className="sticky top-0 z-30 bg-[#090F1B]/88 backdrop-blur-md border-b border-white/10 pt-safe">
        <div className="max-w-7xl mx-auto px-safe sm:px-8 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-8">
          <button
            onClick={() => {
              setScreen('MENU');
              setActiveTab('play');
            }}
            className="font-display text-2xl text-white tracking-wide whitespace-nowrap shrink-0 cursor-pointer"
          >
            NEXTGEN CRICKET
          </button>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
            <button
              onClick={() => {
                setScreen('MENU');
                setActiveTab('play');
              }}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                screen === 'MENU' && activeTab === 'play' ? 'text-[#78FF06]' : ''
              }`}
            >
              Play
            </button>
            <button
              onClick={() => {
                setScreen('MENU');
                setActiveTab('scenarios');
              }}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                screen === 'MENU' && activeTab === 'scenarios' ? 'text-[#78FF06]' : ''
              }`}
            >
              Scenarios
            </button>
            <button
              onClick={() => setScreen('TOURNAMENT')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Shadow Cup
            </button>
            <button
              onClick={() => {
                setScreen('MENU');
                setActiveTab('analysis');
              }}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                screen === 'MENU' && activeTab === 'analysis' ? 'text-[#78FF06]' : ''
              }`}
            >
              Controls
            </button>
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={() => setShowSettingsModal(true)}
              aria-label="Settings"
              className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={launchQuickMatch}
              className="px-4 py-2 rounded-lg bg-[#78FF06] text-[#090F1B] text-xs font-bold hover:brightness-105 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              Quick Match
            </button>
          </div>
        </div>
      </header>

      {/* HERO BANNER WITH STADIUM PHOTOGRAPHY */}
      <section className="relative overflow-hidden border-b border-white/10">
        <img
          src={activeStadium.image}
          alt={activeStadium.name}
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-60 transition-opacity duration-500"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#090F1B] via-[#090F1B]/82 to-[#090F1B]/45" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#090F1B] via-transparent to-transparent" />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-8 py-12 sm:py-16 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7">
            <div className="flex items-center gap-3 mb-5">
              <img
                src={EMBLEM_IMAGE}
                alt="Shadow Cricket Emblem"
                referrerPolicy="no-referrer"
                className="w-12 h-12 rounded-xl object-cover border border-[#78FF06]/40"
              />
              <span className="text-xs text-slate-300">
                {activeStadium.name} · {activeStadium.pitchLabel}
              </span>
            </div>

            <h1 className="font-display text-5xl sm:text-7xl text-white leading-[0.95] text-balance">
              Read the Bounce.
              <span className="block text-[#78FF06]">Own the Crease.</span>
            </h1>

            <p className="mt-4 text-base text-slate-300 max-w-xl leading-relaxed">
              Step behind the stumps with 6-zone batting footwork, interactive 3-phase bowling,
              swing and spin physics across five iconic grounds, and a knockout Shadow Cup.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <button
                onClick={launchQuickMatch}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-sm hover:brightness-105 transition-all cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current" />
                Start Match
              </button>
              <button
                onClick={() => launchNets('mixed')}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-lg border border-white/20 bg-white/5 text-white font-semibold text-sm hover:bg-white/10 transition-colors cursor-pointer"
              >
                <Target className="w-4 h-4 text-[#78FF06]" />
                Nets Practice
              </button>
              <button
                onClick={() => setScreen('TOURNAMENT')}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-lg border border-white/20 bg-white/5 text-white font-semibold text-sm hover:bg-white/10 transition-colors cursor-pointer"
              >
                <Trophy className="w-4 h-4 text-[#FFC20F]" />
                Shadow Cup
              </button>
            </div>
          </div>

          {/* Right Quick-Select Venue Cards */}
          <div className="lg:col-span-5 space-y-2">
            <div className="text-xs text-slate-400 mb-2">Choose Stadium & Pitch Conditions</div>
            <div className="grid grid-cols-1 gap-1.5">
              {STADIUMS.map((st) => {
                const selected = st.id === stadiumId;
                return (
                  <button
                    key={st.id}
                    onClick={() => {
                      setStadiumId(st.id);
                      soundEngine.playClick();
                    }}
                    className={`w-full flex items-center justify-between gap-3 p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      selected
                        ? 'bg-[#111E36]/92 border-[#78FF06] text-white'
                        : 'bg-[#090F1B]/72 border-white/10 text-slate-300 hover:bg-[#111E36]/70'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={st.image}
                        alt={st.city}
                        referrerPolicy="no-referrer"
                        className="w-16 h-10 rounded-md object-cover shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">{st.city} — {st.name}</div>
                        <div className="text-[11px] text-slate-400 truncate">{st.pitchLabel}</div>
                      </div>
                    </div>
                    <ChevronRight className={`w-4 h-4 shrink-0 ${selected ? 'text-[#78FF06]' : 'text-slate-500'}`} />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* CAREER METRICS STRIP */}
      <section className="border-b border-white/10 bg-[#0B1220]">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {[
            { label: 'Matches', val: stats.matchesPlayed },
            { label: 'Wins', val: stats.matchesWon },
            { label: 'High Score', val: stats.highScore },
            { label: 'Total Sixes', val: stats.totalSixes },
            { label: 'Longest Six', val: stats.longestSixM > 0 ? `${stats.longestSixM}m` : '—' },
            { label: 'Shadow Cups', val: stats.tournamentsWon },
          ].map((item) => (
            <div key={item.label}>
              <div className="text-xs text-slate-400">{item.label}</div>
              <div className="font-display text-3xl text-white tabular-nums mt-0.5">{item.val}</div>
            </div>
          ))}
        </div>
      </section>

      {/* MAIN CONTENT TABS */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-8 py-10">
        {/* Segmented Control Tabs (horizontally scrollable on narrow Android screens) */}
        <div className="max-w-full overflow-x-auto pb-1 mb-6 sm:mb-8">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0F192E] border border-white/10 min-w-max">
            {[
              { id: 'play' as const, label: 'Match Setup' },
              { id: 'scenarios' as const, label: `Scenarios (${stats.scenariosCompleted.length}/${SCENARIOS.length})` },
              { id: 'analysis' as const, label: 'Controls & XAPK' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[38px] px-3.5 sm:px-4 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === tab.id ? 'bg-[#78FF06] text-[#090F1B]' : 'text-slate-300 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* TAB 1: MATCH SETUP */}
        {activeTab === 'play' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-7 space-y-6 rounded-2xl border border-white/10 bg-[#0D1628] p-6">
              <div>
                <h2 className="font-display text-3xl text-white">Configure Quick Match</h2>
                <p className="text-sm text-slate-400 mt-1">
                  Pick your squad, match length, starting role, and fielding posture.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">Your Team</label>
                  <select
                    value={playerTeamId}
                    onChange={(e) => {
                      const nextTeam = e.target.value;
                      setPlayerTeamId(nextTeam);
                      if (opponentTeamId === nextTeam) {
                        const fallbackOpp = TEAMS.find((t) => t.id !== nextTeam);
                        if (fallbackOpp) setOpponentTeamId(fallbackOpp.id);
                      }
                      setTournament(createTournament(nextTeam));
                      setActiveTournamentMatchId(null);
                    }}
                    className="w-full rounded-lg bg-[#090F1B] border border-white/15 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#78FF06]"
                  >
                    {TEAMS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} (OVR {t.rating})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">Opponent</label>
                  <select
                    value={opponentTeamId}
                    onChange={(e) => setOpponentTeamId(e.target.value)}
                    className="w-full rounded-lg bg-[#090F1B] border border-white/15 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#78FF06]"
                  >
                    {TEAMS.filter((t) => t.id !== playerTeamId).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} (OVR {t.rating})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <div className="text-xs text-slate-400 mb-1.5">Match Length</div>
                  <div className="grid grid-cols-4 gap-1">
                    {[1, 2, 3, 5].map((ov) => (
                      <button
                        key={ov}
                        onClick={() => setOvers(ov)}
                        className={`py-2 rounded-lg text-xs font-mono-num font-bold border cursor-pointer ${
                          overs === ov
                            ? 'bg-[#78FF06] border-[#78FF06] text-[#090F1B]'
                            : 'bg-[#090F1B] border-white/12 text-slate-300'
                        }`}
                      >
                        {ov}ov
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-400 mb-1.5">Start Role</div>
                  <div className="grid grid-cols-2 gap-1">
                    {(['batting', 'bowling'] as const).map((r) => (
                      <button
                        key={r}
                        onClick={() => setStartRole(r)}
                        className={`py-2 rounded-lg text-xs font-semibold capitalize border cursor-pointer ${
                          startRole === r
                            ? 'bg-white border-white text-[#090F1B]'
                            : 'bg-[#090F1B] border-white/12 text-slate-300'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-400 mb-1.5">Difficulty</div>
                  <div className="grid grid-cols-3 gap-1">
                    {(['club', 'pro', 'legend'] as Difficulty[]).map((d) => (
                      <button
                        key={d}
                        onClick={() => updateSettings({ difficulty: d })}
                        className={`py-2 rounded-lg text-xs font-semibold capitalize border cursor-pointer ${
                          settings.difficulty === d
                            ? 'bg-[#FFC20F] border-[#FFC20F] text-[#090F1B]'
                            : 'bg-[#090F1B] border-white/12 text-slate-300'
                        }`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-white/10">
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
                  <div className="inline-flex items-center rounded-lg bg-[#090F1B] border border-white/12 p-0.5">
                    {([
                      { id: 'camera' as ControlMode, label: 'VR Cam' },
                      { id: 'swipe' as ControlMode, label: 'Swipe' },
                      { id: 'buttons' as ControlMode, label: 'Buttons' },
                    ]).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => updateSettings({ controlMode: m.id })}
                        className={`px-2.5 py-1.5 rounded-md font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          settings.controlMode === m.id
                            ? 'bg-[#78FF06] text-[#090F1B]'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={twoInnings}
                      onChange={(e) => setTwoInnings(e.target.checked)}
                      className="accent-[#78FF06]"
                    />
                    Full 2-Innings
                  </label>
                  <select
                    value={fieldPreset}
                    onChange={(e) => setFieldPreset(e.target.value as FieldPresetId)}
                    className="rounded bg-[#090F1B] border border-white/12 px-2 py-1 text-xs text-white"
                  >
                    {(Object.keys(FIELD_PRESETS) as FieldPresetId[]).map((fp) => (
                      <option key={fp} value={fp}>
                        {FIELD_PRESETS[fp].label} Field
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  onClick={launchQuickMatch}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-sm hover:brightness-105 transition-all cursor-pointer"
                >
                  Play Now
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Right Column: Instant Nets Launchers */}
            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-2xl border border-white/10 bg-[#0D1628] p-6">
                <div className="flex items-center gap-2 text-[#78FF06] text-xs font-semibold mb-1">
                  <Crosshair className="w-4 h-4" />
                  Training Nets
                </div>
                <h3 className="font-display text-2xl text-white">Sharpen Your Timing</h3>
                <p className="text-sm text-slate-400 mt-1 mb-4">
                  Unlimited deliveries with real-time pitch bounce rings and instant Wagon Wheel feedback.
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {(['mixed', 'fast', 'spin'] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => launchNets(f)}
                      className="py-2.5 px-3 rounded-lg border border-white/12 bg-white/5 hover:border-[#78FF06] hover:text-[#78FF06] text-sm font-semibold capitalize transition-colors cursor-pointer"
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#0D1628] p-6">
                <h3 className="font-display text-2xl text-white mb-3">Quick Keybindings</h3>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-white/5 p-2.5">
                    <span className="font-mono-num font-bold text-[#78FF06]">Q · W · E</span>
                    <div className="text-slate-400 mt-0.5">Back Foot (Pull, Punch, Cut)</div>
                  </div>
                  <div className="rounded-lg bg-white/5 p-2.5">
                    <span className="font-mono-num font-bold text-[#78FF06]">A · S · D</span>
                    <div className="text-slate-400 mt-0.5">Front Foot (Flick, Straight, Cover)</div>
                  </div>
                  <div className="rounded-lg bg-white/5 p-2.5">
                    <span className="font-mono-num font-bold text-[#FFC20F]">SPACE</span>
                    <div className="text-slate-400 mt-0.5">Toggle Lofted Six Attempt</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: SCENARIOS */}
        {activeTab === 'scenarios' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {SCENARIOS.map((sc) => {
              const st = getStadium(sc.stadiumId);
              const done = stats.scenariosCompleted.includes(sc.id);
              return (
                <div
                  key={sc.id}
                  className="rounded-xl border border-white/10 bg-[#0D1628] overflow-hidden flex flex-col"
                >
                  <div className="relative h-32">
                    <img
                      src={st.image}
                      alt={st.city}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#0D1628] via-[#0D1628]/45 to-transparent" />
                    <div className="absolute bottom-2.5 left-4 right-4 flex items-center justify-between text-xs text-slate-200">
                      <span>{st.city} · {sc.difficultyLabel}</span>
                      {done && (
                        <span className="inline-flex items-center gap-1 text-[#78FF06] font-semibold">
                          <Check className="w-3.5 h-3.5" /> Cleared
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="p-4 flex-1 flex flex-col">
                    <h3 className="font-display text-2xl text-white leading-tight">{sc.title}</h3>
                    <p className="text-xs text-slate-400 mt-1.5 leading-relaxed flex-1">
                      {sc.subtitle}
                    </p>
                    <div className="mt-4 pt-3 border-t border-white/10 flex items-center justify-between">
                      <span className="text-xs font-mono-num text-slate-300">
                        {sc.role === 'batting' ? `Chase ${sc.targetRuns}` : `Defend ${sc.targetRuns - 1}`} · {sc.ballsRemaining}b
                      </span>
                      <button
                        onClick={() => launchScenario(sc)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#78FF06] text-[#090F1B] text-xs font-bold hover:brightness-105 transition-all cursor-pointer"
                      >
                        Play
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* TAB 3: CONTROLS & EXTRACTED XAPK ANALYSIS */}
        {activeTab === 'analysis' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-2xl border border-white/10 bg-[#0D1628] p-6 space-y-4">
              <h2 className="font-display text-3xl text-white">Original XAPK Breakdown</h2>
              <p className="text-sm text-slate-400">
                Key systems inspected from Shadow Cricket v2.7.0 (`site.servebot.shadowcricket`) before building this original web edition:
              </p>
              <div className="divide-y divide-white/8">
                {XAPK_ANALYSIS_SECTIONS.map((sec, idx) => (
                  <div key={sec.title} className="py-3">
                    <div className="text-sm font-semibold text-white">
                      0{idx + 1}. {sec.title}
                    </div>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">{sec.detail}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#0D1628] p-6 space-y-4">
              <h2 className="font-display text-3xl text-white">How To Play</h2>
              <div className="space-y-3 text-sm text-slate-300 leading-relaxed">
                <p>
                  <strong className="text-white">Batting:</strong> Watch the color-coded pitch bounce ring — green/amber for pace &amp; swing, blue for spin, orange for bouncers, gold for yorkers. Match your shot zone (Front vs Back, Off vs Leg) and press right as the timing marker crosses the lime bar.
                </p>
                <p>
                  <strong className="text-white">Power Loft:</strong> Press <span className="font-mono-num text-[#FFC20F]">Space</span> or tap <strong className="text-[#FFC20F]">LOFT</strong> to go aerial. Sweet-spot timing sends it into the stands for Six, while mistimed lofts risk getting caught by fielders.
                </p>
                <p>
                  <strong className="text-white">Bowling:</strong> Select Over or Around the wicket, pick your delivery (Seam, Swing, Yorker, Bouncer, Off-Break, Leg-Break, Googly), tap anywhere on the pitch grid to aim, then stop the oscillating needle in the green center zone for peak pace and accuracy.
                </p>
                <p>
                  <strong className="text-white">Camera Setup:</strong> Prop your phone <span className="font-mono-num text-[#78FF06]">5–7 ft (1.5–2.2 m)</span> away at <span className="font-mono-num text-[#78FF06]">chest / waist height (3–4 ft)</span> facing straight on (<span className="font-mono-num text-white">0–10°</span> tilt) in bright front lighting with full arm-swing clearance.
                </p>
                <p>
                  <strong className="text-white">Handedness:</strong> Toggle <span className="font-mono-num text-white">RHB / LHB</span> anytime inside a match or in Settings — both the batter silhouette, field positions, and shot buttons mirror automatically.
                </p>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* SETTINGS MODAL */}
      {showSettingsModal && (
        <div className="fixed inset-0 z-50 bg-[#090F1B]/80 backdrop-blur-md flex items-center justify-center pt-safe pb-safe px-safe">
          <div className="w-full max-w-md max-h-[calc(var(--app-height,100dvh)-2rem)] overflow-y-auto rounded-2xl border border-white/15 bg-[#0F192E] p-5 sm:p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="font-display text-3xl text-white">Settings</h2>
              <button
                onClick={() => setShowSettingsModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-200">Batting Handedness</span>
                <div className="flex gap-1">
                  {(['RHB', 'LHB'] as const).map((h) => (
                    <button
                      key={h}
                      onClick={() => updateSettings({ handedness: h })}
                      className={`px-3 py-1.5 rounded text-xs font-mono-num font-bold cursor-pointer ${
                        settings.handedness === h
                          ? 'bg-[#78FF06] text-[#090F1B]'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {h}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-slate-200">Batting Control Mode</span>
                <div className="flex gap-1">
                  {([
                    { id: 'camera' as ControlMode, label: 'Camera' },
                    { id: 'swipe' as ControlMode, label: 'Swipe' },
                    { id: 'buttons' as ControlMode, label: 'Buttons' },
                  ]).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => updateSettings({ controlMode: m.id })}
                      className={`px-2.5 py-1.5 rounded text-xs font-bold cursor-pointer ${
                        settings.controlMode === m.id ? 'bg-[#78FF06] text-[#090F1B]' : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-200">Pitch Bounce Ring</span>
                <button
                  onClick={() => updateSettings({ showBounceRing: !settings.showBounceRing })}
                  className={`px-3 py-1.5 rounded text-xs font-bold cursor-pointer ${
                    settings.showBounceRing ? 'bg-[#78FF06] text-[#090F1B]' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {settings.showBounceRing ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-200">SFX Audio</span>
                <button
                  onClick={() => updateSettings({ soundEnabled: !settings.soundEnabled })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white/10 text-xs font-semibold text-white cursor-pointer"
                >
                  {settings.soundEnabled ? <Volume2 className="w-3.5 h-3.5 text-[#78FF06]" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
                  {settings.soundEnabled ? 'Enabled' : 'Muted'}
                </button>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-200">Stadium Crowd Ambience</span>
                <button
                  onClick={() => updateSettings({ crowdEnabled: !settings.crowdEnabled })}
                  className={`px-3 py-1.5 rounded text-xs font-bold cursor-pointer ${
                    settings.crowdEnabled ? 'bg-[#78FF06] text-[#090F1B]' : 'bg-white/10 text-slate-300'
                  }`}
                >
                  {settings.crowdEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            <button
              onClick={() => setShowSettingsModal(false)}
              className="mt-6 w-full py-2.5 rounded-lg bg-[#78FF06] text-[#090F1B] font-bold text-sm cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Minimal Footer */}
      <footer className="border-t border-white/10 py-4 px-safe pb-safe sm:px-8 text-center text-xs text-slate-500">
        NEXTGEN CRICKET · Professional mobile edition built after complete UI/UX architectural redesign
      </footer>
    </div>
  );
}
