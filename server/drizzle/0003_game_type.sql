ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "game_type" varchar(32);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "room_kind" varchar(32);
