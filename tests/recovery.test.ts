// Backup, restore, copy and verify tooling, exercised against a REAL PostgreSQL server (not PGlite), because advisory
// locks, REPEATABLE READ snapshots and sequences must behave like production. Set RECOVERY_TEST_PG to an admin URL, e.g.
//   RECOVERY_TEST_PG=postgres://postgres@127.0.0.1:55432/postgres npm test
// Without it these tests are skipped (and reported as skipped). This is a local PostgreSQL 16, NOT Neon.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma-node/client";
import { makeApp, makeUser, makeListing, submitApplication, migrationNames, readMigration } from "./support/harness";
import { copyDatabase, summarize, compareSummaries, checkSequences, restoreSnapshot, snapshot, retentionKeep, referencedObjectKeys } from "../scripts/lib/dbtools";
import { runBackup, latestSnapshot, prune } from "../scripts/lib/recovery";
import { DirStore } from "../scripts/lib/store";
import { sameDatabase } from "../scripts/lib/cli";

const ADMIN = process.env.RECOVERY_TEST_PG;
const skip = ADMIN ? false : "RECOVERY_TEST_PG is not set";
const withDb = (base: string, name: string) => { const u = new URL(base); u.pathname = `/${name}`; return u.toString(); };
const made: string[] = [], pools: Pool[] = [];

async function newDatabase(migrated = true) {
  const name = `drill_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const admin = new Pool({ connectionString: ADMIN, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`); await admin.end(); made.push(name);
  const url = withDb(ADMIN!, name), pool = new Pool({ connectionString: url, max: 4 });
  pool.on("error", () => {}); pools.push(pool);
  if (migrated) {
    await pool.query(`CREATE TABLE _prisma_migrations (migration_name text primary key, finished_at timestamptz)`);
    for (const m of migrationNames()) { await pool.query(readMigration(m)); await pool.query(`INSERT INTO _prisma_migrations VALUES ($1, now())`, [m]); }
  }
  return { url, pool, name };
}

async function seeded() {
  const db = await newDatabase();
  const prisma = new PrismaClient({ adapter: new PrismaPg(db.pool) });
  const ctx = makeApp(prisma);
  const admin = await makeUser(prisma, "admin"), seller = await makeUser(prisma, "seller"), buyer = await makeUser(prisma, "buyer"), surveyor = await makeUser(prisma, "buyer");
  const listing = await makeListing(prisma, seller.id);
  await prisma.listingFile.create({ data: { listing_id: listing.id, kind: "photo", filename: "public/listings/synthetic-1.jpg", original_name: "a.jpg" } });
  await prisma.enquiry.create({ data: { listing_id: listing.id, buyer_id: buyer.id, message: "Is the access road open all year?" } });
  await prisma.favourite.create({ data: { user_id: buyer.id, listing_id: listing.id } });
  await prisma.payment.create({ data: { user_id: seller.id, kind: "listing", ref_id: listing.id, amount: 1000, phone: "254700000000", status: "paid", provider: "kcb", checkout_id: "ws_CO_drill_1", receipt: "RCPT-DRILL-1", completed_at: new Date("2026-12-01T08:00:00Z") } });
  const ticket = await prisma.ticket.create({ data: { name: "Synthetic", subject: "Help", email: "s@example.test" } });
  await prisma.ticketMessage.create({ data: { ticket_id: ticket.id, sender: "user", body: "Hello" } });
  await prisma.auditLog.create({ data: { actor_id: admin.id, action: "drill.seed", detail: "synthetic" } });
  const res = await submitApplication(ctx, seller.id, "seller"); assert.equal(res.status, 200);
  const res2 = await submitApplication(ctx, surveyor.id, "surveyor"); assert.equal(res2.status, 200);
  return { ...db, prisma, ids: { admin: admin.id, seller: seller.id, buyer: buyer.id } };
}
const tmp = () => mkdtempSync(join(tmpdir(), "drill-"));

