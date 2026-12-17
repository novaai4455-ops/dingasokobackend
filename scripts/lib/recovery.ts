// One backup run: lock, snapshot, manifest, latest pointer, retention. Pure functions over a store so tests can drive it.
import type { Pool } from "pg";
import { snapshot, retentionKeep, type Manifest } from "./dbtools";
import type { RecoveryStore } from "./store";

const LOCK_KEY = 7_340_001; // arbitrary constant, shared by every backup run against the same database
const stampOf = (d: Date) => d.toISOString().replace(/[:.]/g, "-");
export const parseStamp = (s: string) => new Date(s.replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, "$1:$2:$3.$4Z"));

export type BackupResult = { status: "ok"; prefix: string; manifest: Manifest; pruned: number } | { status: "skipped"; reason: string };

export async function runBackup(pool: Pool, store: RecoveryStore, now: () => Date = () => new Date()): Promise<BackupResult> {
  const lock = await pool.connect(); // dedicated session: advisory locks belong to a connection
  try {
    const got = (await lock.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_KEY])).rows[0].ok;
    if (!got) return { status: "skipped", reason: "another backup is still running" };
    const started = now();
    const prefix = `snapshots/${stampOf(started)}`;
    try {
      const manifest = await snapshot(pool, store, prefix, now);
      await store.put(`${prefix}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)), "application/json"); // written last
      await store.put("latest.json", Buffer.from(JSON.stringify({ prefix, finishedAt: manifest.finishedAt })), "application/json");
      const pruned = await prune(store, now());
      return { status: "ok", prefix, manifest, pruned };
    } catch (error) {
      // Record the failure next to the snapshots, without secrets, then let the caller exit non-zero.
      await store.put(`failures/${stampOf(started)}.json`, Buffer.from(JSON.stringify({ at: started.toISOString(), error: String((error as Error).message || error).replace(/postgres(ql)?:\/\/\S+/g, "[redacted]") })), "application/json").catch(() => {});
      throw error;
    }
  } finally { await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {}); lock.release(); }
}

/** Delete snapshots outside the retention policy. Only complete snapshots (with a manifest) count; incomplete ones older than a day are removed. */
export async function prune(store: RecoveryStore, now: Date): Promise<number> {
  const keys = await store.list("snapshots/");
  const dirs = new Map<string, string[]>();
  for (const k of keys) { const d = k.split("/").slice(0, 2).join("/"); dirs.set(d, [...(dirs.get(d) || []), k]); }
  const complete = [...dirs.keys()].filter((d) => dirs.get(d)!.includes(`${d}/manifest.json`));
  const keep = retentionKeep(complete.map((d) => parseStamp(d.split("/")[1])), now);
  let removed = 0;
  for (const [d, files] of dirs) {
    const stamp = parseStamp(d.split("/")[1]);
    const isComplete = complete.includes(d);
    const drop = isComplete ? !keep.has(stamp.toISOString()) : now.getTime() - stamp.getTime() > 24 * 3_600_000;
    if (drop) { for (const f of files) await store.remove(f); removed++; }
  }
  return removed;
}

export async function latestSnapshot(store: RecoveryStore, prefix?: string): Promise<{ prefix: string; manifest: Manifest }> {
  let p = prefix;
  if (!p) { const l = await store.get("latest.json"); if (!l) throw new Error("No recovery point found (latest.json is missing)."); p = JSON.parse(Buffer.from(l).toString()).prefix as string; }
  const m = await store.get(`${p}/manifest.json`);
  if (!m) throw new Error(`Snapshot ${p} has no manifest and is incomplete.`);
  return { prefix: p, manifest: JSON.parse(Buffer.from(m).toString()) };
}
