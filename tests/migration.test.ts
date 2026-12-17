// Applies the real migrations to a database that already holds legacy-shaped data, to prove the change is additive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dryRun, format } from "../scripts/onboarding-dry-run";
import { listingForm, makeApp, makeListing, makeUser, migrationNames, readMigration, startDatabase } from "./support/harness";

const NEW = "20261212100000_onboarding_applications";
const TABLES = ["users", "listings", "listing_files", "enquiries", "favourites", "payments", "surveyors", "survey_requests", "tickets", "ticket_messages", "audit_log", "email_verifications"];

test("the onboarding migration only creates tables, and the later password-reset migration only adds one table", () => {
  assert.ok(migrationNames().includes(NEW));
  assert.equal(migrationNames().at(-1), "20261217100000_vehicle_classes_samples");
  const reset = readMigration("20261214100000_password_reset");
  assert.doesNotMatch(reset, /\b(DROP|TRUNCATE|DELETE|UPDATE|INSERT|ALTER)\b/i);
  assert.deepEqual([...reset.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]), ["password_resets"]);
  const sql = readMigration(NEW);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"?\w+"?\s+SET|ALTER\s+TABLE\s+"(users|listings|payments|surveyors|enquiries))\b/i);
  assert.equal([...sql.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]).sort().join(), "application_documents,application_events,seller_applications,surveyor_applications");
  assert.doesNotMatch(sql, /INSERT\s+INTO/i, "the migration must not create approvals for anyone");
});

test("existing data survives the migration untouched, gets no approvals, and a dry run reports it beforehand", async () => {
  const db = await startDatabase({ upTo: "20261211200000_kcb_payments" });
  try {
    const admin = await makeUser(db.prisma, "admin"), seller = await makeUser(db.prisma, "seller"), buyer = await makeUser(db.prisma, "buyer");
    const verified = await makeUser(db.prisma, "surveyor"), lapsed = await makeUser(db.prisma, "surveyor"), noEmail = await db.prisma.user.create({ data: { name: "Phone Only", phone: "254700000001", password_hash: "x", role: "seller" } });
    await db.prisma.user.create({ data: { name: "Odd Role", email: "odd@example.test", password_hash: "x", role: "moderator" } });
    const stray = await makeUser(db.prisma, "surveyor"); // surveyor role, no profile row
    await db.prisma.surveyor.createMany({ data: [
      { user_id: verified.id, license_no: "LSK/10", verified: true, sub_until: new Date(Date.now() + 5 * 86_400_000) },
      { user_id: lapsed.id, license_no: "lsk/10 ", verified: true, sub_until: new Date(Date.now() - 86_400_000) },
    ] });
    const live = await makeListing(db.prisma, seller.id), unpaid = await makeListing(db.prisma, seller.id, { status: "unpaid", expires_at: null });
    await db.prisma.enquiry.create({ data: { listing_id: live.id, buyer_id: buyer.id, message: "Is it available?" } });
    await db.prisma.payment.create({ data: { user_id: seller.id, kind: "listing", ref_id: unpaid.id, amount: 400, phone: "254712345678", status: "pending" } });
    await db.prisma.emailVerification.create({ data: { email: "old@example.test", name: "Old Row", password_hash: "x", role: "seller", code_hash: "x", expires_at: new Date(Date.now() + 1e6), resend_after: new Date() } });

    // Dry run BEFORE migrating: only pre-migration tables, SELECT only.
    const statements: string[] = [];
    const report = await dryRun(async (sql) => { statements.push(sql); return (await db.pg.query(sql)).rows as any; });
    assert.ok(statements.every((s) => /^\s*SELECT\b/i.test(s)), "dry run is read-only");
    assert.ok(statements.every((s) => !/application/i.test(s)), "dry run works before the new tables exist");
    assert.equal(report.legacySellers.total, 2); assert.equal(report.legacySellers.withLiveListings, 1); assert.equal(report.legacySellers.withOpenListings, 1); assert.equal(report.legacySellers.withPendingPayment, 1);
    assert.equal(report.legacySurveyors.total, 3); assert.equal(report.legacySurveyors.withProfile, 2); assert.equal(report.legacySurveyors.verifiedByOldCheck, 2);
    assert.equal(report.legacySurveyors.verifiedAndSubscribed, 1); assert.equal(report.legacySurveyors.verifiedSubscriptionExpired, 1);
    assert.equal(report.pendingSignups.verificationRowsAskingForPrivilegedRole, 1);
    assert.deepEqual(report.exceptions.cannotApplyNoEmail, [noEmail.id]);
    assert.deepEqual(report.exceptions.surveyorRoleWithoutProfile, [stray.id]);
    assert.deepEqual(report.exceptions.duplicateLicenceNumbers.sort(), [verified.id, lapsed.id].sort());
    assert.equal(report.exceptions.unknownRoles.length, 1);
    assert.equal(report.policyImpact.enforce.surveyorsLeavingDirectory, 1);
    const text = format(report);
    assert.doesNotMatch(text, /@example\.test|Phone Only|2547/, "the report contains ids and counts only");

    const snapshot = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, JSON.stringify((await db.pg.query(`SELECT * FROM "${t}" ORDER BY 1`)).rows)])));
    const before = await snapshot();
    await db.pg.exec(readMigration(NEW));
    assert.deepEqual(await snapshot(), before, "every existing row is byte-for-byte unchanged");
    for (const table of ["seller_applications", "surveyor_applications", "application_documents", "application_events"])
      assert.equal(Number(((await db.pg.query(`SELECT count(*) n FROM "${table}"`)).rows[0] as any).n), 0, `${table} starts empty`);

    // Legacy accounts keep working through the default grace policy, with no approval rows.
    const ctx = makeApp(db.prisma);
    const me = await (await ctx.as(seller.id, "/api/auth/me")).json() as any;
    assert.deepEqual([me.user.capabilities.seller.level, me.user.capabilities.seller.status, me.user.capabilities.seller.canOperate], ["legacy", "not_started", true]);
    assert.equal((await ctx.as(seller.id, "/api/listings/mine")).status, 200);
    assert.equal((await ctx.as(seller.id, "/api/listings", { method: "POST", body: listingForm() })).status, 201);
    const directory = await (await ctx.as(null, "/api/surveyors")).json() as any;
    assert.equal(directory.surveyors.length, 1);
    assert.equal(await db.prisma.sellerApplication.count(), 0);
    assert.equal(await db.prisma.surveyorApplication.count(), 0);
    assert.equal((await ctx.as(admin.id, "/api/admin/stats")).status, 200);
  } finally { await db.close(); }
});