test.after(async () => {
  if (!ADMIN) return;
  for (const p of pools) await p.end().catch(() => {});
  const admin = new Pool({ connectionString: ADMIN, max: 1 });
  for (const n of made) await admin.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`).catch(() => {});
  await admin.end();
});

test("recovery drill: backup, restore into an isolated empty database, everything matches", { skip }, async () => {
  const src = await seeded(), dir = tmp(), store = new DirStore(dir);
  const before = await summarize(src.pool);
  assert.ok(before.length >= 15, "all application tables are included");
  assert.ok(!before.some((t) => t.name === "_prisma_migrations"));
  const result = await runBackup(src.pool, store);
  assert.equal(result.status, "ok");
  const { prefix, manifest } = await latestSnapshot(store);
  assert.ok(manifest.migrations.length >= 4);
  assert.ok(readdirSync(join(dir, prefix)).includes("manifest.json"));

  const target = await newDatabase();
  await restoreSnapshot(target.pool, store, manifest);
  assert.deepEqual(compareSummaries(before, await summarize(target.pool)), [], "counts and row checksums are identical (ids, timestamps, payment refs)");
  assert.deepEqual(await checkSequences(target.pool), []);
  // Sequences were advanced: a new row in the restored copy must not collide with an existing id.
  const tp = new PrismaClient({ adapter: new PrismaPg(target.pool) });
  const fresh = await makeUser(tp, "buyer");
  const maxBefore = Math.max(...(await src.pool.query("SELECT id FROM users")).rows.map((r) => r.id));
  assert.ok(fresh.id > maxBefore);
  // File keys survive, so the same R2 objects keep working.
  assert.deepEqual(await referencedObjectKeys(target.pool), await referencedObjectKeys(src.pool));
  assert.ok((await referencedObjectKeys(target.pool)).some((k) => k.startsWith("private/onboarding/")));
  // The source was only read.
  assert.deepEqual(compareSummaries(before, await summarize(src.pool)), []);
  rmSync(dir, { recursive: true, force: true });
});

test("restore refuses a non-empty target, a tampered file, and is all-or-nothing", { skip }, async () => {
  const src = await seeded(), dir = tmp(), store = new DirStore(dir);
  await runBackup(src.pool, store);
  const { prefix, manifest } = await latestSnapshot(store);
  await assert.rejects(restoreSnapshot(src.pool, store, manifest), /not empty/);

  const target = await newDatabase();
  const victim = manifest.tables.find((t) => t.name === "payments")!;
  await store.put(victim.file, Buffer.from("tampered"));
  await assert.rejects(restoreSnapshot(target.pool, store, manifest), /checksum/);
  const counts = (await summarize(target.pool)).reduce((n, t) => n + t.rows, 0);
  assert.equal(counts, 0, "a failed restore leaves the target empty");

  const unmigrated = await newDatabase(false);
  await assert.rejects(restoreSnapshot(unmigrated.pool, store, manifest), /no table|missing migrations/);
  void prefix; rmSync(dir, { recursive: true, force: true });
});

test("copy to a new database reproduces everything and verify detects drift", { skip }, async () => {
  const src = await seeded(), target = await newDatabase();
  const before = await summarize(src.pool);
  const counts = await copyDatabase(src.pool, target.pool);
  assert.ok(counts.users >= 4 && counts.payments === 1 && counts.application_documents >= 3);
  assert.deepEqual(compareSummaries(before, await summarize(target.pool)), []);
  assert.deepEqual(await checkSequences(target.pool), []);
  await assert.rejects(copyDatabase(src.pool, target.pool), /not empty/);
  assert.deepEqual(compareSummaries(before, await summarize(src.pool)), [], "source untouched");
  // Drift: a changed row with the same count must be caught by the checksum.
  await target.pool.query("UPDATE payments SET amount = amount + 1");
  assert.match(compareSummaries(before, await summarize(target.pool)).join(), /payments: same row count but contents differ/);
  // Sequence drift: a sequence left behind would hand out an existing id.
  await target.pool.query("SELECT setval(pg_get_serial_sequence('users','id'), 1, false)");
  assert.match((await checkSequences(target.pool)).join(), /users\.id/);
});

test("overlapping runs are skipped by the advisory lock, and the next run succeeds", { skip }, async () => {
  const src = await seeded(), store = new DirStore(tmp());
  const other = await src.pool.connect();
  await other.query("SELECT pg_advisory_lock(7340001)"); // another backup process holds the lock
  const skipped = await runBackup(src.pool, store);
  assert.equal(skipped.status, "skipped");
  assert.equal((await store.list("snapshots/")).length, 0);
  await other.query("SELECT pg_advisory_unlock(7340001)"); other.release();
  assert.equal((await runBackup(src.pool, store)).status, "ok");
});

test("a failed run is recorded without secrets, leaves no manifest, and keeps the previous latest pointer", { skip }, async () => {
  const src = await seeded(), dir = tmp(), store = new DirStore(dir);
  await runBackup(src.pool, store);
  const first = (await latestSnapshot(store)).prefix;
  const failing = Object.create(store) as DirStore;
  failing.put = async (p: string, bytes: Uint8Array) => { if (p.includes("/payments.")) throw new Error("disk full postgres://user:pw@host/db"); return store.put(p, bytes); };
  await assert.rejects(runBackup(src.pool, failing, () => new Date(Date.now() + 60_000)), /disk full/);
  const failures = await store.list("failures/");
  assert.equal(failures.length, 1);
  const record = Buffer.from((await store.get(failures[0]))!).toString();
  assert.ok(record.includes("[redacted]") && !record.includes("pw@host"));
  assert.equal((await latestSnapshot(store)).prefix, first, "latest still points at the last complete snapshot");
  const incomplete = (await store.list("snapshots/")).filter((k) => !k.endsWith("manifest.json") && !k.startsWith(first));
  assert.ok(incomplete.length > 0 && !(await store.get(incomplete[0].replace(/[^/]+$/, "manifest.json"))), "incomplete snapshot has no manifest and is never used");
  rmSync(dir, { recursive: true, force: true });
});

test("a backup is one consistent snapshot even while writes continue", { skip }, async () => {
  const src = await seeded(), store = new DirStore(tmp());
  const writer = new Pool({ connectionString: src.url, max: 1 });
  let stop = false;
  const churn = (async () => { while (!stop) { await writer.query("INSERT INTO audit_log (action, detail) VALUES ('churn','x')"); } })();
  const manifest = await snapshot(src.pool, store, "snapshots/consistency");
  stop = true; await churn; await writer.end();
  const rows = manifest.tables.find((t) => t.name === "audit_log")!.rows;
  assert.ok(rows >= 1);
  const target = await newDatabase();
  const full = { ...manifest };
  await restoreSnapshot(target.pool, store, full);
  assert.equal((await target.pool.query("SELECT count(*)::int n FROM audit_log")).rows[0].n, rows, "restored count equals the manifest, not the live table");
});

test("retention keeps recent points densely, then hourly, then daily, and never the only latest one", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const stamps: Date[] = [];
  for (let m = 0; m < 60 * 24 * 3; m += 4) stamps.push(new Date(now.getTime() - m * 60_000)); // every 4 minutes for 3 days
  const keep = retentionKeep(stamps, now);
  const within2h = stamps.filter((s) => now.getTime() - s.getTime() <= 2 * 3_600_000).length;
  assert.ok(keep.size < stamps.length / 4 && keep.size >= within2h);
  assert.ok(keep.has(stamps[0].toISOString()));
  assert.deepEqual([...retentionKeep([], now)], []);
  assert.equal(retentionKeep([new Date("2020-01-01T00:00:00Z")], now).size, 1, "the latest is always kept");
});

test("prune removes only snapshots outside the policy and stale incomplete ones", async () => {
  const dir = tmp(), store = new DirStore(dir), now = new Date("2026-12-14T12:00:00Z");
  const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, "-");
  const put = async (d: Date, complete: boolean) => { const p = `snapshots/${stamp(d)}`; await store.put(`${p}/users.ndjson.gz`, Buffer.from("x")); if (complete) await store.put(`${p}/manifest.json`, Buffer.from("{}")); return p; };
  const recent = await put(new Date(now.getTime() - 10 * 60_000), true);
  const staleIncomplete = await put(new Date(now.getTime() - 3 * 86_400_000), false);
  const freshIncomplete = await put(new Date(now.getTime() - 5 * 60_000), false);
  const a = await put(new Date("2026-12-10T10:05:00Z"), true), b = await put(new Date("2026-12-10T10:45:00Z"), true); // same day, older than 48h → one kept
  await prune(store, now);
  const left = new Set((await store.list("snapshots/")).map((k) => k.split("/").slice(0, 2).join("/")));
  assert.ok(left.has(recent) && left.has(freshIncomplete) && !left.has(staleIncomplete));
  assert.equal([a, b].filter((p) => left.has(p)).length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test("database identity comparison ignores the Neon pooler suffix, user and query", () => {
  assert.ok(sameDatabase("postgres://u:p@ep-cool-123-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require", "postgres://x:y@ep-cool-123.eu-central-1.aws.neon.tech/neondb"));
  assert.ok(!sameDatabase("postgres://u:p@ep-a.neon.tech/neondb", "postgres://u:p@ep-b.neon.tech/neondb"));
  assert.ok(!sameDatabase("postgres://u:p@ep-a.neon.tech/neondb", "postgres://u:p@ep-a.neon.tech/rehearsal"));
});

test("CLI: backup writes a recovery point, restore refuses the live database and restores into a new one", { skip }, async () => {
  const src = await seeded(), target = await newDatabase(), dir = tmp();
  await src.prisma.$disconnect();
  const env = { ...process.env, DIRECT_DATABASE_URL: src.url, DATABASE_URL: src.url, BACKUP_DIR: dir, NODE_ENV: "test" };
  const run = (script: string, extra: Record<string, string> = {}, args: string[] = []) => spawnSync(process.execPath, ["--import", "tsx", script, ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000 });
  const backup = run("scripts/backup.ts");
  assert.equal(backup.status, 0, backup.stderr); assert.match(backup.stdout, /backup ok/);
  const refuse = run("scripts/restore.ts", { RESTORE_DATABASE_URL: src.url });
  assert.equal(refuse.status, 1); assert.match(refuse.stderr, /refusing/);
  const refusePooled = run("scripts/restore.ts", { RESTORE_DATABASE_URL: src.url.replace("127.0.0.1", "127.0.0.1") });
  assert.equal(refusePooled.status, 1);
  const restore = run("scripts/restore.ts", { RESTORE_DATABASE_URL: target.url });
  assert.equal(restore.status, 0, restore.stderr); assert.match(restore.stdout, /restore ok/);
  const verify = run("scripts/db-tool.ts", { SOURCE_DATABASE_URL: src.url, TARGET_DATABASE_URL: target.url }, ["verify"]);
  assert.equal(verify.status, 0, verify.stdout + verify.stderr); assert.match(verify.stdout, /verify ok/);
  const same = run("scripts/db-tool.ts", { SOURCE_DATABASE_URL: src.url, TARGET_DATABASE_URL: src.url }, ["copy"]);
  assert.equal(same.status, 2);
  const noUrl = run("scripts/backup.ts", { DIRECT_DATABASE_URL: "", DATABASE_URL: "" });
  assert.equal(noUrl.status, 1);
  const noBucket = run("scripts/backup.ts", { BACKUP_DIR: "", BACKUP_S3_BUCKET: "" });
  assert.equal(noBucket.status, 1); assert.ok(!noBucket.stderr.includes(src.url));
  rmSync(dir, { recursive: true, force: true });
});
