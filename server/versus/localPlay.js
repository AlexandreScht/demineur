'use strict';
// Protocole du mode local sans le réseau : le client joue sur une réplique de SON plateau et envoie ses actions
// numérotées. Utilisé par handlers/versus.js et par les tests (aussi ceux du client : aucune dépendance npm).

// Actions au plus dans un versus:play.
const MAX_BATCH = 64;

// Lot d'actions { n, b, k, x, y, mark } du pilote, appliquées dans l'ordre et une seule fois. Rend l'accusé :
// { ok, m, n, sum } | { need } (trou : rien n'est appliqué) | { error }. `onResult(res, touched)` est appelé
// après chaque action appliquée.
function playBatch(match, accountKey, socketId, payload, onResult) {
  const player = match.players.get(accountKey);
  const { m, actions } = payload || {};
  // Une autre connexion a pris la main : ses trames tardives ou celles d'un ancien onglet sont refusées.
  if (player.pilot !== socketId) return { error: 'NOT_PILOT' };
  if (m !== match.matchNo) return { error: 'STALE_MATCH' };
  if (!Array.isArray(actions) || actions.length > MAX_BATCH
    || !actions.every(a => Number.isSafeInteger(a?.n) && a.n > 0)) {
    return { error: 'BAD_REQUEST' };
  }
  const first = player.lastN + 1;
  const fresh = actions.filter(a => a.n >= first);
  if (fresh.some((a, i) => a.n !== first + i)) return { need: first };
  for (const action of fresh) {
    player.lastN = action.n; // consommé même sans effet (refus, mort, partie finie)
    const touched = [];
    // Appliquée même sans `onResult` : l'argument d'un appel optionnel ne serait pas évalué.
    const res = match.playAction(accountKey, action, touched);
    onResult?.(res, touched);
  }
  return { ok: true, m, n: player.lastN, sum: match.getSummary(accountKey) };
}

// `local` d'un message d'état destiné au pilote : note jusqu'où ses plateaux sont envoyés.
function localState(match, accountKey) {
  const local = match.getLocalState(accountKey);
  match.players.get(accountKey).sentBoard = local.next ? local.next.b : local.b;
  return local;
}

// Contenus des versus:board que le pilote n'a pas encore : le plateau où il se trouve et le suivant s'il est
// prêt, jamais au-delà.
function pendingBoards(match, player) {
  const boards = [];
  if (match.status !== 'playing' || !match.startSyncDone) return boards;
  for (const b of [player.boardIndex, player.boardIndex + 1]) {
    if (b <= player.sentBoard) continue;
    const board = match.peekBoard(b);
    if (!board) break;
    player.sentBoard = b;
    boards.push({ roomId: match.roomId, m: match.matchNo, b, wire: match.packBoard(board) });
  }
  return boards;
}

module.exports = { MAX_BATCH, playBatch, localState, pendingBoards };
