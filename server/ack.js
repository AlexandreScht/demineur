// Accusé de réception optionnel des actions de jeu (marque, révélation, scan) : le client qui veut une réponse
// passe une fonction en dernier argument (`emit(evt, payload, ack)`). Un client plus ancien n'en passe pas :
// rien n'est envoyé et le comportement est inchangé.
//   ok: true                  l'action a été prise en compte (l'état à jour a déjà été émis)
//   ok: false, reason?        refusée ou sans effet (le client annule alors sa marque optimiste)
function reply(ack, ok, reason) {
  if (typeof ack !== 'function') return;
  ack(ok ? { ok: true } : { ok: false, ...(reason ? { reason } : {}) });
}

module.exports = { reply };
