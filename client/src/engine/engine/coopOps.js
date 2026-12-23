// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/coopOps.js — modifier la source puis lancer : node scripts/sync-engine.mjs
'use strict';
// Action de coop Démineur, la même au serveur et dans la réplique du client. Règles du solo : une mine laisse la
// case fermée et coûte une vie. Ne passe jamais au niveau suivant : `cleared` le signale à l'appelant.
// `op` : { k: 'c'|'f'|'s'|'g', x, y, mark?, board? }.
const { clickCell } = require('./msRoom');
const { applyGeneration } = require('./msJournal');

const NONE = { effect: false, cleared: false, over: false };
const MARKS = [0, 1, 2];

const done = (cells, extra) => ({ effect: true, cleared: false, over: false, cells, ...extra });

/**
 * Rend { effect, cleared, over } et, avec effet, `cells` (cases modifiées) ou `hitMine`.
 * @param {any} game
 * @param {{ k: string, x?: any, y?: any, mark?: number, board?: object }} op
 */
function applyOp(game, op) {
  const { k, x, y, mark, board } = op;
  if (game.hp <= 0 || !Number.isInteger(x) || !Number.isInteger(y) || !game.isValid(x, y)) return NONE;
  if (k === 'f') {
    const before = game.grid[y][x].flag;
    const cell = MARKS.includes(mark) ? game.toggleFlag(x, y, mark) : null;
    return cell && cell.flag !== before ? done([cell]) : NONE;
  }
  if (k === 'g') {
    if (game.isGenerated) return NONE;
    applyGeneration(game, board, [x, y]);
    clickCell(game, x, y);
    return done(game.grid.flat().filter((c) => c.isOpen || c.flag), { cleared: game.checkWin() });
  }
  // Plateau vidé (victoire, ou niveau suivant pas encore installé) : plus rien à ouvrir ni à scanner.
  if (game.isGenerated && game.checkWin()) return NONE;
  if (k === 's') {
    const scan = game.scanCell(x, y);
    return scan ? done([scan.cell]) : NONE;
  }
  if (k !== 'c' || !game.isGenerated) return NONE;
  const { hitMine, changes } = clickCell(game, x, y);
  if (hitMine) return done([], { hitMine, over: game.hp <= 0 });
  return changes.length ? done(changes, { cleared: game.checkWin() }) : NONE;
}

module.exports = { applyOp };
