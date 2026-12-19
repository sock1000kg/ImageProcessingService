-- Rename users.email to users.username (preserves existing rows and UUIDs).
ALTER TABLE "users" RENAME COLUMN "email" TO "username";
ALTER INDEX "users_email_key" RENAME TO "users_username_key";
ALTER TABLE "users" ALTER COLUMN "username" TYPE VARCHAR(64);
