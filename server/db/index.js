const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const schema = require('./schema');
require('dotenv').config();

// Une seule connexion à la fois, pour que les écritures restent dans l'ordre d'émission (créer puis quitter une
// salle), mais recréée par le pool quand la base redémarre ou coupe la liaison. Une requête sans réponse est
// abandonnée au bout de 5 s et sa connexion jetée.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: 1,
  idleTimeoutMillis: 0,
  connectionTimeoutMillis: 8000,
  query_timeout: 5000,
  keepAlive: true,
});
// Sans écouteur, la perte d'une connexion au repos serait une erreur non captée.
pool.on('error', (error) => console.error('DB connection lost:', error.message));

const db = drizzle(pool, { schema });

// Called once at startup — connect to the database only.
// Run migrations manually via: pnpm db:migrate
async function connect() {
  await pool.query(`
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "game_type" varchar(32);
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "room_kind" varchar(32);
    CREATE INDEX IF NOT EXISTS "users_last_active_idx" ON "users" ("last_active");
  `);
    console.log('Connected to PostgreSQL database');
}

module.exports = { db, connect };
