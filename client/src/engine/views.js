// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/views.js — modifier la source puis lancer : node scripts/sync-engine.mjs
function toCellView(cell, { reveal = false } = {}) {
  const view = {
    x: cell.x,
    y: cell.y,
    isOpen: Boolean(cell.isOpen || reveal),
    flag: cell.flag || 0,
    scanned: cell.scanned ?? null,
  };
  if (cell.given) view.given = true;
  if (!view.isOpen) return view;

  if (cell.isMine) {
    view.isMine = true;
  } else if (Array.isArray(cell.lyingNumbers) && cell.lyingNumbers.length === 2) {
    view.lyingNumbers = [cell.lyingNumbers[0], cell.lyingNumbers[1]];
  } else {
    view.neighborCount = cell.neighborCount;
  }
  return view;
}

function toGridView(gridOrGame, { reveal = false } = {}) {
  const grid = Array.isArray(gridOrGame) ? gridOrGame : gridOrGame.grid;
  return grid.map(row => row.map(cell => toCellView(cell, { reveal })));
}

module.exports = { toCellView, toGridView };
