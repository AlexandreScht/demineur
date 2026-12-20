const { toGridView } = require('../views');
const { hashSeed } = require('../rng');

function stateHash(game) {
  return hashSeed(JSON.stringify([toGridView(game), game.hp, game.scansAvailable, game.level]));
}
module.exports = { stateHash };
