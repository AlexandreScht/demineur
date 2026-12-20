const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getTableConfig } = require('drizzle-orm/pg-core');
const { users } = require('../db/schema');

const drizzleDir = path.join(__dirname, '..', 'drizzle');
const journal = JSON.parse(fs.readFileSync(path.join(drizzleDir, 'meta', '_journal.json'), 'utf8'));

test('le journal drizzle référence des fichiers SQL existants, indexés et datés dans l’ordre', () => {
  journal.entries.forEach((entry, i) => {
    assert.equal(entry.idx, i);
    assert.ok(entry.tag.startsWith(String(i).padStart(4, '0') + '_'), entry.tag);
    assert.ok(fs.existsSync(path.join(drizzleDir, `${entry.tag}.sql`)), `SQL manquant : ${entry.tag}`);
    if (i > 0) assert.ok(entry.when > journal.entries[i - 1].when, `when non croissant : ${entry.tag}`);
  });
});

test('chaque fichier SQL de drizzle/ est dans le journal', () => {
  const sqlTags = fs.readdirSync(drizzleDir).filter(f => f.endsWith('.sql')).map(f => f.replace(/\.sql$/, '')).sort();
  assert.deepEqual(sqlTags, journal.entries.map(e => e.tag).sort());
});

test('l’index users.last_active est déclaré dans le schéma et dans la migration 0004', () => {
  const index = getTableConfig(users).indexes.map(i => i.config).find(c => c.name === 'users_last_active_idx');
  assert.ok(index, 'index absent du schéma');
  assert.deepEqual(index.columns.map(c => c.name), ['last_active']);
  assert.equal(index.unique, false);

  const entry = journal.entries.find(e => e.tag.startsWith('0004_'));
  assert.ok(entry, 'entrée 0004 absente du journal');
  const sql = fs.readFileSync(path.join(drizzleDir, `${entry.tag}.sql`), 'utf8');
  assert.match(sql, /CREATE INDEX IF NOT EXISTS "users_last_active_idx" ON "users" \("last_active"\);/);
});
