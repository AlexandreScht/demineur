// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/limits.js — modifier la source puis lancer : node scripts/sync-engine.mjs
// Bornes des grilles demandées par les clients, appliquées avant toute allocation ou génération (coop et Versus).
// Une valeur hors bornes retombe sur celle du preset : une charge mal formée ne peut ni épuiser la mémoire ni
// bloquer un worker. Les bornes couvrent largement les réglages proposés par l'interface.
const HEX_DIM = { min: 3, max: 40 };
const HEX_RATIOS = { mineDensity: [0, 0.6], holeDensity: [0, 0.6], givenRatio: [0, 1], distantRatio: [0, 1] };

const inRange = (value, min, max) => typeof value === 'number' && value >= min && value <= max;

// Copie des réglages Hexcells sans les valeurs hors bornes (le preset ou le défaut s'appliquent à leur place).
function sanitizeHexSettings(settings) {
  if (!settings || typeof settings !== 'object') return undefined;
  const out = { ...settings };
  for (const key of ['cols', 'rows']) {
    if (key in out && !(Number.isInteger(out[key]) && inRange(out[key], HEX_DIM.min, HEX_DIM.max))) delete out[key];
  }
  for (const [key, [min, max]] of Object.entries(HEX_RATIOS)) {
    if (key in out && !inRange(out[key], min, max)) delete out[key];
  }
  if ('hintsCount' in out && !(Number.isInteger(out.hintsCount) && inRange(out.hintsCount, 0, 99))) delete out.hintsCount;
  return out;
}

module.exports = { HEX_DIM, sanitizeHexSettings };
