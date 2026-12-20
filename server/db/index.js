const { drizzle } = require('drizzle-orm/node-postgres');
const { Client } = require('pg');
const schema = require('./schema');
require('dotenv').config();

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
});

const db = drizzle(client, { schema });

// Called once at startup — connect to the database only.
// Run migrations manually via: pnpm db:migrate
async function connect() {
    await client.connect();
  await client.query(`
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "game_type" varchar(32);
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "room_kind" varchar(32);
    CREATE INDEX IF NOT EXISTS "users_last_active_idx" ON "users" ("last_active");
  `);
    console.log('Connected to PostgreSQL database');
}

module.exports = { db, connect };
