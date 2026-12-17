// Password reset by emailed one-time code. Real routes and SQL (PGlite); Resend and Turnstile are mocked.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import bcrypt from "bcryptjs";
import { makeApp, makeUser, mockOutbound, startDatabase } from "./support/harness";

let db: Awaited<ReturnType<typeof startDatabase>>, ctx: ReturnType<typeof makeApp>;
before(async () => { db = await startDatabase(); ctx = makeApp(db.prisma); });
after(async () => { await db.close(); });

const post = (path: string, json: unknown, c = ctx) => c.as(null, path, { method: "POST", json });
const forgot = (email: string, c = ctx) => post("/api/auth/forgot-password", { email, "cf-turnstile-response": "ok" }, c);
const account = async (email: string, password = "old-password-1", extra: Record<string, unknown> = {}) =>
  makeUser(db.prisma, "buyer", { email, password_hash: await bcrypt.hash(password, 4), ...extra });
const login = (email: string, password: string) => post("/api/auth/login", { email, password });
const latestCode = (outbound: ReturnType<typeof mockOutbound>, email: string) => [...outbound.codes].reverse().find((e) => e.to === email)!.code;

test("reset: code by email, new password works, old one does not, code is single-use", async () => {
  const outbound = mockOutbound();
  try {
    const email = "reset-ok@example.test";
    await account(email);
    assert.equal((await login(email, "old-password-1")).status, 200);
    const asked = await forgot(email);
    assert.equal(asked.status, 202);
    const code = latestCode(outbound, email);
    assert.match(code, /^\d{6}$/);
    const sent = outbound.calls.filter((c) => c.url.includes("api.resend.com")).at(-1)!;
    assert.match(JSON.parse(sent.init.body).subject, /password reset/i);
    const stored = await db.prisma.passwordReset.findUniqueOrThrow({ where: { email } });
    assert.ok(!stored.code_hash.includes(code), "only a digest of the code is stored");
    const done = await post("/api/auth/reset-password", { email, code, password: "brand-new-password" });
    assert.equal(done.status, 200);
    assert.equal((await login(email, "old-password-1")).status, 401);
    assert.equal((await login(email, "brand-new-password")).status, 200);
    assert.equal(await db.prisma.passwordReset.count({ where: { email } }), 0);
    const reuse = await post("/api/auth/reset-password", { email, code, password: "another-password-2" });
    assert.equal(reuse.status, 400, "a used code is gone");
  } finally { outbound.restore(); }
});

test("reset clears a lockout, and never signs anyone in or reveals the code", async () => {
  const outbound = mockOutbound();
  try {
    const email = "reset-locked@example.test";
    await account(email, "old-password-1", { failed_attempts: 3, locked_until: new Date(Date.now() + 900_000) });
    assert.equal((await login(email, "old-password-1")).status, 429);
    await forgot(email);
    const done = await post("/api/auth/reset-password", { email, code: latestCode(outbound, email), password: "fresh-password-3" });
    assert.equal(done.status, 200);
    assert.equal(done.headers.get("set-cookie"), null);
    assert.ok(!JSON.stringify(await done.json()).match(/\d{6}/));
    assert.equal((await login(email, "fresh-password-3")).status, 200);
  } finally { outbound.restore(); }
});

test("asking for a code looks the same for unknown and suspended accounts, and sends nothing", async () => {
  const outbound = mockOutbound();
  try {
    await account("reset-suspended@example.test", "old-password-1", { status: "suspended" });
    const known = await (await forgot("reset-unknown@example.test")).json() as any;
    const suspended = await (await forgot("reset-suspended@example.test")).json() as any;
    assert.deepEqual([known.sent, suspended.sent], [true, true]);
    assert.equal(outbound.calls.filter((c) => c.url.includes("api.resend.com")).length, 0);
    assert.equal(await db.prisma.passwordReset.count({ where: { email: { in: ["reset-unknown@example.test", "reset-suspended@example.test"] } } }), 0);
  } finally { outbound.restore(); }
});

test("wrong codes are limited to five tries, then the code is dead even if correct", async () => {
  const outbound = mockOutbound();
  try {
    const email = "reset-guess@example.test";
    await account(email);
    await forgot(email);
    const code = latestCode(outbound, email), wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) assert.equal((await post("/api/auth/reset-password", { email, code: wrong, password: "attacker-password" })).status, 400);
    const late = await post("/api/auth/reset-password", { email, code, password: "attacker-password" });
    assert.equal(late.status, 429);
    assert.equal((await login(email, "attacker-password")).status, 401);
    assert.equal((await login(email, "old-password-1")).status, 200, "the old password still works");
    assert.equal((await post("/api/auth/reset-password", { email, code, password: "attacker-password" })).status, 400, "the row is deleted");
  } finally { outbound.restore(); }
});

test("expired codes fail, and a code for one email does not work for another", async () => {
  const outbound = mockOutbound();
  try {
    const a = "reset-a@example.test", b = "reset-b@example.test";
    await account(a); await account(b);
    await forgot(a); await forgot(b);
    const codeA = latestCode(outbound, a);
    assert.equal((await post("/api/auth/reset-password", { email: b, code: codeA === latestCode(outbound, b) ? "123456" : codeA, password: "cross-password-4" })).status, 400);
    await db.prisma.passwordReset.update({ where: { email: a }, data: { expires_at: new Date(Date.now() - 1000) } });
    assert.equal((await post("/api/auth/reset-password", { email: a, code: codeA, password: "late-password-5" })).status, 400);
    assert.equal((await login(a, "old-password-1")).status, 200);
  } finally { outbound.restore(); }
});

test("a second request within a minute does not send another email; validation and configuration errors are clear", async () => {
  const outbound = mockOutbound();
  try {
    const email = "reset-resend@example.test";
    await account(email);
    await forgot(email); await forgot(email);
    assert.equal(outbound.codes.filter((c) => c.to === email).length, 1);
    await db.prisma.passwordReset.update({ where: { email }, data: { resend_after: new Date(Date.now() - 1000) } });
    const firstCode = latestCode(outbound, email);
    await forgot(email);
    assert.equal(outbound.codes.filter((c) => c.to === email).length, 2);
    assert.equal((await post("/api/auth/reset-password", { email, code: firstCode === latestCode(outbound, email) ? "999999" : firstCode, password: "whatever-password" })).status, 400, "a newer code replaces the older one");
    assert.equal((await forgot("not-an-email")).status, 400);
    assert.equal((await post("/api/auth/reset-password", { email, code: "12", password: "whatever-password" })).status, 400);
    assert.equal((await post("/api/auth/reset-password", { email, code: "123456", password: "short" })).status, 400);
    const noEmail = makeApp(db.prisma, { RESEND_API_KEY: undefined });
    assert.equal((await forgot(email, noEmail)).status, 503);
    const noHeader = await ctx.app.request("/api/auth/forgot-password", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } }, ctx.env as any, { waitUntil() {}, passThroughOnException() {} } as any);
    assert.equal(noHeader.status, 403, "requests without the X-Requested-With header are blocked");
  } finally { outbound.restore(); }
});

test("a failed email send leaves no usable code and still answers the same", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: any) => String(url).includes("turnstile") ? Response.json({ success: true }) : new Response("nope", { status: 500 })) as typeof fetch;
  try {
    const email = "reset-fail@example.test";
    await account(email);
    const response = await forgot(email);
    assert.equal(response.status, 202);
    assert.equal(await db.prisma.passwordReset.count({ where: { email } }), 0);
  } finally { globalThis.fetch = original; }
});
