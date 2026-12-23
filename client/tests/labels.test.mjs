import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { difficultyLabel, errorLabel, rewardGains } from '../src/utils/labels.ts';

const src = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('motifs Versus en français ; code inconnu remplacé par le repli, message déjà lisible gardé', () => {
  assert.equal(errorLabel('FULL'), 'Ce salon est complet');
  assert.equal(errorLabel('NOT_FOUND'), 'Salon introuvable');
  assert.equal(errorLabel('NEW_CODE', 'Erreur Versus'), 'Erreur Versus');
  assert.equal(errorLabel(undefined, 'Erreur Versus'), 'Erreur Versus');
  assert.equal(errorLabel('Hôte injoignable'), 'Hôte injoignable');
  assert.equal(errorLabel('constructor'), 'constructor');
});

test('chaque motif émis par le serveur a un libellé', () => {
  const files = ['versus/match.js', 'handlers/versus.js', 'handlers/social.js', 'handlers/invites.js',
    'handlers/accounts.js', 'handlers/hexcells.js'];
  const reasons = files.flatMap(f => [...src(`../../server/${f}`).matchAll(/reason: (['"])((?:(?!\1).)+)\1/g)].map(m => m[2]));
  assert.ok(reasons.length > 20);
  // START_LOCKED : seulement en accusé de réception (jamais affiché). « Hôte injoignable » : déjà en français.
  for (const reason of reasons.filter(r => !['START_LOCKED', 'Hôte injoignable'].includes(r))) {
    assert.notEqual(errorLabel(reason, '?'), '?', reason);
    assert.notEqual(errorLabel(reason, '?'), reason, reason);
  }
});

test('difficultés en français', () => {
  assert.deepEqual(['easy', 'medium', 'hard', 'hardcore', 'custom'].map(difficultyLabel),
    ['Facile', 'Moyen', 'Difficile', 'Extrême', 'Personnalisé']);
  assert.equal(difficultyLabel(null), '');
  assert.equal(difficultyLabel('inconnu'), 'inconnu');
});

test('récompenses d’un plateau Versus : formes Démineur et Hexcells', () => {
  assert.deepEqual(rewardGains({ toolRestored: true, heartRestored: true, scansAvailable: 1, hp: 3 }), ['+1 ♥', '+1 scanner']);
  assert.deepEqual(rewardGains({ toolRestored: false, heartRestored: false }), []);
  assert.deepEqual(rewardGains({ hint: 1, heart: 1 }), ['+1 ♥', '+1 aide']);
  assert.deepEqual(rewardGains({ hint: 0, heart: 0 }), []);
  assert.deepEqual(rewardGains(null), []);
});
