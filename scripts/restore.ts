// Restore a recovery point into an ISOLATED, EMPTY, already-migrated database (a new Neon branch). Never the live database.
import { poolFor, sameDatabase, redact } from "./lib/cli";
import { storeFromEnv } from "./lib/store";
import { latestSnapshot } from "./lib/recovery";
import { restoreSnapshot, summarize, compareSummaries, checkSequences } from "./lib/dbtools";

const target = process.env.RESTORE_DATABASE_URL;
if (!target) { console.error("restore: set RESTORE_DATABASE_URL to the new, empty target database (never the production URL)"); process.exit(1); }
for (const live of [process.env.DATABASE_URL, process.env.DIRECT_DATABASE_URL, process.env.BACKUP_DATABASE_URL])
  if (live && sameDatabase(live, target)) { console.error("restore: refusing, RESTORE_DATABASE_URL points at the live database"); process.exit(1); }
const pool = poolFor(target, 2);
try {
  const store = storeFromEnv(process.env);
  const { prefix, manifest } = await latestSnapshot(store, process.argv[2]);
  console.log(`restoring ${prefix} (${manifest.finishedAt}) into the isolated target…`);
  await restoreSnapshot(pool, store, manifest);
  const after = await summarize(pool);
  const problems = [
    ...manifest.tables.filter((t) => after.find((a) => a.name === t.name)?.rows !== t.rows).map((t) => `${t.name}: expected ${t.rows} rows`),
    ...(await checkSequences(pool)),
  ];
  if (problems.length) { console.error("restore verification FAILED:\n" + problems.join("\n")); process.exitCode = 1; }
  else console.log(`restore ok: ${after.length} tables verified against the manifest; sequences are ahead of stored ids`);
  void compareSummaries;
} catch (error) { console.error("restore FAILED:", redact(String((error as Error).message || error))); process.exitCode = 1; }
finally { await pool.end().catch(() => {}); }
