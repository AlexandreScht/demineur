// Construction pure des statuts d'amis (sans accès base de données ni état global).

function offlineStatus(pseudo, tag, extra = {}) {
  return {
    pseudo, tag, online: false, inGame: false, gameMode: null, gameDifficulty: null,
    gameLevel: null, roomId: null, gameType: null, roomKind: null, ...extra,
  };
}

// row : ligne `users` (ou undefined si le compte n'existe pas).
// deps : { isOnline(pseudo, tag), getLiveRoom(roomId) } — état en mémoire du serveur.
function friendStatusFromRow(pseudo, tag, row, { isOnline, getLiveRoom }) {
  if (!row) return offlineStatus(pseudo, tag, { notFound: true });

  const online = isOnline(pseudo, tag);
  const liveRoom = row.currentRoomId ? getLiveRoom(row.currentRoomId) : null;
  const hasLiveGame = !!liveRoom;
  // A user only counts as "in game" while they're connected. A stale DB
  // currentRoomId (left over from a disconnect) must not show as in game.
  const inGame = online && hasLiveGame;

  return {
    pseudo,
    tag,
    online,
    inGame,
    gameMode: inGame ? row.gameMode : null,
    gameDifficulty: inGame ? row.gameDifficulty : null,
    gameLevel: inGame ? row.gameLevel : null,
    roomId: inGame ? row.currentRoomId : null,
    gameType: inGame ? (liveRoom.gameType || null) : null,
    roomKind: inGame ? (liveRoom.kind || null) : null,
  };
}

// accounts : [{ pseudo, tag }, ...] ; rows : lignes `users` ramenées par une requête groupée
// (potentiellement avec des comptes en trop : même pseudo, autre tag). Ordre de `accounts` conservé.
function friendStatusesFromRows(accounts, rows, deps) {
  const byAccount = new Map(rows.map(r => [`${r.pseudo}#${r.tag}`, r]));
  return accounts.map(a => friendStatusFromRow(a.pseudo, a.tag, byAccount.get(`${a.pseudo}#${a.tag}`), deps));
}

module.exports = { offlineStatus, friendStatusFromRow, friendStatusesFromRows };
