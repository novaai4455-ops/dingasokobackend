// Neon migration helpers. `copy` fills an EMPTY migrated target from a source; `verify` compares them and checks R2 keys.
//   SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… npm run db:copy
//   SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… npm run db:verify
// Neither command modifies the source. `copy` refuses a non-empty target and never truncates anything.
import { poolFor, sameDatabase, redact } from "./lib/cli";
import { copyDatabase, summarize, compareSummaries, checkSequences, referencedObjectKeys, migrationNames } from "./lib/dbtools";
import { S3ObjectStore } from "../src/runtime";
import { s3ConfigFrom } from "../src/config";

const [command] = process.argv.slice(2);
const source = process.env.SOURCE_DATABASE_URL, target = process.env.TARGET_DATABASE_URL;
if (!["copy", "verify"].includes(command || "") || !source || !target) { console.error("usage: SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… db-tool.ts copy|verify"); process.exit(2); }
if (sameDatabase(source, target)) { console.error("source and target are the same database"); process.exit(2); }
const src = poolFor(source), dst = poolFor(target);
try {
  if (command === "copy") {
    const counts = await copyDatabase(src, dst);
    console.log("copied:", Object.entries(counts).map(([t, n]) => `${t}=${n}`).join(" "));
  }
  const [a, b] = [await summarize(src), await summarize(dst)];
  const problems = [...compareSummaries(a, b), ...(await checkSequences(dst))];
  const [ma, mb] = [await migrationNames(src), await migrationNames(dst)];
  const missing = ma.filter((m) => !mb.includes(m));
  if (missing.length) problems.push(`target is missing migrations: ${missing.join(", ")}`);
  console.log(`tables compared: ${a.length}; rows in source: ${a.reduce((n, t) => n + t.rows, 0)}; rows in target: ${b.reduce((n, t) => n + t.rows, 0)}`);
  if (process.env.S3_BUCKET) { // referenced objects must exist in the bucket the new backend will use
    const store = new S3ObjectStore(s3ConfigFrom(process.env));
    const keys = await referencedObjectKeys(dst); const absent: string[] = [];
    for (const k of keys) if (!(await store.head(k))) absent.push(k);
    console.log(`object keys referenced by the target: ${keys.length}; missing from the bucket: ${absent.length}`);
    for (const k of absent.slice(0, 20)) console.log("  missing:", k.replace(/[0-9a-f-]{36}/g, "<id>"));
    if (absent.length) problems.push(`${absent.length} referenced object(s) missing from the bucket`);
  } else console.log("object check skipped (S3_* not set)");
  if (problems.length) { console.error("VERIFY FAILED:\n" + problems.join("\n")); process.exitCode = 1; } else console.log("verify ok");
} catch (error) { console.error(`${command} FAILED:`, redact(String((error as Error).message || error))); process.exitCode = 1; }
finally { await src.end().catch(() => {}); await dst.end().catch(() => {}); }
