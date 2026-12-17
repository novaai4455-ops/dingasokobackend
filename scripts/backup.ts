// Scheduled recovery point. Render cron: `npm run db:backup`. Read-only against the live database.
import { poolFor, redact } from "./lib/cli";
import { storeFromEnv } from "./lib/store";
import { runBackup } from "./lib/recovery";

const url = process.env.BACKUP_DATABASE_URL || process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!url) { console.error("backup: BACKUP_DATABASE_URL (or DIRECT_DATABASE_URL) is not set"); process.exit(1); }
const pool = poolFor(url);
try {
  const result = await runBackup(pool, storeFromEnv(process.env));
  if (result.status === "skipped") console.log(`backup skipped: ${result.reason}`);
  else console.log(`backup ok: ${result.prefix}, ${result.manifest.tables.length} tables, ${result.manifest.tables.reduce((n, t) => n + t.rows, 0)} rows, ${result.pruned} old snapshot(s) pruned`);
} catch (error) {
  console.error("backup FAILED:", redact(String((error as Error).message || error)));
  process.exitCode = 1;
} finally { await pool.end().catch(() => {}); }
