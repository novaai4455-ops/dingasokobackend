// Split hosting: a reverse proxy that behaves like the Vercel/Netlify rewrite (same-origin /api/* and /uploads/* forwarded
// to the backend, client address put in X-Forwarded-For, Render's balancer appending the proxy's address) in front of the
// real Node backend. This verifies OUR side of the contract locally. It is not a test of Vercel, Netlify or Render.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import bcrypt from "bcryptjs";
import { serve } from "@hono/node-server";
import { startDatabase, SECRET, makeUser, pdf } from "./support/harness";
import { startFakeS3 } from "./support/fakes3";
import { S3ObjectStore } from "../src/runtime";
import { buildFetch } from "../src/node";

const PUBLIC_DIR = path.resolve(import.meta.dirname, "../public");
let db: Awaited<ReturnType<typeof startDatabase>>, s3: Awaited<ReturnType<typeof startFakeS3>>, store: S3ObjectStore;
let backend: ReturnType<typeof serve>, proxy: http.Server, backendPort = 0, proxyPort = 0;
const seen: { xff?: string }[] = [];
const ENV = { NODE_ENV: "production", JWT_SECRET: SECRET, PAYMENT_MODE: "disabled", PUBLIC_SITE_URL: "https://shamba.example.test", ADMIN_PUBLIC_URL: "https://admin.example.test", TRUSTED_PROXY_HOPS: "2", TURNSTILE_SECRET_KEY: "t", RESEND_API_KEY: "r", EMAIL_FROM: "hello@example.test", EMAIL_FROM_NAME: "Shamba Soko" };

