-- A user marks a finished job reviewed (clears its Needs review badge) and, for a video, ticks flagged tracks off.
ALTER TABLE "jobs" ADD COLUMN "reviewed_at" TIMESTAMPTZ;
ALTER TABLE "jobs" ADD COLUMN "reviewed_track_ids" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
