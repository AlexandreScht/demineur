"use client";
import { motion } from 'framer-motion';
import { useEffect, useState, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { warmWorker } from '@/engine/workerClient';
import { LocalRoom } from '@/engine/localRoom';
import { LocalStore, recover, newGame, localId } from '@/engine/localStore';
import { SyncClient } from '@/engine/syncClient';
import { SuspendedLocal } from '@/engine/suspendedLocal';
import type { Config } from '@/engine/types';
import { socket } from '@/utils/socket';
import { rejoinCall } from '@/utils/rejoin';
import { roomPresence } from '@/utils/roomPresence';
import { minesweeperChrono, gridHasOpenCell, hasOpenCell } from '@/utils/chrono';
import { applyVersusDelta, checkRev, revOf, type VersusDelta } from '@/utils/deltas';
import { initIdentity, patchGrid } from '@/utils/msInit';
import { GridData, CellData, GameInitData, Account, IncomingJoinRequest, IncomingFriendRequest, IncomingRoomInvite, LevelCompleteData, PlayMode, HexInitData, GameType, RoomKind, VersusConfig, VersusLobbyState, VersusMatchStart, VersusBoardState, OpponentSummary, VersusStateUpdate, VersusBoardAdvance, VersusMatchEnd, VersusOvertime, VersusMinesweeperState, VersusStartReadyPayload, VersusStartSyncGoPayload } from '@/utils/types';
import { isInfiniteMode, themeFor } from '@/utils/theme';
import { useSessionStore } from '@/store/session';
import Grid from '@/components/Grid';
import GameContainer from '@/components/GameContainer';
import MiniMap from '@/components/MiniMap';
import SocialDrawer from '@/components/SocialDrawer';
import ConnectionBadge from '@/components/ConnectionBadge';
import HexGame from '@/components/HexGame';
import VersusLobby from '@/components/versus/VersusLobby';
import VersusGame from '@/components/versus/VersusGame';
import NotificationStack from '@/components/NotificationStack';
import HomeScreen, { ACTIVE_ACCOUNT_KEY, useAccounts } from '@/components/home/HomeScreen';
import { MinesweeperConfig, DEFAULT_MINESWEEPER_CONFIG, MS_SETUP_KEY, roomParams } from '@/components/minesweeper/MinesweeperSetup';
import { HexcellsConfig, DEFAULT_HEXCELLS_CONFIG, HEX_SETUP_KEY } from '@/components/hexcells/HexcellsSetup';
import MinesweeperHud from '@/components/minesweeper/MinesweeperHud';
import EndModals from '@/components/minesweeper/EndModals';
import { Flag as FlagIcon, Users, MousePointer2, Eye, EyeOff, Loader2 } from 'lucide-react';

const localFirst = process.env.NEXT_PUBLIC_LOCAL_FIRST === '1' || process.env.NEXT_PUBLIC_LOCAL_FIRST === 'true';

export default function Home() {
  const local = useRef<SyncClient | null>(null);
  const localBus = useRef<LocalRoom['emit']>(() => {});
  const [localActive, setLocalActive] = useState(false);
  const stopLocal = useCallback(() => {
    local.current?.stop(true);
    local.current = null;
    setLocalActive(false);
  }, []);
  // Rejoindre une autre salle ne supprime la partie locale qu'à l'init de la destination (voir engine/suspendedLocal.ts).
  const suspended = useRef(new SuspendedLocal());
  const restoreLocalRef = useRef<() => void>(() => {});
  // Clé (salle#partie) du dernier init_game serveur : une autre partie remet à zéro chrono et fin de partie.
  const msGameKeyRef = useRef<string | null>(null);
  const suspendLocal = useCallback(() => {
    const client = local.current;
    if (!client) return;
    suspended.current.hold(client);
    local.current = null;
    setLocalActive(false);
    msGameKeyRef.current = 'local';
  }, []);
  const [inRoom, setInRoom] = useState(false);
  const [roomId, setRoomId] = useState('');
  const [grid, setGrid] = useState<GridData>([]);
  const [transitionGrid, setTransitionGrid] = useState<GridData | null>(null);
  const [hp, setHp] = useState(3);
  const [isExploding, setIsExploding] = useState(false);
  const [isGameOver, setIsGameOver] = useState(false);
  const [isGameWon, setIsGameWon] = useState(false);
  const [showGameWinModal, setShowGameWinModal] = useState(false);
  const [showGameOverModal, setShowGameOverModal] = useState(false);
  const [myRole, setMyRole] = useState<'P1' | 'P2' | null>(null);

  // Setup state: mode + settings of the last launched game (reused by restartGame)
  const [setupOpen, setSetupOpen] = useState(false);
  const [activeMode, setActiveMode] = useState<PlayMode | null>(null);
  const [lastConfig, setLastConfig] = useState<MinesweeperConfig>(DEFAULT_MINESWEEPER_CONFIG);
  const [isGenerating, setIsGenerating] = useState(false);

  const [minesCount, setMinesCount] = useState(0);
  const [copied, setCopied] = useState(false);
  const [score, setScore] = useState(0);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [scansAvailable, setScansAvailable] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const [mobileFlagMode, setMobileFlagMode] = useState(false); // mobile: tap = reveal or flag
  const [boardEpoch, setBoardEpoch] = useState(0); // bumped on each new board (drops touch gestures)
  // Hexcells: setup panel, last launched config, and the server room being played
  const [hexSetupOpen, setHexSetupOpen] = useState(false);
  const [lastHexConfig, setLastHexConfig] = useState<HexcellsConfig>(DEFAULT_HEXCELLS_CONFIG);
  const [hexRoom, setHexRoom] = useState<{ roomId: string; initData: HexInitData } | null>(null);

  // Versus (1v1): setup wizard, lobby, running match and its live board/opponent state
  const [versusSetupOpen, setVersusSetupOpen] = useState(false);
  const [versusLobby, setVersusLobby] = useState<VersusLobbyState | null>(null);
  const [versusMatch, setVersusMatch] = useState<VersusMatchStart | null>(null);
  const [versusBoardIndex, setVersusBoardIndex] = useState(0);
  const [versusBoardState, setVersusBoardState] = useState<VersusBoardState | null>(null);
  const [versusBoardsCleared, setVersusBoardsCleared] = useState(0);
  const [versusOvertime, setVersusOvertime] = useState<VersusOvertime | null>(null);
  const [versusTransitionGrid, setVersusTransitionGrid] = useState<GridData | null>(null);
  const [versusTransitioning, setVersusTransitioning] = useState(false);
  const versusTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const versusMatchRef = useRef(versusMatch);
  // Deltas Versus : révision et plateau de l'état complet reçu en dernier, et date de la dernière demande de resynchronisation.
  const versusRevRef = useRef<number | null>(null);
  const versusBoardIndexRef = useRef(0);
  const versusResyncAtRef = useRef(0);
  const [versusOpponent, setVersusOpponent] = useState<OpponentSummary | null>(null);
  const [versusExploding, setVersusExploding] = useState(false);
  const [versusLastHint, setVersusLastHint] = useState<{ col?: number; row?: number; action?: string; hintsLeft?: number; none?: boolean } | null>(null);
  const [versusMatchEnd, setVersusMatchEnd] = useState<VersusMatchEnd | null>(null);

  // Minimap visibility: global setting persisted by the session store
  const showMinimap = useSessionStore((s) => s.showMinimap);
  const toggleMinimap = useSessionStore((s) => s.toggleMinimap);

  // Board height measured from DOM so it always matches actual cell size
  const boardRef = useRef<HTMLDivElement>(null);
  const [boardInnerH, setBoardInnerH] = useState(0);

  // Accounts (list, active account, persistence, presence) — see useAccounts
  const { activeAccount, activate, switchAccount, homeProps } = useAccounts();

  // Social
  const [socialOpen, setSocialOpen] = useState(false);
  const [incomingRequests, setIncomingRequests] = useState<IncomingJoinRequest[]>([]);
  const [incomingFriendRequests, setIncomingFriendRequests] = useState<IncomingFriendRequest[]>([]);
  const [incomingInvites, setIncomingInvites] = useState<IncomingRoomInvite[]>([]);

  const handleCopyRoomId = () => {
      navigator.clipboard.writeText(roomId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
  };

  // Refs kept in sync to detect reward gains in onLevelComplete (socket handler closure)
  const hpRef = useRef(hp);
  const scansRef = useRef(scansAvailable);
  useEffect(() => { hpRef.current = hp; }, [hp]);
  useEffect(() => { scansRef.current = scansAvailable; }, [scansAvailable]);
  useEffect(() => { versusMatchRef.current = versusMatch; }, [versusMatch]);

  // Salle serveur active, lue par le handler `connect` (voir plus bas) pour la rejoindre après une coupure
  const activeRoomRef = useRef<{ versusRoomId: string | null; hexRoomId: string | null; roomId: string | null }>({
    versusRoomId: null, hexRoomId: null, roomId: null,
  });
  const activeAccountRef = useRef<Account | null>(null);
  useEffect(() => {
    activeRoomRef.current = {
      versusRoomId: versusMatch?.roomId ?? versusLobby?.roomId ?? null,
      hexRoomId: hexRoom?.roomId ?? null,
      roomId: inRoom ? roomId : null,
    };
  }, [versusMatch, versusLobby, hexRoom, inRoom, roomId]);
  useEffect(() => { activeAccountRef.current = activeAccount; }, [activeAccount]);
  // Chrono Démineur : hors de la salle (menu, Hexcells, Versus), la prochaine partie repart de zéro.
  useEffect(() => { if (!inRoom) minesweeperChrono.dispatch({ type: 'reset' }); }, [inRoom]);

  useEffect(() => {
    if (!versusTransitionGrid) return;
    versusTransitionTimerRef.current = setTimeout(() => {
      versusTransitionTimerRef.current = null;
      setVersusTransitionGrid(null);
      setVersusTransitioning(false);
    }, 2000);
    return () => {
      if (versusTransitionTimerRef.current !== null) {
        clearTimeout(versusTransitionTimerRef.current);
        versusTransitionTimerRef.current = null;
      }
    };
  }, [versusTransitionGrid]);

  // Hydrate last chosen mode from localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem(MS_SETUP_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      const mode = saved?.mode;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (mode === 'classic' || mode === 'infinite') setLastConfig(c => ({ ...c, mode }));
    } catch {}
  }, []);

  // Hydrate last chosen Hexcells mode from localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem(HEX_SETUP_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      const mode = saved?.mode;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (mode === 'classic' || mode === 'infinite') setLastHexConfig(c => ({ ...c, mode }));
    } catch {}
  }, []);

  const flagsCount = grid.flat().filter(cell => cell.flag === 1).length;
  const remainingMines = minesCount - flagsCount;

  const leaveRoom = useCallback(() => {
      const readOnly = local.current?.readonlyMode;
      stopLocal();
      msGameKeyRef.current = null;
      setInRoom(false); setRoomId(''); setGrid([]); setHp(3); setIsGameOver(false); setScore(0);
      setIsGenerating(false); setActiveMode(null);
      if (!readOnly) socket.emit('leave_room', roomId, activeAccount?.pseudo, activeAccount?.tag);
  }, [roomId, activeAccount, stopLocal]);

  const joinRoom = useCallback((id: string, account?: Account | null) => {
    const acc = account || activeAccount;
    suspendLocal();
    setRoomId(id);
    socket.emit('join_room', id, acc?.pseudo, acc?.tag);
  }, [activeAccount, suspendLocal]);

  useEffect(() => {
    if (localFirst) warmWorker();
    socket.connect();

    function onRoomCreated(id: string) {
      if (local.current) roomPresence.set(id, 1);
      setRoomId(id);
      setInRoom(true);
      setScore(0);
      setIsGameOver(false); setShowGameOverModal(false); setIsGameWon(false); setShowGameWinModal(false);
    }

    const onInitGame = (data: GameInitData) => {
        setBoardEpoch(n => n + 1);
        setGrid(data.grid);
        setHp(data.hp);
        setInRoom(true);
        setHexRoom(null); setHexSetupOpen(false);
        // Une partie déjà perdue (reconnexion, reprise) rouvre l'écran de fin au lieu d'un plateau inerte.
        setIsGameOver(data.hp <= 0); setShowGameOverModal(data.hp <= 0);
        setMinesCount(data.mines);
        setScansAvailable(data.scansAvailable || 0);
        setIsScanning(false);
        if (data.role) setMyRole(data.role);
        if (data.mode) setActiveMode(isInfiniteMode(data.mode) ? 'infinite' : 'classic');
        setIsGenerating(false);
        if (data.difficulty) setLastConfig(c => ({ ...c, difficulty: data.difficulty as string }));
        setScore(data.level ? data.level - 1 : 0);
        const { key, same } = initIdentity(msGameKeyRef.current, data);
        msGameKeyRef.current = key;
        if (data.won) { setIsGameWon(true); setShowGameWinModal(true); }
        else if (same === false) { setIsGameWon(false); setShowGameWinModal(false); }
        // Grille vierge = nouvelle partie / restart (zéro) ; déjà entamée = reprise, sauf autre partie (voir utils/chrono.ts).
        minesweeperChrono.dispatch({
          type: 'init', opened: gridHasOpenCell(data.grid), over: data.hp <= 0 || !!data.won, same,
        });
    };

    // Init reçue du serveur (pas du moteur local) : l'adhésion en cours a réussi.
    const onServerInitGame = (data: GameInitData) => {
        suspended.current.confirm();
        onInitGame(data);
    };

    // Adhésion refusée (« Hôte injoignable », salle introuvable) : la partie locale suspendue est rouverte.
    const restoreSuspended = () => {
        const previousRoom = suspended.current.abort();
        if (previousRoom === null) return;
        msGameKeyRef.current = null;
        setRoomId(previousRoom);
        restoreLocalRef.current();
    };

    function onUpdateGrid(changes: CellData[]) {
        setIsGenerating(false);
        // Un drapeau ou un scan renvoie aussi update_grid : seule une cellule ouverte démarre le chrono.
        if (hasOpenCell(changes)) minesweeperChrono.dispatch({ type: 'open' });
        // Une cellule hors de la grille courante (autre partie, init pas encore reçue) est écartée.
        setGrid(prev => patchGrid(prev, changes) ?? prev);
    }

    function onLevelComplete(data: LevelCompleteData) {
        const { grid: newGrid, score: newScore, level: newLevel, mines, scansAvailable } = data;
        setBoardEpoch(n => n + 1);
        setGrid(currentGrid => {
            const merged = [...currentGrid, ...newGrid.slice(1)];
            setTransitionGrid(merged);

            setTimeout(() => { setTransitionGrid(null); setIsTransitioning(false); }, 2000);

            return newGrid;
        });

        setScore(newLevel ? newLevel - 1 : newScore);
        setMinesCount(mines);
        if (scansAvailable !== undefined) setScansAvailable(scansAvailable);
        if (data.hp !== undefined) setHp(data.hp);
        setIsScanning(false);
        setIsTransitioning(true);
        setIsGenerating(false);

        const gainedHeart = data.rewards?.heart ? data.rewards.heart > 0 : (data.hp !== undefined && data.hp > hpRef.current);
        const gainedScan = data.rewards?.scan ? data.rewards.scan > 0 : (scansAvailable !== undefined && scansAvailable > scansRef.current);
        if (gainedHeart || gainedScan) {
            const gains: string[] = [];
            if (gainedHeart) gains.push('+1 ♥');
            if (gainedScan) gains.push('+1 scanner');
            toast.success(gains.join(' · '));
        }
    }

    function onBoardGenerating(payload?: { active?: boolean }) { setIsGenerating(payload?.active !== false); }

    function onExplosion({ hp }: { x: number, y: number, hp: number }) {
        setHp(hp);
        setIsExploding(true);
        setTimeout(() => setIsExploding(false), 500);
    }

    function onGameOver({ mines }: { mines: CellData[]}) {
        setIsGenerating(false);
        setIsGameOver(true);
        setShowGameOverModal(true);
        minesweeperChrono.dispatch({ type: 'end' });
        if (!mines) return;
        setGrid(prev => patchGrid(prev, mines.map(mine => ({ ...mine, isOpen: true }))) ?? prev);
    }

    function onGameWin() { setIsGameWon(true); setShowGameWinModal(true); minesweeperChrono.dispatch({ type: 'end' }); }

    function onUpdateMines({ mines }: { mines: number }) { setMinesCount(mines); }

    function onUpdateScans({ scansAvailable }: { scansAvailable: number }) {
        setScansAvailable(scansAvailable);
        if (scansAvailable <= 0) setIsScanning(false);
    }

    function onError(err: string | { message?: string }) {
        const msg = typeof err === 'string' ? err : err?.message || 'Erreur serveur';
        setIsGenerating(false);
        toast.error(msg);
    }

    function onServerError(err: string | { message?: string }) {
        restoreSuspended();
        onError(err);
    }

    function onJoinRequest({ fromPseudo, fromTag, roomId, expiresInMs }: { fromPseudo: string; fromTag: string; roomId: string; expiresInMs?: number }) {
        const now = Date.now();
        const ttl = expiresInMs || 60_000;
        // dedupe per sender
        setIncomingRequests(prev => [
            ...prev.filter(r => !(r.fromPseudo === fromPseudo && r.fromTag === fromTag)),
            { fromPseudo, fromTag, roomId, receivedAt: now, expiresAt: now + ttl },
        ]);
    }

    function onJoinRequestAccepted({ roomId, roomKind, gameType }: { roomId: string; roomKind?: RoomKind; gameType?: GameType }) {
        toast.success('Demande acceptée, connexion en cours…');
        let acc: Account | null = null;
        try { acc = JSON.parse(localStorage.getItem(ACTIVE_ACCOUNT_KEY) || 'null'); } catch {}
        // Joining a new room replaces any current one
        suspendLocal();
        if (roomKind === 'versus') {
            socket.emit('versus:join_room', { roomId });
        } else if (gameType === 'hexcells') {
            socket.emit('hex:join_room', { roomId });
        } else {
            socket.emit('join_room', roomId, acc?.pseudo, acc?.tag);
        }
        setRoomId(roomId);
    }

    function onFriendRequestReceived({ fromPseudo, fromTag, ts }: { fromPseudo: string; fromTag: string; ts?: number }) {
        const receivedAt = ts || Date.now();
        setIncomingFriendRequests(prev => [
            ...prev.filter(r => !(r.fromPseudo === fromPseudo && r.fromTag === fromTag)),
            { fromPseudo, fromTag, receivedAt },
        ]);
    }

    function onHexRoomCreated() { setHexSetupOpen(false); }

    function onHexInitGame(data: HexInitData) {
        suspended.current.confirm();
        setInRoom(false);
        setSetupOpen(false);
        setHexSetupOpen(false);
        setHexRoom({ roomId: data.roomId, initData: data });
    }

    function onRoomInviteReceived({ fromPseudo, fromTag, roomId, gameType, roomKind, mode, expiresInMs }: {
        fromPseudo: string; fromTag: string; roomId: string; gameType: GameType; roomKind: RoomKind; mode: string; expiresInMs?: number;
    }) {
        const now = Date.now();
        const ttl = expiresInMs || 60_000;
        // dedupe per sender + room
        setIncomingInvites(prev => [
            ...prev.filter(r => !(r.fromPseudo === fromPseudo && r.fromTag === fromTag && r.roomId === roomId)),
            { fromPseudo, fromTag, roomId, gameType, roomKind, mode, receivedAt: now, expiresAt: now + ttl },
        ]);
    }

    // Emitted to the inviter's side when an invitee accepts (and to the invitee once accepted)
    function onRoomInviteAccepted({ roomId, gameType, roomKind, byPseudo, byTag }: { roomId: string; gameType?: GameType; roomKind?: RoomKind; byPseudo?: string; byTag?: string }) {
        let acc: Account | null = null;
        try { acc = JSON.parse(localStorage.getItem(ACTIVE_ACCOUNT_KEY) || 'null'); } catch {}
        const isMe = !byPseudo || (!!acc && byPseudo === acc.pseudo && byTag === acc.tag);
        if (!isMe) {
            toast.success(`${byPseudo}#${byTag} a accepté votre invitation`);
            return;
        }
        suspendLocal();
        if (roomKind === 'versus') {
            socket.emit('versus:join_room', { roomId });
        } else if (gameType === 'hexcells') {
            socket.emit('hex:join_room', { roomId });
        } else {
            setRoomId(roomId);
            socket.emit('join_room', roomId, acc?.pseudo, acc?.tag);
        }
    }

    // --- Versus ---
    function onVersusLobbyState(data: VersusLobbyState) {
        suspended.current.confirm();
        setVersusLobby(data);
        setVersusSetupOpen(false); setSetupOpen(false); setHexSetupOpen(false);
        setInRoom(false); setHexRoom(null);
        if (data.status === 'waiting') {
            versusMatchRef.current = null;
            setVersusMatch(null); setVersusBoardState(null); setVersusOpponent(null);
            setVersusMatchEnd(null); setVersusLastHint(null);
            setVersusBoardsCleared(0);
            setVersusOvertime(null);
            setVersusTransitionGrid(null);
            setVersusTransitioning(false);
        }
    }

    // Un état complet fait foi : il redéfinit la base (révision, plateau) à partir de laquelle appliquer les deltas.
    function adoptVersusBase(data: { boardIndex?: number; rev?: number }) {
        versusRevRef.current = revOf(data);
        versusResyncAtRef.current = 0;
        if (data.boardIndex !== undefined) versusBoardIndexRef.current = data.boardIndex;
    }

    function requestVersusResync(roomId: string) {
        const now = Date.now();
        if (now - versusResyncAtRef.current < 2000) return; // une demande est déjà en route
        versusResyncAtRef.current = now;
        socket.emit('versus:resync', { roomId });
    }

    function onVersusMatchStart(data: VersusMatchStart) {
        adoptVersusBase(data);
        versusMatchRef.current = data;
        setVersusMatch(data);
        setVersusBoardIndex(data.boardIndex);
        setVersusBoardState(data.state);
        const stateBoardsCleared = (data.state as { boardsCleared?: number } | null)?.boardsCleared;
        setVersusBoardsCleared(data.boardsCleared ?? stateBoardsCleared ?? Math.max(0, data.boardIndex ?? 0));
        setVersusOvertime(data.overtime ?? null);
        setVersusTransitionGrid(null);
        setVersusTransitioning(false);
        setVersusOpponent(data.opponent);
        setVersusMatchEnd(null);
        setVersusLastHint(null);
        setVersusSetupOpen(false); setSetupOpen(false); setHexSetupOpen(false);
        setInRoom(false); setHexRoom(null);
    }

    function onVersusDelta(d: VersusDelta) {
        const roomId = versusMatchRef.current?.roomId;
        if (!roomId || d.roomId !== roomId) return;
        const check = checkRev(versusRevRef.current, d.rev);
        if (check === 'stale') return;
        // Révision manquante, ou delta d'un autre plateau que celui affiché : l'état local n'est plus fiable.
        if (check === 'gap' || d.boardIndex !== versusBoardIndexRef.current) {
            requestVersusResync(roomId);
            return;
        }
        versusRevRef.current = d.rev;
        setVersusBoardState(prev => {
            const next = applyVersusDelta(prev, d);
            if (next) return next;
            // Idempotent (limité à une demande par 2 s) : l'updater peut être rejoué.
            setTimeout(() => requestVersusResync(roomId), 0);
            return prev;
        });
        if (d.exploded) {
            setVersusExploding(true);
            setTimeout(() => setVersusExploding(false), 500);
        }
        if (d.lastHint !== undefined) setVersusLastHint(d.lastHint ?? null);
    }

    function onVersusStateUpdate(data: VersusStateUpdate) {
        adoptVersusBase(data);
        setVersusBoardIndex(data.boardIndex);
        setVersusBoardState(data.state);
        if (data.exploded) {
            setVersusExploding(true);
            setTimeout(() => setVersusExploding(false), 500);
        }
        if (data.lastHint !== undefined) setVersusLastHint(data.lastHint ?? null);
    }

    function onVersusBoardAdvance(data: VersusBoardAdvance) {
        adoptVersusBase(data);
        setVersusBoardIndex(data.boardIndex);
        setVersusBoardsCleared(data.boardsCleared);
        const cfg = versusMatchRef.current?.config;
        if (cfg?.gameType === 'minesweeper' && cfg.format === 'infinite' && cfg.style === 'full') {
            setVersusBoardState(prev => {
                const prevGrid = (prev as VersusMinesweeperState | null)?.grid;
                const nextGrid = (data.state as VersusMinesweeperState)?.grid;
                if (Array.isArray(prevGrid) && prevGrid.length > 0 && Array.isArray(nextGrid) && nextGrid.length > 0) {
                    setVersusTransitionGrid([...prevGrid, ...nextGrid.slice(1)]);
                    setVersusTransitioning(true);
                }
                return data.state;
            });
        } else {
            setVersusBoardState(data.state);
        }
        setVersusLastHint(null);
        const gains: string[] = [];
        if (data.rewards?.heart) gains.push('+1 ♥');
        if (data.rewards?.scan) gains.push('+1 scanner');
        if (data.rewards?.hint) gains.push('+1 aide');
        toast.success([`Plateau #${data.boardIndex + 1}`, ...gains].join(' · '));
    }

    function onVersusOpponentProgress({ opponent }: { roomId: string; opponent: OpponentSummary }) {
        setVersusOpponent(opponent);
    }

    function onVersusOvertimeStarted(data: VersusOvertime) {
        setVersusOvertime(data);
    }

    function onVersusMatchEnd(data: VersusMatchEnd) {
        versusRevRef.current = null; // plus de delta après la fin : le plateau final est celui de myRevealState
        setVersusMatchEnd(data);
        setVersusOvertime(null);
        setVersusTransitionGrid(null);
        setVersusTransitioning(false);
        if (data.myRevealState) setVersusBoardState(data.myRevealState);
    }

    function onVersusError({ reason }: { reason?: string }) {
        restoreSuspended();
        toast.error(reason || 'Erreur Versus');
    }

    function onVersusStartReady(data: VersusStartReadyPayload) {
        setVersusBoardState(prev => (prev ? { ...prev, startSync: data.startSync } : prev));
        setVersusMatch(prev => (prev && prev.roomId === data.roomId ? { ...prev, state: { ...prev.state, startSync: data.startSync } } : prev));
        let acc: Account | null = null;
        try { acc = JSON.parse(localStorage.getItem(ACTIVE_ACCOUNT_KEY) || 'null'); } catch {}
        const myKey = acc ? `${acc.pseudo}#${acc.tag}` : null;
        if (data.startSync.opponentReady && (!myKey || data.readyKey !== myKey) && !data.startSync.done) {
            toast("⚡ L'adversaire est prêt !");
        }
    }

    function onVersusStartSyncGo(data: VersusStartSyncGoPayload) {
        adoptVersusBase(data);
        setVersusBoardIndex(data.boardIndex);
        setVersusBoardState(data.state);
        setVersusOpponent(data.opponent);
        setVersusMatch(prev => (prev && prev.roomId === data.roomId
            ? { ...prev, boardIndex: data.boardIndex, state: data.state, opponent: data.opponent }
            : prev));
    }

    // Reconnexion : le serveur a retiré l'ancienne socket des salles, on rejoue l'adhésion à la salle active.
    // init_game / hex:init_game / versus:match_start resynchronisent ensuite l'écran.
    function onConnect() {
        if (local.current) return;
        const acc = activeAccountRef.current;
        const rejoin = rejoinCall(activeRoomRef.current, acc);
        if (!rejoin) return;
        // Les adhésions Hexcells et Versus lisent l'identité sur la socket : la réenregistrer d'abord
        // (le handler `connect` de useAccounts peut passer après celui-ci).
        if (acc) socket.emit('register_account', acc);
        socket.emit(rejoin.event, ...rejoin.args);
    }

    function onDisconnect() {
      roomPresence.reset();
      if (local.current) roomPresence.set(local.current.room.data.roomId ?? '', 1);
    }

    function onRoomPresence({ roomId, count }: { roomId: string; count: number }) {
        roomPresence.set(roomId, count);
    }

    const handlers = {
      room_created: onRoomCreated, init_game: onInitGame, update_grid: onUpdateGrid,
      update_mines: onUpdateMines, update_scans: onUpdateScans, level_complete: onLevelComplete,
      board_generating: onBoardGenerating, explosion: onExplosion, game_over: onGameOver,
      game_win: onGameWin, error: onError, 'sync:room': setRoomId, 'sync:hp': setHp,
    };
    localBus.current = (name, payload) => {
      const handler = handlers[name as keyof typeof handlers];
      handler?.(payload as never);
    };
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('room_presence', onRoomPresence);
    socket.on('room_created', onRoomCreated);
    socket.on('hex:room_created', onHexRoomCreated);
    socket.on('hex:init_game', onHexInitGame);
    socket.on('room_invite_received', onRoomInviteReceived);
    socket.on('room_invite_accepted', onRoomInviteAccepted);
    socket.on('init_game', onServerInitGame);
    socket.on('update_grid', onUpdateGrid);
    socket.on('update_mines', onUpdateMines);
    socket.on('update_scans', onUpdateScans);
    socket.on('level_complete', onLevelComplete);
    socket.on('board_generating', onBoardGenerating);
    socket.on('explosion', onExplosion);
    socket.on('game_over', onGameOver);
    socket.on('game_win', onGameWin);
    socket.on('error', onServerError);
    socket.on('hex:error', restoreSuspended);
    socket.on('join_request', onJoinRequest);
    socket.on('join_request_accepted', onJoinRequestAccepted);
    socket.on('friend_request_received', onFriendRequestReceived);
    socket.on('versus:lobby_state', onVersusLobbyState);
    socket.on('versus:match_start', onVersusMatchStart);
    socket.on('versus:state_update', onVersusStateUpdate);
    socket.on('versus:delta', onVersusDelta);
    socket.on('versus:board_advance', onVersusBoardAdvance);
    socket.on('versus:opponent_progress', onVersusOpponentProgress);
    socket.on('versus:overtime_started', onVersusOvertimeStarted);
    socket.on('versus:match_end', onVersusMatchEnd);
    socket.on('versus:error', onVersusError);
    socket.on('versus:start_ready', onVersusStartReady);
    socket.on('versus:start_sync_go', onVersusStartSyncGo);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('room_presence', onRoomPresence);
      socket.off('room_created', onRoomCreated);
      socket.off('hex:room_created', onHexRoomCreated);
      socket.off('hex:init_game', onHexInitGame);
      socket.off('room_invite_received', onRoomInviteReceived);
      socket.off('room_invite_accepted', onRoomInviteAccepted);
      socket.off('init_game', onServerInitGame);
      socket.off('update_grid', onUpdateGrid);
      socket.off('update_mines', onUpdateMines);
      socket.off('update_scans', onUpdateScans);
      socket.off('level_complete', onLevelComplete);
      socket.off('board_generating', onBoardGenerating);
      socket.off('explosion', onExplosion);
      socket.off('game_over', onGameOver);
      socket.off('game_win', onGameWin);
      socket.off('error', onServerError);
      socket.off('hex:error', restoreSuspended);
      socket.off('join_request', onJoinRequest);
      socket.off('join_request_accepted', onJoinRequestAccepted);
      socket.off('friend_request_received', onFriendRequestReceived);
      socket.off('versus:lobby_state', onVersusLobbyState);
      socket.off('versus:match_start', onVersusMatchStart);
      socket.off('versus:state_update', onVersusStateUpdate);
      socket.off('versus:delta', onVersusDelta);
      socket.off('versus:board_advance', onVersusBoardAdvance);
      socket.off('versus:opponent_progress', onVersusOpponentProgress);
      socket.off('versus:overtime_started', onVersusOvertimeStarted);
      socket.off('versus:match_end', onVersusMatchEnd);
      socket.off('versus:error', onVersusError);
      socket.off('versus:start_ready', onVersusStartReady);
      socket.off('versus:start_sync_go', onVersusStartSyncGo);
      local.current?.stop();
      local.current = null;
      socket.disconnect();
    };
  }, [stopLocal, suspendLocal]);

  const openLocal = useCallback(async (account: Account, config?: Config, cancelled: () => boolean = () => false) => {
    const key = account.pseudo + '#' + account.tag;
    let store: LocalStore | undefined;
    try {
      store = new LocalStore(key);
      const writerKey = 'deminor:writer:' + key;
      const saved = config ? null : store.read();
      const writer = sessionStorage.getItem(writerKey) || localId();
      const data = config ? newGame(config, writer) : saved;
      if (!data) return;
      const game = config ? undefined : await recover(data);
      if (cancelled() || local.current) return;
      // A reopened browser may recover the saved writer. The server still refuses
      // any second live socket for this game, including a duplicated tab.
      sessionStorage.setItem(writerKey, data.writer);
      const room = new LocalRoom(data, localBus.current, game);
      local.current = new SyncClient(room, store, socket);
      msGameKeyRef.current = null;
      setLocalActive(true);
      local.current.start();
    } catch {
      // Storage blocked: the server-run game still works.
      if (config) {
        if (!local.current) socket.emit('create_room', config);
        return;
      }
      // A corrupt or incompatible save would fail again at every activation: abandon it.
      try { store?.storage.removeItem(store.key); } catch { /* storage unavailable */ }
      toast.error('Impossible de reprendre cette partie locale');
    }
  }, []);

  useEffect(() => {
    restoreLocalRef.current = () => {
      const account = activeAccountRef.current;
      if (account) void openLocal(account);
    };
  }, [openLocal]);

  const checkedReload = useRef(false);
  useEffect(() => {
    if (!localFirst || checkedReload.current) return;
    checkedReload.current = true;
    try {
      const account: Account | null = JSON.parse(localStorage.getItem(ACTIVE_ACCOUNT_KEY) || 'null');
      if (!account) return;
      const key = account.pseudo + '#' + account.tag;
      const saved = new LocalStore(key).read();
      if (saved && sessionStorage.getItem('deminor:writer:' + key) === saved.writer) {
        queueMicrotask(() => activate(account));
      }
    } catch { /* The account picker remains available. */ }
  }, [activate]);

  useEffect(() => {
    if (!localFirst || !activeAccount) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void openLocal(activeAccount, undefined, () => cancelled); });
    return () => { cancelled = true; };
  }, [activeAccount, openLocal]);

  // Auto-expire incoming requests
  useEffect(() => {
      if (incomingRequests.length === 0) return;
      const interval = setInterval(() => {
          const now = Date.now();
          setIncomingRequests(prev => prev.filter(r => r.expiresAt > now));
      }, 1000);
      return () => clearInterval(interval);
  }, [incomingRequests.length]);

  // Auto-expire incoming room invites
  useEffect(() => {
      if (incomingInvites.length === 0) return;
      const interval = setInterval(() => {
          const now = Date.now();
          setIncomingInvites(prev => prev.filter(r => r.expiresAt > now));
      }, 1000);
      return () => clearInterval(interval);
  }, [incomingInvites.length]);

  // Notification props shared by the home screen and the in-game stack
  const answerRequest = <T extends { fromPseudo: string; fromTag: string }>(
      event: string, req: T, setList: (update: (prev: T[]) => T[]) => void,
  ) => {
      socket.emit(event, { fromPseudo: req.fromPseudo, fromTag: req.fromTag });
      setList(prev => prev.filter(r => r !== req));
  };
  const answerInvite = (event: string, inv: IncomingRoomInvite) => {
      socket.emit(event, { fromPseudo: inv.fromPseudo, fromTag: inv.fromTag, roomId: inv.roomId });
      setIncomingInvites(prev => prev.filter(r => r !== inv));
  };
  const notificationProps = {
      incomingRequests,
      incomingFriendRequests,
      incomingInvites,
      onAcceptInvite: (inv: IncomingRoomInvite) => answerInvite('accept_room_invite', inv),
      onDeclineInvite: (inv: IncomingRoomInvite) => answerInvite('decline_room_invite', inv),
      onAcceptJoin: (req: IncomingJoinRequest) => answerRequest('accept_join_request', req, setIncomingRequests),
      onDeclineJoin: (req: IncomingJoinRequest) => answerRequest('decline_join_request', req, setIncomingRequests),
      onAcceptFriend: (req: IncomingFriendRequest) => answerRequest('accept_friend_request', req, setIncomingFriendRequests),
      onDeclineFriend: (req: IncomingFriendRequest) => answerRequest('decline_friend_request', req, setIncomingFriendRequests),
  };

  const startGame = (config: MinesweeperConfig) => {
      if (!activeAccount) return;
      setLastConfig(config);
      setActiveMode(config.mode);
      setSetupOpen(false);
      const params = {
          mode: config.mode,
          pseudo: activeAccount.pseudo,
          tag: activeAccount.tag,
          ...roomParams(config),
          infiniteOptions: config.mode === 'infinite' ? config.infiniteOptions : undefined,
      };
      if (localFirst) void openLocal(activeAccount, params);
      else socket.emit('create_room', params);
  };

  const startHexGame = (config: HexcellsConfig) => {
      if (!activeAccount) return;
      setLastHexConfig(config);
      setHexSetupOpen(false);
      socket.emit('hex:create_room', {
          mode: config.mode,
          settings: config.settings,
          infiniteOptions: config.mode === 'infinite' ? config.infiniteOptions : undefined,
          pseudo: activeAccount.pseudo,
          tag: activeAccount.tag,
      });
  };

  const createVersusRoom = (config: VersusConfig) => {
      if (!activeAccount) return;
      socket.emit('versus:create_room', { ...config, pseudo: activeAccount.pseudo, tag: activeAccount.tag });
  };

  const startVersusMatch = () => {
      if (versusLobby) socket.emit('versus:start', { roomId: versusLobby.roomId });
  };

  const forfeitVersus = () => {
      if (versusMatch) socket.emit('versus:forfeit', { roomId: versusMatch.roomId });
  };

  const rematchVersus = () => {
      const rid = versusMatch?.roomId ?? versusLobby?.roomId;
      if (rid) socket.emit('versus:rematch', { roomId: rid });
  };

  const leaveVersus = () => {
      const rid = versusMatch?.roomId ?? versusLobby?.roomId;
      if (rid) socket.emit('versus:leave_room', { roomId: rid });
      versusMatchRef.current = null;
      setVersusLobby(null); setVersusMatch(null); setVersusBoardState(null); setVersusOpponent(null);
      setVersusMatchEnd(null); setVersusLastHint(null); setVersusExploding(false);
      setVersusBoardsCleared(0);
      setVersusOvertime(null);
      setVersusTransitionGrid(null);
      setVersusTransitioning(false);
  };

  const versusMyKey = activeAccount ? `${activeAccount.pseudo}#${activeAccount.tag}` : null;
  const rematchWantedByMe = !!versusLobby?.players.some(p => p.accountKey === versusMyKey && p.rematchWanted);
  const rematchWantedByOpponent = !!versusLobby?.players.some(p => p.accountKey !== versusMyKey && p.rematchWanted);

  // Restart reuses the settings of the last launched game
  const restartGame = () => {
      const mode = activeMode ?? lastConfig.mode;
      if (local.current) local.current.restart();
      else socket.emit('restart_game', {
          roomId, mode, ...roomParams(lastConfig),
          infiniteOptions: mode === 'infinite' ? lastConfig.infiniteOptions : undefined,
      });
      setIsGameOver(false); setShowGameOverModal(false); setIsGameWon(false); setShowGameWinModal(false);
      minesweeperChrono.dispatch({ type: 'reset' });
  };

  // Measure actual board height from the container width so there's never empty space
  useEffect(() => {
    if (!boardRef.current || !inRoom) return;
    const GAP = 4; // matches gap-x-1 / gap-y-[4px] in Grid.tsx
    const measure = () => {
      if (!boardRef.current) return;
      const cols = grid[0]?.length || 0;
      const rows = grid.length;
      if (!cols || !rows) return;
      const isMobile = window.innerWidth < 768;
      const pad = isMobile ? 12 : 40; // p-1.5 vs p-5
      const gapX = isMobile ? 2 : GAP; // gap-x-[2px] vs gap-x-1
      const gapY = gapX;
      const innerW = boardRef.current.clientWidth - pad;
      // Same tracks as Grid.tsx: fixed 30px on mobile, minmax(28px, 1fr) above.
      const cellW = isMobile ? 30 : Math.max(28, (innerW - (cols - 1) * gapX) / cols);
      setBoardInnerH(rows * cellW + (rows - 1) * gapY);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(boardRef.current);
    return () => ro.disconnect();
  }, [grid, inRoom]);

  const pendingCount = incomingRequests.length + incomingFriendRequests.length + incomingInvites.length;

  if (versusMatch && versusBoardState && versusOpponent) {
    return (
      <VersusGame
        match={versusMatch}
        boardIndex={versusBoardIndex}
        boardState={versusBoardState}
        boardsCleared={versusBoardsCleared}
        overtime={versusOvertime}
        transitionGrid={versusTransitionGrid}
        isTransitioning={versusTransitioning}
        opponent={versusOpponent}
        isExploding={versusExploding}
        lastHint={versusLastHint}
        matchEnd={versusMatchEnd}
        rematchWantedByMe={rematchWantedByMe}
        rematchWantedByOpponent={rematchWantedByOpponent}
        onForfeit={forfeitVersus}
        onRematch={rematchVersus}
        onLeave={leaveVersus}
        activeAccount={activeAccount}
        notificationProps={notificationProps}
        pendingCount={pendingCount}
      />
    );
  }

  if (versusLobby) {
    return (
      <VersusLobby
        lobby={versusLobby}
        activeAccount={activeAccount}
        onStart={startVersusMatch}
        onLeave={leaveVersus}
        notificationProps={notificationProps}
        pendingCount={pendingCount}
      />
    );
  }

  if (hexRoom) {
    return (
      <HexGame
        roomId={hexRoom.roomId}
        initData={hexRoom.initData}
        onBack={() => setHexRoom(null)}
        activeAccount={activeAccount}
        notificationProps={notificationProps}
        pendingCount={pendingCount}
      />
    );
  }

  if (!inRoom) {
    return (
      <HomeScreen
        {...homeProps}
        {...notificationProps}
        onResumeGame={(acc, id) => {
          activate(acc);
          if (localFirst && new LocalStore(acc.pseudo + '#' + acc.tag).read()?.roomId === id) return;
          const info = homeProps.accountsInfo.find(i => i.pseudo === acc.pseudo && i.tag === acc.tag);
          if (info?.roomKind === 'versus') socket.emit('versus:join_room', { roomId: id });
          else joinRoom(id, acc);
        }}
        onSwitchAccount={() => { switchAccount(); setSetupOpen(false); setHexSetupOpen(false); setVersusSetupOpen(false); }}
        setupOpen={setupOpen} onOpenSetup={setSetupOpen} initialConfig={lastConfig}
        onStartGame={startGame} onJoinRoom={joinRoom}
        hexSetupOpen={hexSetupOpen} onOpenHexSetup={setHexSetupOpen} initialHexConfig={lastHexConfig}
        onStartHexGame={startHexGame}
        versusSetupOpen={versusSetupOpen} onOpenVersusSetup={setVersusSetupOpen} onCreateVersusRoom={createVersusRoom}
      />
    );
  }

  // Board max-width: target 40px cells + 4px gap + 40px glass padding
  const boardCols = grid[0]?.length || 0;
  const boardMaxW = boardCols ? boardCols * 40 + (boardCols - 1) * 4 + 40 : 340;
  const isInfinite = isInfiniteMode(activeMode);
  const gameTheme = themeFor('minesweeper', isInfinite ? 'infinite' : 'classic', 'coop');

  return (
    <GameContainer
      isExploding={isExploding}
      difficulty={lastConfig.difficulty}
      theme={gameTheme}
    >
      <MinesweeperHud
        setupMode={activeMode} theme={gameTheme} score={score} remainingMines={remainingMines}
        scansAvailable={scansAvailable} isScanning={isScanning} roomId={roomId} copied={copied} hp={hp}
        chrono={minesweeperChrono}
        onLeaveRoom={leaveRoom} onToggleScan={() => setIsScanning(s => !s)} onCopyRoomId={handleCopyRoomId}
      />

       {/* GAME BOARD WINDOW */}
       <div className="board-slot w-full px-1 sm:px-0">
            {/* Glass shell — mobile: scrolls both ways, width capped so the board keeps a margin. */}
            <div
                ref={boardRef}
                onPointerDownCapture={localActive ? event => {
                  const coord = (event.target as Element).closest('[data-cell]')?.getAttribute('data-cell');
                  if (coord && event.button === 0 && !isScanning) {
                    const [x,y] = coord.split(',').map(Number);
                    local.current?.room.speculate(x,y);
                  }
                } : undefined}
                className="board-scroll glass-strong p-1.5 md:p-5 rounded-xl md:rounded-2xl overflow-auto max-h-[calc(100dvh-160px)]"
                style={{ width: `min(${boardMaxW}px, 100%)`, touchAction: 'pan-x pan-y' }}
            >
                {/* Inner clip: height + overflow constrained only during the level-up slide animation. */}
                <div
                    className="relative"
                    // Clip only vertically: the full width stays scrollable, scrollLeft is kept during the slide.
                    style={isTransitioning ? { overflowY: 'clip', height: boardInnerH || undefined } : undefined}
                >
                    <motion.div
                        className={`w-full ${isTransitioning ? 'pointer-events-none' : ''}`}
                        initial={false}
                        animate={isTransitioning && transitionGrid ? {
                            y: `-${((transitionGrid.length - grid.length) / transitionGrid.length) * 100}%`
                        } : { y: 0 }}
                        transition={isTransitioning ? { duration: 2.0, ease: "easeInOut" } : { duration: 0 }}
                    >
                        <Grid
                            grid={isTransitioning && transitionGrid ? transitionGrid : grid}
                            roomId={roomId}
                            myRole={myRole}
                            isScanning={isScanning}
                            onScan={() => setIsScanning(false)}
                            mobileFlagMode={mobileFlagMode}
                            disabled={isGameOver || isGameWon || isTransitioning}
                            resetKey={boardEpoch}
                            optimistic={!localActive}
                            onCellClick={localActive ? (x,y) => { void local.current?.play({ type: 'click_cell', x,y }); } : undefined}
                            onCellFlag={localActive ? (x,y,mark) => { void local.current?.play({ type: 'flag_cell', x,y,mark }); } : undefined}
                            onCellScan={localActive ? (x,y) => { void local.current?.play({ type: 'scan_cell', x,y }); } : undefined}
                        />
                    </motion.div>
                </div>
            </div>
       </div>

      {isGenerating && (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-40 glass-strong rounded-full px-4 py-1.5 flex items-center gap-2 text-xs text-slate-200 pointer-events-none">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Génération No-Guess…
        </div>
      )}

      {/* Minimap — auto-hides when the board fits the screen. Global setting (session store). */}
      {!isGameOver && !isGameWon && grid.length > 0 && showMinimap && (
        <MiniMap grid={grid} scrollRef={boardRef} cellPitchPx={32} />
      )}

      <ConnectionBadge />

      {/* ── Mobile-only controls: minimap show/hide + flag/click toggle ──
          Fixed bottom-right with safe-area-inset so they sit clear of notches/rounded corners. */}
      {!isGameOver && !isGameWon && (
        <div
          className="game-actions md:hidden fixed z-[35] flex items-center gap-2"
          style={{
              right: 'max(1rem, env(safe-area-inset-right))',
              bottom: 'max(1rem, env(safe-area-inset-bottom))',
          }}
        >
          <button
            onClick={toggleMinimap}
            aria-pressed={showMinimap}
            title={showMinimap ? 'Masquer la minimap' : 'Afficher la minimap'}
            className={`w-12 h-12 rounded-xl glass-strong flex items-center justify-center active:scale-95 transition-all border ${
                showMinimap
                    ? 'border-slate-400/30 shadow-[0_0_14px_-4px_rgba(148,163,184,0.35)]'
                    : 'border-slate-500/20 shadow-[0_0_14px_-4px_rgba(100,116,139,0.25)]'
            }`}
          >
            {showMinimap
                ? <EyeOff className="w-5 h-5 text-slate-300" />
                : <Eye className="w-5 h-5 text-slate-400" />}
          </button>
          <button
            onClick={() => setMobileFlagMode(m => !m)}
            aria-pressed={mobileFlagMode}
            title={mobileFlagMode ? 'Tap = place flag' : 'Tap = reveal cell · double tap = flag · long press = menu'}
            className={`w-14 h-14 rounded-2xl glass-strong flex items-center justify-center active:scale-95 transition-all border ${
                mobileFlagMode
                    ? 'border-rose-300/40 shadow-[0_0_20px_-4px_rgba(251,113,133,0.55)]'
                    : 'border-cyan-300/30 shadow-[0_0_20px_-6px_rgba(56,189,248,0.45)]'
            }`}
          >
            {mobileFlagMode
                ? <FlagIcon className="w-6 h-6 text-rose-300 fill-rose-300/40" />
                : <MousePointer2 className="w-6 h-6 text-cyan-accent" />}
          </button>
        </div>
      )}

      <EndModals
        isGameOver={isGameOver} showGameOverModal={showGameOverModal}
        isGameWon={isGameWon} showGameWinModal={showGameWinModal}
        canRestart={!!activeMode} onRestart={restartGame} onLeaveRoom={leaveRoom}
        onSetShowGameOverModal={setShowGameOverModal} onSetShowGameWinModal={setShowGameWinModal}
      />

      {/* In-game only: floating social button + drawer + notifications */}
      {activeAccount && (
        <>
          <button
              onClick={() => setSocialOpen(true)}
              className="fixed bottom-4 left-4 social-trigger z-30 w-12 h-12 rounded-xl md:rounded-2xl glass-strong flex items-center justify-center hover:bg-white/[0.08] active:scale-95 transition-all shadow-[0_8px_28px_-8px_rgba(0,0,0,0.6)] border border-white/10"
              title="Social"
          >
              <Users className="w-5 h-5 text-cyan-accent" />
              {pendingCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-gradient-to-br from-rose-400 to-rose-500 text-[11px] font-black text-slate-950 flex items-center justify-center border-2 border-slate-950 shadow-[0_0_10px_rgba(251,113,133,0.5)] animate-pulse">
                      {pendingCount}
                  </span>
              )}
          </button>
          <SocialDrawer
              isOpen={socialOpen}
              onClose={() => setSocialOpen(false)}
              variant="drawer"
              activePseudo={activeAccount.pseudo}
              activeTag={activeAccount.tag}
              currentRoomId={roomId}
          />
          <NotificationStack inGame={true} {...notificationProps} />
        </>
      )}
    </GameContainer>
  );
}
