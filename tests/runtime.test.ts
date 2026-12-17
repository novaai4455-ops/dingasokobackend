// Render-style Node runtime: real HTTP server process, real Prisma client against PGlite (local Postgres, not Neon),
// the real S3 client against a local fake S3 (not Cloudflare R2). Email, Turnstile and KCB are not contacted.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { SignJWT } from "jose";
import { startDatabase, SECRET, makeUser, pdf, png } from "./support/harness";
import { startFakeS3 } from "./support/fakes3";
import { S3ObjectStore, resolveClientIp, peerIp, memoryLimiter, isDatabaseUnavailable } from "../src/runtime";
import { validateConfig } from "../src/config";
import { buildFetch } from "../src/node";
import { staticFrom } from "../src/static";
import { PAIRS } from "../scripts/sync-shared.mjs";
import { readFileSync } from "node:fs";

const PUBLIC_DIR = path.resolve(import.meta.dirname, "../public");
let db: Awaited<ReturnType<typeof startDatabase>>, s3: Awaited<ReturnType<typeof startFakeS3>>, store: S3ObjectStore;
const ENV = { NODE_ENV: "production", JWT_SECRET: SECRET, PAYMENT_MODE: "disabled", PUBLIC_SITE_URL: "https://shamba.example.test", ADMIN_PUBLIC_URL: "https://admin.example.test", TRUSTED_PROXY_HOPS: "1", TURNSTILE_SECRET_KEY: "t", RESEND_API_KEY: "r", EMAIL_FROM: "hello@example.test", EMAIL_FROM_NAME: "Shamba Soko" };
const cookie = async (uid: number) => `ss_token=${await new SignJWT({ uid }).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(SECRET))}`;

before(async () => {
  db = await startDatabase();
  s3 = await startFakeS3();
  store = new S3ObjectStore({ endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: "test", secretAccessKey: "test" });
});
after(async () => { await db.close(); await s3.close(); });

