// Logical backup, restore, copy and verification for the DingaSoko PostgreSQL database.
// Works on any PostgreSQL (local, Neon, Prisma Postgres). Data moves as JSON rows and is rebuilt with json_populate_recordset,
// so Postgres itself converts every value back to its column type. Nothing here ever drops, truncates or resets a table.
import { createGzip, gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export const EXCLUDED = new Set(["_prisma_migrations"]); // schema history is recreated by `prisma migrate deploy`
const BATCH = 500;
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

export type TableInfo = { name: string; pk: string[] };

/** Tables in dependency order (parents first), with primary key columns. */
export async function listTables(db: Pool | PoolClient): Promise<TableInfo[]> {
  const t = await db.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname`);
  const names: string[] = t.rows.map((r) => r.name).filter((n) => !EXCLUDED.has(n));
  const pks = await db.query(`SELECT c.relname AS tbl, a.attname AS col, array_position(i.indkey::int2[], a.attnum) AS pos FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum = ANY(i.indkey) WHERE i.indisprimary AND n.nspname='public' ORDER BY c.relname, pos`);
  const pkOf = new Map<string, string[]>();
  for (const r of pks.rows) pkOf.set(r.tbl, [...(pkOf.get(r.tbl) || []), r.col]);
  const fks = await db.query(`SELECT child.relname AS child, parent.relname AS parent FROM pg_constraint k JOIN pg_class child ON child.oid=k.conrelid JOIN pg_class parent ON parent.oid=k.confrelid JOIN pg_namespace n ON n.oid=child.relnamespace WHERE k.contype='f' AND n.nspname='public'`);
  const deps = new Map<string, Set<string>>(names.map((n) => [n, new Set()]));
  for (const r of fks.rows) if (r.child !== r.parent && deps.has(r.child) && deps.has(r.parent)) deps.get(r.child)!.add(r.parent);
  const ordered: string[] = [], done = new Set<string>();
  while (ordered.length < names.length) {
    const ready = names.filter((n) => !done.has(n) && [...deps.get(n)!].every((p) => done.has(p)));
    if (!ready.length) throw new Error("Foreign keys form a cycle; cannot order tables for restore.");
    for (const n of ready) { ordered.push(n); done.add(n); }
  }
  return ordered.map((name) => {
    const pk = pkOf.get(name);
    if (!pk?.length) throw new Error(`Table ${name} has no primary key; refusing to back it up without a stable order.`);
    return { name, pk };
  });
}

/** Stream a table as JSON rows in primary-key order. */
export async function* readRows(db: Pool | PoolClient, t: TableInfo): AsyncGenerator<Record<string, unknown>[]> {
  const order = t.pk.map(q).join(", ");
  let offset = 0;
  for (;;) {
    const r = await db.query(`SELECT row_to_json(t)::text AS j FROM (SELECT * FROM ${q(t.name)} ORDER BY ${order} LIMIT ${BATCH} OFFSET ${offset}) t`);
    if (!r.rows.length) return;
    yield r.rows.map((x) => JSON.parse(x.j));
    offset += BATCH;
    if (r.rows.length < BATCH) return;
  }
}

export async function writeRows(db: PoolClient, table: string, rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += BATCH)
    await db.query(`INSERT INTO ${q(table)} SELECT * FROM json_populate_recordset(null::${q(table)}, $1::json)`, [JSON.stringify(rows.slice(i, i + BATCH))]);
}

/** After explicit ids were inserted, move every serial/identity sequence past the largest id. */
export async function fixSequences(db: PoolClient) {
  const cols = await db.query(`SELECT c.relname AS tbl, a.attname AS col, pg_get_serial_sequence(quote_ident(c.relname), a.attname) AS seq FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`);
  for (const r of cols.rows) if (r.seq) await db.query(`SELECT setval($1, COALESCE((SELECT MAX(${q(r.col)}) FROM ${q(r.tbl)}), 0) + 1, false)`, [r.seq]);
}

export async function isEmpty(db: Pool | PoolClient, tables: TableInfo[]) {
  for (const t of tables) if ((await db.query(`SELECT 1 FROM ${q(t.name)} LIMIT 1`)).rows.length) return false;
  return true;
}

export async function migrationNames(db: Pool | PoolClient): Promise<string[]> {
  try { return (await db.query(`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`)).rows.map((r) => r.migration_name); }
  catch { return []; }
}

/* ---------- object keys the database refers to ---------- */
export async function referencedObjectKeys(db: Pool | PoolClient): Promise<string[]> {
  const keys = new Set<string>();
  for (const sql of [`SELECT filename AS k FROM listing_files`, `SELECT object_key AS k FROM application_documents`])
    for (const r of (await db.query(sql)).rows) if (r.k) keys.add(r.k);
  return [...keys].sort();
}

/* ---------- snapshot ---------- */
export type Manifest = {
  version: 1; startedAt: string; finishedAt: string; migrations: string[];
  tables: { name: string; rows: number; sha256: string; file: string }[]; objects?: { referenced: number; copied: number; missing: string[] };
};
export type FileSink = { put(path: string, bytes: Uint8Array, contentType?: string): Promise<void> };
export type FileSource = { get(path: string): Promise<Uint8Array | null> };

/** Read every table inside one REPEATABLE READ, READ ONLY transaction so the snapshot is internally consistent. */
export async function snapshot(pool: Pool, sink: FileSink, prefix: string, now: () => Date = () => new Date()): Promise<Manifest> {
  const client = await pool.connect();
  const startedAt = now().toISOString();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = await listTables(client);
    const out: Manifest["tables"] = [];
    for (const t of tables) {
      const lines: string[] = []; let rows = 0;
      for await (const batch of readRows(client, t)) for (const row of batch) { lines.push(JSON.stringify(row)); rows++; }
      const gz = gzipSync(Buffer.from(lines.join("\n") + (lines.length ? "\n" : "")));
      const file = `${prefix}/${t.name}.ndjson.gz`;
      await sink.put(file, gz, "application/gzip");
      out.push({ name: t.name, rows, sha256: createHash("sha256").update(gz).digest("hex"), file });
    }
    const migrations = await migrationNames(client);
    await client.query("COMMIT");
    const manifest: Manifest = { version: 1, startedAt, finishedAt: now().toISOString(), migrations, tables: out };
    return manifest; // the caller writes manifest.json last: a snapshot without a manifest is incomplete and ignored
  } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
  finally { client.release(); }
}

/** Load a snapshot into an EMPTY database whose schema is already migrated. All-or-nothing. */
export async function restoreSnapshot(pool: Pool, source: FileSource, manifest: Manifest, opts: { allowNonEmpty?: boolean } = {}) {
  const client = await pool.connect();
  try {
    const tables = await listTables(client);
    const known = new Set(tables.map((t) => t.name));
    for (const t of manifest.tables) if (!known.has(t.name)) throw new Error(`Target schema has no table ${t.name}; run prisma migrate deploy on the target first.`);
    const have = await migrationNames(client);
    const missing = manifest.migrations.filter((m) => !have.includes(m));
    if (missing.length) throw new Error(`Target is missing migrations: ${missing.join(", ")}. Run prisma migrate deploy on the target first.`);
    if (!opts.allowNonEmpty && !(await isEmpty(client, tables))) throw new Error("Target database is not empty. Restore into a new, empty Neon branch or database.");
    await client.query("BEGIN");
    const byName = new Map(manifest.tables.map((t) => [t.name, t]));
    for (const t of tables) {
      const entry = byName.get(t.name); if (!entry) continue;
      const gz = await source.get(entry.file);
      if (!gz) throw new Error(`Snapshot file is missing: ${entry.file}`);
      if (createHash("sha256").update(gz).digest("hex") !== entry.sha256) throw new Error(`Snapshot file failed its checksum: ${entry.file}`);
      const text = gunzipSync(gz).toString("utf8");
      const rows = text ? text.trim().split("\n").map((l) => JSON.parse(l)) : [];
      if (rows.length !== entry.rows) throw new Error(`Row count mismatch in ${entry.file}`);
      await writeRows(client, t.name, rows);
    }
    await fixSequences(client);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
  finally { client.release(); }
}

/* ---------- verification and copy ---------- */
export type TableSummary = { name: string; rows: number; checksum: string };
/** Row counts plus an order-stable checksum of every row, computed by the database. */
export async function summarize(pool: Pool): Promise<TableSummary[]> {
  const client = await pool.connect();
  try {
    const tables = await listTables(client);
    const out: TableSummary[] = [];
    for (const t of tables) {
      const order = t.pk.map(q).join(", ");
      const r = await client.query(`SELECT count(*)::int AS n, md5(COALESCE(string_agg(row_to_json(t)::text, '|' ORDER BY ${order}), '')) AS h FROM ${q(t.name)} t`);
      out.push({ name: t.name, rows: r.rows[0].n, checksum: r.rows[0].h });
    }
    return out;
  } finally { client.release(); }
}
export function compareSummaries(a: TableSummary[], b: TableSummary[]): string[] {
  const problems: string[] = []; const bm = new Map(b.map((t) => [t.name, t]));
  for (const t of a) {
    const o = bm.get(t.name);
    if (!o) problems.push(`${t.name}: missing in target`);
    else if (o.rows !== t.rows) problems.push(`${t.name}: ${t.rows} rows in source, ${o.rows} in target`);
    else if (o.checksum !== t.checksum) problems.push(`${t.name}: same row count but contents differ`);
  }
  return problems;
}
/** Sequences must hand out ids larger than any stored id. */
export async function checkSequences(pool: Pool): Promise<string[]> {
  const problems: string[] = [];
  const cols = await pool.query(`SELECT c.relname AS tbl, a.attname AS col, pg_get_serial_sequence(quote_ident(c.relname), a.attname) AS seq FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`);
  for (const r of cols.rows) {
    if (!r.seq) continue;
    const max = (await pool.query(`SELECT COALESCE(MAX(${q(r.col)}),0)::bigint AS m FROM ${q(r.tbl)}`)).rows[0].m;
    const seq = (await pool.query(`SELECT last_value::bigint AS l, is_called AS c FROM ${r.seq}`)).rows[0];
    const next = BigInt(seq.l) + (seq.c ? 1n : 0n);
    if (next <= BigInt(max)) problems.push(`${r.tbl}.${r.col}: next id ${next} is not above the largest stored id ${max}`);
  }
  return problems;
}

/** Copy every row from source to an empty, migrated target in one transaction (the Neon migration path). Source is read in a read-only snapshot. */
export async function copyDatabase(source: Pool, target: Pool, opts: { allowNonEmpty?: boolean } = {}) {
  const read = await source.connect(), write = await target.connect();
  try {
    await read.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = await listTables(read);
    const targetTables = await listTables(write);
    const tn = new Set(targetTables.map((t) => t.name));
    for (const t of tables) if (!tn.has(t.name)) throw new Error(`Target schema has no table ${t.name}; run prisma migrate deploy on the target first.`);
    if (!opts.allowNonEmpty && !(await isEmpty(write, targetTables))) throw new Error("Target database is not empty.");
    await write.query("BEGIN");
    const counts: Record<string, number> = {};
    for (const t of tables) { counts[t.name] = 0; for await (const rows of readRows(read, t)) { await writeRows(write, t.name, rows); counts[t.name] += rows.length; } }
    await fixSequences(write);
    await write.query("COMMIT");
    await read.query("COMMIT");
    return counts;
  } catch (error) { await write.query("ROLLBACK").catch(() => {}); await read.query("ROLLBACK").catch(() => {}); throw error; }
  finally { read.release(); write.release(); }
}

/* ---------- retention ---------- */
/** Which snapshot timestamps to keep: all from the last `recentHours`, then one per hour for `hourlyHours`, then one per day for `dailyDays`. */
export function retentionKeep(stamps: Date[], now: Date, policy = { recentHours: 2, hourlyHours: 48, dailyDays: 30 }): Set<string> {
  const keep = new Set<string>(); const seenHour = new Set<string>(), seenDay = new Set<string>();
  const sorted = [...stamps].sort((a, b) => b.getTime() - a.getTime()); // newest first, so the newest in each bucket is kept
  if (sorted[0]) keep.add(sorted[0].toISOString()); // never prune the latest
  for (const s of sorted) {
    const age = (now.getTime() - s.getTime()) / 3_600_000, iso = s.toISOString();
    if (age <= policy.recentHours) keep.add(iso);
    else if (age <= policy.hourlyHours) { const k = iso.slice(0, 13); if (!seenHour.has(k)) { seenHour.add(k); keep.add(iso); } }
    else if (age <= policy.dailyDays * 24) { const k = iso.slice(0, 10); if (!seenDay.has(k)) { seenDay.add(k); keep.add(iso); } }
  }
  return keep;
}

export { createGzip };
