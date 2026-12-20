'use strict';
// Regroupe les envois fréquents (versus:opponent_progress) : au plus un par `minIntervalMs` et par clé.
//  - le premier envoi part tout de suite ;
//  - un envoi suivant dans la fenêtre est différé et fusionné avec les suivants (émission finale
//    garantie : un seul envoi à la fin de la fenêtre, calculé à ce moment-là, donc à jour) ;
//  - un changement de `signature` (ce qui n'est pas un simple avancement : plateau, manche, vies, mort,
//    connexion) part immédiatement et annule l'envoi différé : jamais de retard sur ces événements.
class ProgressThrottle {
  constructor({
    minIntervalMs = 150,
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = timer => clearTimeout(timer),
  } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.gates = new Map();
  }

  // `send()` calcule et émet la valeur à jour, puis renvoie sa signature. `force` : envoi immédiat quoi
  // qu'il arrive (fin de partie, mort...). Renvoie true si l'envoi a été immédiat, false s'il est différé
  // (ou déjà en attente).
  push(key, signature, send, { force = false } = {}) {
    let gate = this.gates.get(key);
    if (!gate) {
      gate = { lastAt: null, signature: null, timer: null, send };
      this.gates.set(key, gate);
    }
    gate.send = send;
    const t = this.now();
    const structural = gate.signature !== null && gate.signature !== signature;
    const due = gate.lastAt === null || t < gate.lastAt || t - gate.lastAt >= this.minIntervalMs;
    if (force || structural || due) {
      this._fire(gate);
      return true;
    }
    if (!gate.timer) {
      gate.timer = this.setTimer(() => this._fire(gate), Math.max(0, gate.lastAt + this.minIntervalMs - t));
      gate.timer?.unref?.();
    }
    return false;
  }

  _fire(gate) {
    if (gate.timer) this.clearTimer(gate.timer);
    gate.timer = null;
    gate.lastAt = this.now();
    gate.signature = gate.send();
  }

  // Émet tout de suite ce qui est en attente.
  flush() {
    for (const gate of this.gates.values()) if (gate.timer) this._fire(gate);
  }

  // Abandonne ce qui est en attente (salle supprimée : plus personne à qui écrire).
  cancel() {
    for (const gate of this.gates.values()) {
      if (gate.timer) this.clearTimer(gate.timer);
      gate.timer = null;
    }
    this.gates.clear();
  }
}

module.exports = { ProgressThrottle };