before(async () => {
  db = await startDatabase(); s3 = await startFakeS3();
  store = new S3ObjectStore({ endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: "test", secretAccessKey: "test" });
  const handle = { prisma: db.prisma, pool: null as any, ping: async () => true, close: async () => {} };
  backend = serve({ fetch: buildFetch(ENV, { db: handle as any, uploads: store }, PUBLIC_DIR), port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => backend.once("listening", r)); backendPort = (backend.address() as AddressInfo).port;
  // The "rewrite": only /api/* and /uploads/* go to the backend; the proxy overwrites X-Forwarded-For with the real client
  // (the X-Test-Client header stands in for the visitor's address), and Render's balancer then appends the proxy's address.
  proxy = http.createServer((req, res) => {
    if (!/^\/(api|uploads)\//.test(req.url || "")) { res.statusCode = 404; res.end("static site"); return; }
    const headers = { ...req.headers, host: `127.0.0.1:${backendPort}` } as Record<string, any>;
    const client = String(req.headers["x-test-client"] || "198.51.100.1"); delete headers["x-test-client"];
    headers["x-forwarded-for"] = `${client}, 203.0.113.9`; seen.push({ xff: headers["x-forwarded-for"] });
    const up = http.request({ host: "127.0.0.1", port: backendPort, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); });
    up.on("error", () => { res.statusCode = 502; res.end(); });
    req.pipe(up);
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r)); proxyPort = (proxy.address() as AddressInfo).port;
});
after(async () => { proxy.close(); backend.close(); await s3.close(); await db.close(); });

const via = (p: string, init: RequestInit & { json?: unknown; cookie?: string; client?: string; csrf?: boolean } = {}) => {
  const headers: Record<string, string> = { ...((init.headers as any) || {}) };
  if (init.csrf !== false) headers["X-Requested-With"] = "shamba";
  if (init.cookie) headers.Cookie = init.cookie;
  if (init.client) headers["X-Test-Client"] = init.client;
  let body = init.body as any; if (init.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
  return fetch(`http://127.0.0.1:${proxyPort}${p}`, { ...init, headers, body, redirect: "manual" });
};
const cookieOf = (res: Response) => (res.headers.getSetCookie?.() || []).find((c) => c.startsWith("ss_token="))!;

test("through the proxy: config, error statuses and bodies pass through unchanged", async () => {
  const config = await via("/api/config");
  assert.equal(config.status, 200); assert.match(config.headers.get("content-type")!, /json/);
  const body = await config.json() as any; assert.equal("adminUrl" in body, false, "the public config does not reveal the admin address");
  const bad = await via("/api/auth/login", { method: "POST", json: { email: "nobody@example.test", password: "x" } });
  assert.equal(bad.status, 401); assert.equal(((await bad.json()) as any).error, "Email or password is not correct.");
  const noHeader = await via("/api/auth/login", { method: "POST", json: {}, csrf: false });
  assert.equal(noHeader.status, 403, "requests without the X-Requested-With header are blocked");
  assert.equal((await via("/api/nope")).status, 404);
  assert.equal((await via("/admin")).status, 404, "the proxy never forwards /admin: no admin dashboard on the public host");
});

test("login through the proxy: host-only HttpOnly Secure SameSite=Strict cookie, session works, logout clears it", async () => {
  const user = await makeUser(db.prisma, "buyer", { email: "split@example.test", password_hash: await bcrypt.hash("correct horse battery", 4) });
  const login = await via("/api/auth/login", { method: "POST", json: { email: "split@example.test", password: "correct horse battery" } });
  assert.equal(login.status, 200);
  const set = cookieOf(login); assert.ok(set, "Set-Cookie survives the proxy");
  assert.match(set, /HttpOnly/i); assert.match(set, /SameSite=Strict/i); assert.match(set, /Secure/i); assert.match(set, /Path=\//);
  assert.doesNotMatch(set, /Domain=/i, "host-only: it belongs to whichever host the browser talked to");
  assert.ok(!JSON.stringify(await login.json()).includes("ss_token"), "no token in the response body");
  const cookie = set.split(";")[0];
  const me = await (await via("/api/auth/me", { cookie })).json() as any; assert.equal(me.user.id, user.id);
  const out = await via("/api/auth/logout", { method: "POST", cookie });
  assert.match(cookieOf(out), /ss_token=;|Max-Age=0|Expires=/i);
  const after = await (await via("/api/auth/me")).json() as any; assert.equal(after.user ?? null, null);
});

test("admin sign-in uses the backend host's own cookie; the public host's session does not reach /admin", async () => {
  const admin = await makeUser(db.prisma, "admin", { email: "admin-split@example.test", password_hash: await bcrypt.hash("admin passphrase here", 4) });
  const member = await makeUser(db.prisma, "buyer", { email: "member-split@example.test", password_hash: await bcrypt.hash("member passphrase here", 4) });
  const direct = (p: string, init: any = {}) => fetch(`http://127.0.0.1:${backendPort}${p}`, { ...init, redirect: "manual", headers: { "X-Requested-With": "shamba", ...(init.headers || {}) } });
  // Not signed in on the backend host: the page sends the visitor to the dedicated login.
  const guest = await direct("/admin"); assert.equal(guest.status, 302); assert.match(guest.headers.get("location")!, /^\/admin\/login\?next=/);
  // A session created on the public host is a different cookie jar; the backend host has none.
  const memberLogin = await via("/api/auth/login", { method: "POST", json: { email: "member-split@example.test", password: "member passphrase here" } });
  assert.equal(memberLogin.status, 200);
  assert.equal((await direct("/admin")).status, 302);
  // Signing in on the backend host works for the administrator and is refused the page for an ordinary account.
  const adminLogin = await direct("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "admin-split@example.test", password: "admin passphrase here" }), headers: { "Content-Type": "application/json" } });
  const adminCookie = cookieOf(adminLogin).split(";")[0];
  assert.equal((await direct("/admin", { headers: { Cookie: adminCookie } })).status, 200);
  const memberDirect = await direct("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "member-split@example.test", password: "member passphrase here" }), headers: { "Content-Type": "application/json" } });
  assert.equal((await direct("/admin", { headers: { Cookie: cookieOf(memberDirect).split(";")[0] } })).status, 403);
  // Session expiry: an expired or tampered token is treated as signed out.
  assert.equal((await direct("/api/admin/users", { headers: { Cookie: "ss_token=expired.or.invalid" } })).status, 401);
  void admin;
});

test("multipart upload larger than 4.5 MB through the proxy reaches private storage intact; media is served back through the proxy", async () => {
  const user = await makeUser(db.prisma, "buyer", { email: "uploader@example.test", password_hash: await bcrypt.hash("uploader passphrase", 4) });
  const login = await via("/api/auth/login", { method: "POST", json: { email: "uploader@example.test", password: "uploader passphrase" } });
  const cookie = cookieOf(login).split(";")[0];
  const save = await via("/api/onboarding/seller", { method: "PUT", cookie, json: { legal_name: "Synthetic Uploader", contact_phone: "0712345678", id_type: "national_id", consent: true } });
  assert.equal(save.status, 200);
  const big = pdf("id.pdf", 6 * 1024 * 1024);
  const form = new FormData(); form.set("kind", "gov_id"); form.set("file", big);
  const up = await via("/api/onboarding/seller/documents", { method: "POST", cookie, body: form });
  assert.equal(up.status, 201, await up.clone().text());
  const key = [...s3.objects.keys()].find((k: string) => k.startsWith("private/onboarding/seller/"))!;
  assert.equal(s3.objects.get(key)!.bytes.length, big.size, "every byte arrived");
  assert.equal((await via(`/uploads/${key}`)).status, 404, "private files are not served by /uploads");
  await store.put("public/listings/synthetic.jpg", new Uint8Array([255, 216, 255, 224, 0, 0]), { httpMetadata: { contentType: "image/jpeg" } });
  const media = await via("/uploads/public/listings/synthetic.jpg");
  assert.equal(media.status, 200); assert.equal(media.headers.get("content-type"), "image/jpeg");
  assert.equal((await via("/uploads/public/listings/missing.jpg")).status, 404);
  void user;
});

test("rate limits follow the visitor's address behind two hops: one visitor is limited, another is not, and a spoofed X-Forwarded-For does not rotate buckets", async () => {
  const attempt = (client: string, spoof?: string) => via("/api/auth/login", { method: "POST", json: { email: "nobody@example.test", password: "x" }, client, headers: spoof ? { "X-Forwarded-For": spoof } : {} });
  let last = 0;
  for (let i = 0; i < 30; i++) last = (await attempt("198.51.100.77", `10.0.0.${i}`)).status;
  assert.equal(last, 429, "the visitor is limited even though each request claims a different address");
  assert.equal((await attempt("198.51.100.78")).status, 401, "a different visitor is unaffected");
});