const handle = () => ({ prisma: db.prisma, pool: null as any, ping: async () => true, close: async () => {} });
const appFetch = (env: Record<string, string | undefined> = {}) => buildFetch({ ...ENV, ...env }, { db: handle() as any, uploads: store }, PUBLIC_DIR);
const call = (fetcher: ReturnType<typeof appFetch>, urlPath: string, init: RequestInit & { cookie?: string; json?: unknown; xff?: string; headers?: Record<string, string> } = {}) => {
  const headers: Record<string, string> = { "X-Requested-With": "shamba", ...((init.headers as Record<string, string> | undefined) || {}) };
  if (init.cookie) headers.Cookie = init.cookie;
  if (init.xff) headers["X-Forwarded-For"] = init.xff;
  let body = init.body as any;
  if (init.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
  return fetcher(new Request("http://render.test" + urlPath, { ...init, headers, body, redirect: "manual" }));
};

/* ---------- units ---------- */
test("client address: trusted hops only, spoofed prefixes and cf-connecting-ip ignored", () => {
  assert.equal(resolveClientIp("9.9.9.9, 203.0.113.7", "10.0.0.1", 1), "203.0.113.7");
  assert.equal(resolveClientIp("6.6.6.6, 203.0.113.7, 10.1.1.1", "10.0.0.1", 2), "203.0.113.7");
  assert.equal(resolveClientIp("garbage<script>", "10.0.0.1", 1), "10.0.0.1");
  assert.equal(resolveClientIp("9.9.9.9", "10.0.0.1", 0), "10.0.0.1", "0 hops uses the socket and ignores the header");
  assert.equal(resolveClientIp(null, undefined, 1), "unknown");
  assert.equal(peerIp("1.1.1.1, 2.2.2.2", "x"), "2.2.2.2");
});
test("rate limiter: window, reset and bounded memory", async () => {
  let t = 0; const l = memoryLimiter(2, 60, 3, () => t);
  assert.equal((await l.limit({ key: "a" })).success, true); assert.equal((await l.limit({ key: "a" })).success, true);
  assert.equal((await l.limit({ key: "a" })).success, false);
  t = 61_000; assert.equal((await l.limit({ key: "a" })).success, true, "window resets");
  for (let i = 0; i < 50; i++) await l.limit({ key: "k" + i });
  assert.ok((await l.limit({ key: "again" })).success, "still works after hitting the key cap");
});
test("database-unavailable detection", () => {
  assert.equal(isDatabaseUnavailable(Object.assign(new Error("x"), { code: "ECONNREFUSED" })), true);
  assert.equal(isDatabaseUnavailable(Object.assign(new Error("x"), { code: "P1001" })), true);
  assert.equal(isDatabaseUnavailable(new Error("Connection terminated unexpectedly")), true);
  assert.equal(isDatabaseUnavailable(Object.assign(new Error("x"), { cause: Object.assign(new Error("y"), { code: "ETIMEDOUT" }) })), true);
  assert.equal(isDatabaseUnavailable(new Error("TypeError: x is undefined")), false);
  assert.equal(isDatabaseUnavailable(Object.assign(new Error("unique"), { code: "P2002" })), false);
});
test("startup validation: production rejects mock payments, missing storage and weak secrets without echoing values", () => {
  const good = { ...ENV, DATABASE_URL: "postgres://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require", R2_ACCOUNT_ID: "acct", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s", TURNSTILE_SITE_KEY: "t" };
  assert.deepEqual(validateConfig(good), []);
  const bad = validateConfig({ ...good, PAYMENT_MODE: "mock", JWT_SECRET: "short-secret-value", S3_BUCKET: undefined });
  assert.ok(bad.some((p) => /mock/.test(p)) && bad.some((p) => /JWT_SECRET/.test(p)) && bad.some((p) => /S3_BUCKET/.test(p)));
  assert.equal(bad.join(" ").includes("short-secret-value"), false);
  assert.ok(validateConfig({ ...good, PAYMENT_MODE: "kcb" }).some((p) => /KCB/.test(p)));
  assert.ok(validateConfig({ ...good, DATABASE_URL: "postgres://u:p@host/db?sslmode=disable" }).some((p) => /TLS/.test(p)));
});
test("shared assets copied into backend/public match the public site's files", () => {
  for (const [from, to] of PAIRS) assert.ok(readFileSync(path.resolve(import.meta.dirname, "../scripts", from)).equals(readFileSync(path.resolve(import.meta.dirname, "../scripts", to))), `${to} is out of date: run npm run sync:shared`);
});

/* ---------- S3-compatible storage over real HTTP ---------- */
test("S3 store keeps R2 key names, streams uploads, reports missing keys and deletes", async () => {
  const key = "public/abc-123.jpg";
  await store.put(key, new Response(new Uint8Array([1, 2, 3, 4])).body!, { httpMetadata: { contentType: "image/jpeg" } });
  assert.deepEqual([...s3.objects.get(key)!.bytes], [1, 2, 3, 4]);
  const got = await store.get(key);
  assert.equal(got!.httpMetadata!.contentType, "image/jpeg");
  assert.deepEqual([...new Uint8Array(await new Response(got!.body).arrayBuffer())], [1, 2, 3, 4]);
  assert.equal((await store.head(key))!.size, 4);
  assert.equal(await store.get("public/missing.jpg"), null);
  assert.equal(await store.head("public/missing.jpg"), null);
  await store.delete(key);
  assert.equal(s3.objects.has(key), false);
});

/* ---------- the app as Render runs it ---------- */
test("health: ok with a reachable database and no configuration details", async () => {
  const res = await call(appFetch(), "/healthz");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok", database: "ok" });
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal((await call(appFetch(), "/livez")).status, 200);
});
test("admin workspace: guest redirected, ordinary user denied, admin served, never cached", async () => {
  const f = appFetch();
  const admin = await makeUser(db.prisma, "admin"), member = await makeUser(db.prisma, "buyer");
  const guest = await call(f, "/admin");
  assert.equal(guest.status, 302); assert.equal(guest.headers.get("location"), "/admin/login?next=%2Fadmin");
  const denied = await call(f, "/admin", { cookie: await cookie(member.id) });
  assert.equal(denied.status, 403); assert.match(await denied.text(), /Administrators only/);
  const ok = await call(f, "/admin", { cookie: await cookie(admin.id) });
  assert.equal(ok.status, 200); assert.match(ok.headers.get("cache-control")!, /no-store/); assert.match(ok.headers.get("x-robots-tag")!, /noindex/);
  assert.match(await ok.text(), /id="panel"/);
  for (const asset of ["/admin/assets/admin.js", "/admin/assets/admin.css"]) {
    assert.equal((await call(f, asset)).status, 302, asset + " needs a session");
    assert.equal((await call(f, asset, { cookie: await cookie(member.id) })).status, 403);
    assert.equal((await call(f, asset, { cookie: await cookie(admin.id) })).status, 200);
  }
  assert.equal((await call(f, "/admin/login")).status, 200, "sign-in page is public");
  assert.equal((await call(f, "/admin/assets/login.js")).status, 200);
  assert.equal((await call(f, "/admin.html")).headers.get("location"), "/admin");
  assert.equal((await call(f, "/shared/css/style.css")).status, 200);
});
test("static serving cannot escape backend/public or reach source, config or private paths", async () => {
  const f = appFetch(); const admin = await makeUser(db.prisma, "admin"); const c = await cookie(admin.id);
  for (const evil of ["/shared/..%2f..%2fsrc%2fnode.ts", "/shared/../../package.json", "/admin/assets/..%2f..%2f..%2fpackage.json", "/shared/%2e%2e/%2e%2e/.env", "/admin/assets/%00.js"]) {
    const res = await call(f, evil, { cookie: c });
    assert.ok([301, 302, 400, 404].includes(res.status), `${evil} -> ${res.status}`);
    assert.doesNotMatch(await res.text().catch(() => ""), /DATABASE_URL|JWT_SECRET|import /);
  }
  assert.equal((await staticFrom(PUBLIC_DIR)("../package.json")), null);
  assert.equal((await staticFrom(PUBLIC_DIR)("shared/css/../../../package.json")), null);
});
test("admin APIs: guest 401, ordinary account 403, admin 200; same for the old file and document endpoints", async () => {
  const f = appFetch(); const admin = await makeUser(db.prisma, "admin"), member = await makeUser(db.prisma, "buyer");
  for (const p of ["/api/admin/stats", "/api/admin/users", "/api/admin/applications", "/api/admin/payments", "/api/admin/files/1", "/api/admin/applications/seller/1/documents/1"]) {
    assert.equal((await call(f, p)).status, 401, p);
    assert.equal((await call(f, p, { cookie: await cookie(member.id) })).status, 403, p);
  }
  const stats = await call(f, "/api/admin/stats", { cookie: await cookie(admin.id) });
  assert.equal(stats.status, 200); assert.equal(stats.headers.get("cache-control"), "no-store");
});
test("private identity documents: stored privately, never public, only the reviewer can read them, audited", async () => {
  const f = appFetch();
  const admin = await makeUser(db.prisma, "admin"), applicant = await makeUser(db.prisma, "buyer"), other = await makeUser(db.prisma, "buyer");
  const post = async (uid: number, p: string, init: any = {}) => call(f, p, { ...init, cookie: await cookie(uid) });
  assert.equal((await post(applicant.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Wanjiru Example Kamau", contact_phone: "0712345678", id_type: "national_id", consent: true } })).status, 200);
  const form = new FormData(); form.set("kind", "gov_id"); form.set("file", png());
  const up = await post(applicant.id, "/api/onboarding/seller/documents", { method: "POST", body: form });
  assert.equal(up.status, 201);
  const keys = [...s3.objects.keys()].filter((k) => k.startsWith("private/onboarding/seller/"));
  assert.equal(keys.length, 1, "document is in the private prefix");
  assert.equal(JSON.stringify(await up.clone().json()).includes("private/"), false, "key never returned");
  assert.equal((await call(f, "/uploads/" + keys[0])).status, 404, "public route cannot serve private keys");
  await post(applicant.id, "/api/onboarding/seller/submit", { method: "POST" });
  const app = await db.prisma.sellerApplication.findUniqueOrThrow({ where: { user_id: applicant.id }, include: { documents: true } });
  const docUrl = `/api/admin/applications/seller/${app.id}/documents/${app.documents[0].id}`;
  assert.equal((await post(applicant.id, docUrl)).status, 403, "the applicant cannot use the reviewer route");
  assert.equal((await post(other.id, docUrl)).status, 403);
  assert.equal((await call(f, docUrl)).status, 401);
  const read = await post(admin.id, docUrl);
  assert.equal(read.status, 200); assert.match(read.headers.get("cache-control")!, /no-store/); assert.match(read.headers.get("content-type")!, /image\/png/);
  assert.equal((await read.arrayBuffer()).byteLength, 12);
  assert.ok(await db.prisma.auditLog.findFirst({ where: { action: "application.document_view" } }), "access is audited");
  assert.equal((await (await post(other.id, "/api/onboarding/seller")).json() as any).application, null, "another user sees no application");
});
test("public listing media uploads go to the public prefix and are served through /uploads", async () => {
  const f = appFetch();
  await store.put("public/photo-1.jpg", new Uint8Array([255, 216, 255, 0]), { httpMetadata: { contentType: "image/jpeg" } });
  const res = await call(f, "/uploads/public/photo-1.jpg");
  assert.equal(res.status, 200); assert.equal(res.headers.get("content-type"), "image/jpeg"); assert.match(res.headers.get("cache-control")!, /max-age/);
  assert.equal((await call(f, "/uploads/public/nothing.jpg")).status, 404);
});
test("rate limits key on the trusted client address; spoofed headers do not reset or evade them", async () => {
  const f = appFetch();
  const attempt = (i: number, headers: Record<string, string> = {}) => call(f, "/api/auth/login", { method: "POST", json: { email: "nobody@example.test", password: "x" }, xff: `66.66.${i}.1, 198.51.100.9`, headers: { "cf-connecting-ip": `7.7.7.${i % 250}`, ...headers } });
  let blocked = 0;
  for (let i = 0; i < 30; i++) if ((await attempt(i)).status === 429) blocked++;
  assert.ok(blocked >= 5, "attacker-controlled prefix and cf-connecting-ip did not give fresh allowances: " + blocked);
  const other = await call(f, "/api/auth/login", { method: "POST", json: { email: "nobody@example.test", password: "x" }, xff: "203.0.113.200" });
  assert.equal(other.status, 401, "a different real client is not blocked");
});
test("mock payments are refused in production", async () => {
  const f = appFetch({ PAYMENT_MODE: "mock" }); const u = await makeUser(db.prisma, "buyer");
  const res = await call(f, "/api/payments/initiate", { method: "POST", cookie: await cookie(u.id), json: { kind: "surveyor" }, xff: "203.0.113.50" });
  assert.equal(res.status, 503);
});
test("KCB callback: unauthenticated callbacks are rejected", async () => {
  const f = appFetch({ PAYMENT_MODE: "kcb", KCB_CALLBACK_SECRET: "x".repeat(40) });
  assert.equal((await call(f, "/api/payments/callback?payment=1&token=bad", { method: "POST", json: {}, xff: "203.0.113.60" })).status, 403);
});

/* ---------- separate process, restart and outage ---------- */
let child: ChildProcess | null = null;
async function startServer(port: number, extra: Record<string, string> = {}) {
  const env = { ...process.env, ...ENV, PORT: String(port), DATABASE_URL: db.url, DB_POOL_MAX: "1", S3_ENDPOINT: s3.endpoint, S3_BUCKET: s3.bucket, S3_ACCESS_KEY_ID: "t", S3_SECRET_ACCESS_KEY: "t", TURNSTILE_SITE_KEY: "t", ...extra } as Record<string, string>;
  child = spawn(process.execPath, ["--import", "tsx", path.resolve(import.meta.dirname, "../src/node.ts")], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; child.stdout!.on("data", (d) => (log += d)); child.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("server exited: " + log);
    try { const r = await fetch(`http://127.0.0.1:${port}/livez`); if (r.ok) return log; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server did not start: " + log);
}
const stopServer = async () => { if (!child) return; const c = child; child = null; c.kill("SIGTERM"); await new Promise((r) => c.once("exit", r)); };

test("separate process on 0.0.0.0:PORT: data survives a restart, outage reports unavailable (never empty), recovery works", { timeout: 120_000 }, async () => {
  const port = 41000 + Math.floor(Math.random() * 1000);
  const admin = await makeUser(db.prisma, "admin"); const member = await makeUser(db.prisma, "buyer", { name: "Persisted Person" });
  // The local test database accepts one connection at a time, so the test client steps aside while the server process uses it.
  await db.prisma.$disconnect();
  await startServer(port);
  const get = (p: string, c?: string) => fetch(`http://127.0.0.1:${port}${p}`, { headers: c ? { Cookie: c } : {}, redirect: "manual" });
  const adminCookie = await cookie(admin.id);
  assert.equal((await get("/healthz")).status, 200);
  const users1 = await (await get("/api/admin/users", adminCookie)).json() as any;
  assert.ok(users1.users.some((u: any) => u.name === "Persisted Person"));
  assert.equal((await get("/admin")).status, 302);
  assert.equal((await get("/admin", adminCookie)).status, 200);
  // Redeploy: a new process attaches to the same database and shows the same records on first load.
  await stopServer(); await startServer(port);
  const users2 = await (await get("/api/admin/users", adminCookie)).json() as any;
  assert.deepEqual(users2.users.map((u: any) => u.id).sort(), users1.users.map((u: any) => u.id).sort(), "same records after redeploy");
  assert.ok(users2.users.some((u: any) => u.id === member.id), "the same record is present: nothing was imported, reset or restored");
  // Outage: reported as unavailable, not as an empty list.
  await db.stopServer();
  const down = await get("/healthz"); assert.equal(down.status, 503);
  const apiDown = await get("/api/admin/users", adminCookie);
  assert.equal(apiDown.status, 503, "failed query is not shown as empty data");
  assert.match(((await apiDown.json()) as any).error, /temporarily unavailable/);
  await db.startServer();
  let back = 0; for (let i = 0; i < 40 && back !== 200; i++) { back = (await get("/healthz")).status; if (back !== 200) await new Promise((r) => setTimeout(r, 300)); }
  assert.equal(back, 200, "recovers by itself when the database returns");
  const users3 = await (await get("/api/admin/users", adminCookie)).json() as any;
  assert.equal(users3.users.length, users1.users.length);
  await stopServer();
});
test("separate process refuses to start with unsafe production configuration", { timeout: 60_000 }, async () => {
  const run = (extra: Record<string, string>) => new Promise<{ code: number | null; out: string }>((resolve) => {
    const c = spawn(process.execPath, ["--import", "tsx", path.resolve(import.meta.dirname, "../src/node.ts")], { env: { ...process.env, ...ENV, PORT: "0", DATABASE_URL: db.url, S3_ENDPOINT: s3.endpoint, S3_BUCKET: "b", S3_ACCESS_KEY_ID: "t", S3_SECRET_ACCESS_KEY: "t", TURNSTILE_SITE_KEY: "t", ...extra } as any });
    let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d)); c.on("exit", (code) => resolve({ code, out }));
  });
  const r = await run({ PAYMENT_MODE: "mock" });
  assert.equal(r.code, 1); assert.match(r.out, /PAYMENT_MODE=mock is not allowed in production/); assert.equal(r.out.includes(SECRET), false);
});
