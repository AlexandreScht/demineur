'use strict';
// Corps de `hex:delta` (Hexcells solo et coop) : seulement ce qu'une action vient de changer. Appliqué à
// la vue précédente, il redonne game.toClientView(). Seules les vues publiques des cases partent
// (game.cellView) : une case fermée n'expose ni mine ni nombre. Les lineHints, constants une fois le
// plateau généré, n'y figurent jamais (hex:init_game / le hex:update de la génération les portent).
function buildHexDelta(game, cells, { roomId, rev, exploded = false }) {
  const delta = {
    roomId,
    rev,
    changes: [...new Set(cells)].map(({ col, row }) => game.cellView(col, row)),
    minesLeft: game.minesLeft,
  };
  if (exploded) {
    delta.exploded = true;
    delta.mistakes = game.mistakes;
  }
  if (game.state !== 'playing') delta.gameState = game.state;
  return delta;
}

module.exports = { buildHexDelta };
