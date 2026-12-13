CREATE TABLE daily_metrics (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  result TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  total INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(day, name, result, bucket)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE write_guards (
  digest TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX guard_expiry ON write_guards(expires);
