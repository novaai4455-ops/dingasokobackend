// Integration harness: the real Worker routes and the real Prisma client, running against an in-process
// PostgreSQL (PGlite) that has had every migration applied. Nothing here talks to production services:
// R2 is an in-memory fake, and email, Turnstile and payment providers are replaced by a mocked fetch.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma-node/client";
import worker from "../../src/worker";

export const SECRET = "test-only-secret-at-least-thirty-two-bytes";
export const migrationsDir = join(import.meta.dirname, "../../prisma/migrations");
export const migrationNames = () => readdirSync(migrationsDir).filter((name) => /^\d/.test(name)).sort();
export const readMigration = (name: string) => readFileSync(join(migrationsDir, name, "migration.sql"), "utf8");

export async function startDatabase(options: { upTo?: string } = {}) {
  const pg = await PGlite.create();
  for (const name of migrationNames()) {
    if (options.upTo && name > options.upTo) break;
    await pg.exec(readMigration(name));
  }
  let server: PGLiteSocketServer | undefined, port = 0;
  for (let attempt = 0; attempt < 20 && !server; attempt++) {
    port = 30000 + Math.floor(Math.random() * 20000);
    const candidate = new PGLiteSocketServer({ db: pg, port, host: "127.0.0.1" });
    try { await candidate.start(); server = candidate; } catch { /* port in use: try another */ }
  }
  if (!server) throw new Error("Could not start the test database server.");
  const url = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`, max: 1, idleTimeoutMillis: 0 }) });
  return {
    pg, prisma, url, port,
    /** Simulate a database outage and recovery without losing data. */
    async stopServer() { await server!.stop(); },
    async startServer() { server = new PGLiteSocketServer({ db: pg, port, host: "127.0.0.1" }); await server.start(); },
    async close() { await prisma.$disconnect(); await server!.stop().catch(() => {}); await pg.close(); },
  };
}

export class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  async put(key: string, value: ReadableStream | ArrayBuffer | string, options?: { httpMetadata?: { contentType?: string } }) {
    const bytes = new Uint8Array(await new Response(value as any).arrayBuffer());
    this.objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
  }
  async get(key: string) {
    const found = this.objects.get(key);
    return found ? { body: new Response(found.bytes as any).body, httpMetadata: { contentType: found.contentType } } : null;
  }
  async delete(key: string) { this.objects.delete(key); }
}

let checkoutCounter = 0;
export type Fetched = { url: string; init: any };
/** Mocked outbound fetch: Turnstile passes, Resend records the code it was asked to send. */
export function mockOutbound() {
  const original = globalThis.fetch, calls: Fetched[] = [], codes: { to: string; code: string }[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("turnstile")) return Response.json({ success: true });
    if (String(url).includes("buni.kcbgroup.com")) {
      return String(url).endsWith("/token")
        ? Response.json({ access_token: "fake-access-token", expires_in: 3600 })
        : Response.json({ header: { statusCode: "0" }, response: { ResponseCode: "0", CheckoutRequestID: "ws_CO_test_" + (++checkoutCounter), MerchantRequestID: "merchant-test" } });
    }
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(init.body);
      codes.push({ to: body.to[0], code: /\b(\d{6})\b/.exec(body.text)![1] });
      return Response.json({ id: "email-test" });
    }
    throw new Error("Unexpected outbound request in test: " + url);
  }) as typeof fetch;
  return { calls, codes, restore() { globalThis.fetch = original; } };
}

const limiter = { limit: async () => ({ success: true }) };
export function makeApp(prisma: PrismaClient, env: Record<string, unknown> = {}) {
  const r2 = new FakeR2();
  const app = new Hono<any>();
  app.onError((error, c) => { console.error("TEST ROUTE ERROR", error); return c.json({ error: "Something went wrong on our side." }, 500); });
  app.use("*", async (c, next) => { c.set("db", prisma); c.set("user", null); await next(); });
  for (const route of worker.routes) {
    // Skip infrastructure: Prisma/R2 wiring, rate limiting, headers, the static-asset fallback and the 404 catch-all.
    if (route.path === "*" || route.path === "/api/*") continue;
    if (route.method === "ALL") app.all(route.path, route.handler as any);
    else app.on(route.method, route.path, route.handler as any);
  }
  const bindings = {
    JWT_SECRET: SECRET, UPLOADS: r2, API_LIMITER: limiter, AUTH_LIMITER: limiter, SUPPORT_LIMITER: limiter,
    TURNSTILE_SECRET_KEY: "test-turnstile", RESEND_API_KEY: "test-resend", EMAIL_FROM: "hello@example.test", EMAIL_FROM_NAME: "DingaSoko",
    PAYMENT_MODE: "disabled", LISTING_FEE: "400", SURVEYOR_FEE: "700", MIN_PHOTOS: "3", ...env,
  };
  const executionCtx = { waitUntil() {}, passThroughOnException() {} };
  async function token(uid: number) {
    return new SignJWT({ uid }).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(SECRET));
  }
  /** Request as a given user id (or as a guest when null). */
  async function as(uid: number | null, path: string, init: RequestInit & { json?: unknown } = {}) {
    const headers: Record<string, string> = { "X-Requested-With": "shamba", ...(init.headers as Record<string, string> | undefined) };
    if (uid) headers.Cookie = `ss_token=${await token(uid)}`;
    let body = init.body;
    if (init.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(init.json); }
    return app.request(path, { ...init, headers, body }, bindings, executionCtx as any);
  }
  return { app, as, r2, env: bindings };
}

let counter = 0;
export async function makeUser(prisma: PrismaClient, role = "buyer", extra: Record<string, unknown> = {}) {
  counter++;
  return prisma.user.create({ data: {
    name: `Test Person ${counter}`, email: `person${counter}-${Date.now()}@example.test`, password_hash: "not-a-real-hash", role, ...extra,
  } });
}

export const pdf = (name = "id.pdf", size = 64) => new File([new TextEncoder().encode("%PDF-1.4\n" + "x".repeat(size))], name, { type: "application/pdf" });
export const png = (name = "id.png") => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])], name, { type: "image/png" });
export const jpg = (name = "photo.jpg") => new File([new Uint8Array([255, 216, 255, 224, 0, 0])], name, { type: "image/jpeg" });
export function upload(kind: string, file: File) {
  const form = new FormData();
  form.set("kind", kind); form.set("file", file);
  return { method: "POST", body: form };
}

/** Walk an application through draft and submit using the real endpoints. */
export async function submitApplication(ctx: ReturnType<typeof makeApp>, uid: number, kind: "seller" | "surveyor", overrides: Record<string, unknown> = {}) {
  const save = await ctx.as(uid, `/api/onboarding/${kind}`, { method: "PUT", json: {
    legal_name: "Wanjiru Example Kamau", contact_phone: "0712345678", id_type: "national_id", consent: true,
    ...(kind === "surveyor" ? { license_no: "LSK/1234" } : {}), ...overrides,
  } });
  if (save.status !== 200) throw new Error("save failed: " + await save.text());
  for (const docKind of kind === "surveyor" ? ["gov_id", "licence_evidence"] : ["gov_id"]) {
    const response = await ctx.as(uid, `/api/onboarding/${kind}/documents`, upload(docKind, pdf()));
    if (response.status !== 201) throw new Error("upload failed: " + await response.text());
  }
  return ctx.as(uid, `/api/onboarding/${kind}/submit`, { method: "POST" });
}
/** Reviewer decision through the real endpoint. Returns the Response. */
export function decide(ctx: ReturnType<typeof makeApp>, adminId: number, kind: "seller" | "surveyor", applicationId: number, action: string, reason = "", version?: number) {
  return ctx.as(adminId, `/api/admin/applications/${kind}/${applicationId}/decision`, { method: "POST", json: { action, reason, ...(version !== undefined ? { version } : {}) } });
}

export const KCB_ENV = {
  PAYMENT_MODE: "kcb", KCB_CONSUMER_KEY: "test-key", KCB_CONSUMER_SECRET: "test-secret", KCB_SHORTCODE: "522522", KCB_TILL: "1234567",
  KCB_CALLBACK_SECRET: "test-callback-secret-with-at-least-32-characters", KCB_CALLBACK_URL: "https://example.com/api/payments/callback",
};
export function listingForm(photos = 3, overrides: Record<string, string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ title: "Farm near Njoro", description: "A spacious farm with water and road access.", price: "2500000", size_acres: "5", county: "Nakuru", subcounty: "Njoro", parcel_no: "TEST/123", declare: "on", ...overrides })) form.set(key, value);
  for (const name of ["title_deed", "search_doc", "seller_id"]) form.set(name, pdf("doc.pdf"));
  for (let i = 0; i < photos; i++) form.append("photos", jpg(`photo-${i}.jpg`));
  return form;
}
export async function makeListing(prisma: PrismaClient, sellerId: number, extra: Record<string, unknown> = {}) {
  return prisma.listing.create({ data: {
    seller_id: sellerId, title: "Five acres near Njoro town", description: "A spacious farm with water and road access nearby.", price: 2_500_000,
    county: "Nakuru", subcounty: "Njoro", size_acres: 5, parcel_no: "TEST/123", status: "live", expires_at: new Date(Date.now() + 20 * 86_400_000), ...extra,
  } });
}
