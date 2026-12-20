// Petits utilitaires de limitation de débit, purs et testables.

// Renvoie une fonction qui répond true si au moins `minIntervalMs` se sont écoulés
// depuis le dernier appel accepté (les appels refusés ne décalent pas la fenêtre).
function createIntervalGate(minIntervalMs, now = Date.now) {
  let last = null;
  return () => {
    const t = now();
    if (last !== null && t >= last && t - last < minIntervalMs) return false;
    last = t;
    return true;
  };
}

// Fenêtre fixe : au plus `max` appels acceptés par fenêtre de `windowMs`.
function createWindowLimiter(max, windowMs, now = Date.now) {
  let start = -Infinity;
  let count = 0;
  return () => {
    const t = now();
    if (t < start || t - start >= windowMs) {
      start = t;
      count = 0;
    }
    return ++count <= max;
  };
}

// Retire des Maps `clé -> tableau d'horodatages` les horodatages sortis de la fenêtre
// (même borne que les handlers : `now - t < windowMs`) et supprime les clés vidées.
function pruneRateMap(map, windowMs, now = Date.now()) {
  let removed = 0;
  for (const [key, stamps] of map) {
    const recent = Array.isArray(stamps) ? stamps.filter(t => now - t < windowMs) : [];
    if (recent.length === 0) {
      map.delete(key);
      removed++;
    } else if (recent.length !== stamps.length) {
      map.set(key, recent);
    }
  }
  return removed;
}

// Purge périodique de plusieurs Maps de rate-limit : entries = [[map, windowMs], ...].
// Le timer est unref : il ne retient pas le process.
function startRatePurge(entries, intervalMs = 60_000) {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [map, windowMs] of entries) pruneRateMap(map, windowMs, now);
  }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = { createIntervalGate, createWindowLimiter, pruneRateMap, startRatePurge };