// The in-process PGlite socket drops the client connection after any SQL error (real PostgreSQL does not),
// so each expected error is followed by a throw-away ping that lets the pool reconnect.
async function rejection(db: Awaited<ReturnType<typeof startDatabase>>, work: Promise<unknown>, pattern: RegExp, message: string) {
  await assert.rejects(work, pattern, message);
  for (let i = 0; i < 3; i++) { try { await db.prisma.$queryRaw`SELECT 1`; return; } catch { /* reconnecting */ } }
}

test("database constraints back up the application rules", async () => {
  const db = await startDatabase();
  try {
    const user = await makeUser(db.prisma);
    await db.prisma.sellerApplication.create({ data: { user_id: user.id } });
    await rejection(db, db.prisma.sellerApplication.create({ data: { user_id: user.id } }), /Unique|unique/, "one application per user");
    await rejection(db, db.prisma.$executeRawUnsafe(`UPDATE seller_applications SET status = 'god_mode'`), /check|violat/i, "unknown statuses are rejected");
    await rejection(db, db.prisma.$executeRawUnsafe(`INSERT INTO application_events (action) VALUES ('orphan')`), /check|violat/i, "an event must belong to exactly one application");
    const app = await db.prisma.sellerApplication.findFirstOrThrow();
    await db.prisma.applicationDocument.create({ data: { seller_application_id: app.id, kind: "gov_id", object_key: "private/onboarding/seller/a.pdf", content_type: "application/pdf", size_bytes: 1 } });
    await rejection(db, db.prisma.applicationDocument.create({ data: { seller_application_id: app.id, kind: "gov_id", object_key: "private/onboarding/seller/b.pdf", content_type: "application/pdf", size_bytes: 1 } }), /Unique|unique/, "one document per kind");
    await rejection(db, db.prisma.user.delete({ where: { id: user.id } }), /foreign key|constraint|Foreign/i, "deleting a user cannot erase the audit trail");
  } finally { await db.close(); }
});

test("prisma/schema.prisma and the migration describe the same columns", async () => {
  const db = await startDatabase();
  try {
    const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
    for (const [model, table] of [["SellerApplication", "seller_applications"], ["SurveyorApplication", "surveyor_applications"], ["ApplicationDocument", "application_documents"], ["ApplicationEvent", "application_events"]]) {
      const body = new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`).exec(schema)![1];
      const scalars = body.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 2 && !p[0].startsWith("@") && !p[0].startsWith("//") && /^(Int|String|DateTime|Boolean)\??$/.test(p[1])).map((p) => p[0]).sort();
      const columns = (await db.pg.query(`SELECT column_name FROM information_schema.columns WHERE table_name = '${table}'`)).rows.map((r: any) => r.column_name).sort();
      assert.deepEqual(columns, scalars, table);
    }
  } finally { await db.close(); }
});
