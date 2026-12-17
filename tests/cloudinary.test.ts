// Cloudinary storage against a local fake that verifies request signatures the way Cloudinary does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { CloudinaryObjectStore, FallbackObjectStore, StorageError, cloudinaryConfigFrom, cloudinaryProblem } from "../src/cloudinary";
import { validateConfig } from "../src/config";

const SECRET_MODE = { readOnly: false };
const CLOUD = "democloud", KEY = "1234567890", SECRET = "s3cr3t-value";
const sign = (params: Record<string, string>) => createHash("sha1").update(Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&") + SECRET).digest("hex");

async function fake() {
  const files = new Map<string, { bytes: Buffer; type: string; contentType: string }>(); // "<resource>/<type>/<public_id>"
  const seen: string[] = [];
  const server: Server = createServer(async (req: IncomingMessage, res) => {
    const url = new URL(req.url!, "http://x"); seen.push(`${req.method} ${url.pathname}`);
    const json = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const verify = (fields: Record<string, string>) => { const { signature, api_key, file, ...rest } = fields as any; return api_key === KEY && signature === sign(rest); };
    const m = url.pathname.match(/^\/v1_1\/([^/]+)\/(image|video|raw)\/(upload|destroy|download)$/);
    if (req.method === "POST" && m && m[1] === CLOUD) {
      const form = await new Response(Readable.toWeb(req) as any, { headers: req.headers as any }).formData();
      const fields: Record<string, string> = {}; let file: File | null = null;
      for (const [k, v] of form.entries()) { if (v instanceof File) file = v; else fields[k] = v; }
      if (!verify(fields)) return json(401, { error: { message: "Invalid Signature" } });
      const id = `${m[2]}/${fields.type}/${fields.public_id}`;
      if (m[3] === "upload" && SECRET_MODE.readOnly) return json(403, { error: { message: `Request forbidden due to missing permissions (actions=["create"])` } });
    if (m[3] === "upload") { files.set(id, { bytes: Buffer.from(await file!.arrayBuffer()), type: fields.type, contentType: file!.type }); return json(200, { public_id: fields.public_id, bytes: file!.size }); }
      if (m[3] === "destroy") { const had = files.delete(id); return json(200, { result: had ? "ok" : "not found" }); }
    }
    if (req.method === "GET" && m && m[3] === "download" && m[1] === CLOUD) {
      const fields = Object.fromEntries(url.searchParams.entries());
      if (!verify(fields) || Number(fields.expires_at) < Date.now() / 1000) return json(401, { error: { message: "Invalid Signature" } });
      const f = files.get(`${m[2]}/${fields.type}/${fields.public_id}`);
      return f ? res.writeHead(200, { "Content-Type": f.contentType }).end(f.bytes) : json(404, { error: { message: "Resource not found" } });
    }
    const d = url.pathname.match(/^\/([^/]+)\/(image|video|raw)\/upload\/(.+)$/); // public delivery: only type "upload"
    if (d && d[1] === CLOUD && (req.method === "GET" || req.method === "HEAD")) {
      const id = decodeURIComponent(d[3]); const withoutExt = d[2] === "raw" ? id : id.replace(/\.[^./]+$/, "");
      const f = files.get(`${d[2]}/upload/${withoutExt}`);
      if (!f) return res.writeHead(404).end();
      return res.writeHead(200, { "Content-Type": f.contentType, "Content-Length": String(f.bytes.length) }).end(req.method === "HEAD" ? undefined : f.bytes);
    }
    const r = url.pathname.match(/^\/v1_1\/([^/]+)\/resources\/(image|video|raw)\/(authenticated|upload)\/(.+)$/);
    if (url.pathname === `/v1_1/${CLOUD}/ping`) return req.headers.authorization === "Basic " + Buffer.from(`${KEY}:${SECRET}`).toString("base64") ? json(200, { status: "OK" }) : json(401, { error: { message: "Invalid credentials" } });
    if (r && req.headers.authorization === "Basic " + Buffer.from(`${KEY}:${SECRET}`).toString("base64")) {
      const f = files.get(`${r[2]}/${r[3]}/${decodeURIComponent(r[4])}`);
      return f ? json(200, { bytes: f.bytes.length }) : json(404, { error: { message: "not found" } });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  return { base, files, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
const text = async (s: { body: ReadableStream } | null) => s ? Buffer.from(await new Response(s.body).arrayBuffer()).toString() : null;

test("configuration: parses CLOUDINARY_URL, never leaks the secret, and replaces the S3 requirement", () => {
  const url = `cloudinary://${KEY}:${SECRET}@${CLOUD}`;
  assert.deepEqual(cloudinaryConfigFrom({ CLOUDINARY_URL: url }), { apiKey: KEY, apiSecret: SECRET, cloudName: CLOUD, folder: "shamba-soko" });
  assert.equal(cloudinaryConfigFrom({}), null);
  assert.equal(cloudinaryProblem({}), null);
  const bad = cloudinaryProblem({ CLOUDINARY_URL: `https://${KEY}:${SECRET}@x` });
  assert.ok(bad && !bad.includes(SECRET));
  assert.ok(cloudinaryProblem({ CLOUDINARY_URL: url, CLOUDINARY_FOLDER: "../x" }));
  const base = { DATABASE_URL: "postgres://u:p@localhost/db", JWT_SECRET: "x".repeat(40) };
  assert.ok(validateConfig(base).some((p) => /CLOUDINARY_URL/.test(p)), "without any storage it still asks for storage");
  assert.deepEqual(validateConfig({ ...base, CLOUDINARY_URL: url }).filter((p) => /S3|R2|CLOUDINARY/.test(p)), []);
  assert.ok(validateConfig({ ...base, CLOUDINARY_URL: "nope" }).every((p) => !p.includes("nope")));
});

test("public photo: put, get, head and delete round trip with a valid signature", async () => {
  const f = await fake();
  try {
    const store = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "shamba-soko", apiBase: f.base, deliveryBase: f.base });
    const key = "public/6f1c2c1e-aaaa-4bbb-8ccc-123456789abc.jpg";
    await store.put(key, new Blob(["jpeg-bytes"]).stream(), { httpMetadata: { contentType: "image/jpeg" } });
    assert.ok(f.files.has("image/upload/shamba-soko/public/6f1c2c1e-aaaa-4bbb-8ccc-123456789abc"), "stored as a public image without its extension");
    const got = await store.get(key);
    assert.equal(await text(got), "jpeg-bytes"); assert.equal(got!.httpMetadata?.contentType, "image/jpeg");
    assert.deepEqual(await store.head(key), { size: 10 });
    await store.delete(key);
    assert.equal(await store.get(key), null); assert.equal(await store.head(key), null);
    await store.delete(key); // deleting something already gone is fine
  } finally { await f.close(); }
});

test("video is stored as a video and a pdf as raw with its extension", async () => {
  const f = await fake();
  try {
    const store = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "shamba-soko", apiBase: f.base, deliveryBase: f.base });
    await store.put("public/clip.mp4", new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "video/mp4" } });
    assert.ok(f.files.has("video/upload/shamba-soko/public/clip"));
    assert.deepEqual(await store.head("public/clip.mp4"), { size: 3 });
    await store.put("public/leaflet.pdf", "%PDF-1.4", { httpMetadata: { contentType: "application/pdf" } });
    assert.ok(f.files.has("raw/upload/shamba-soko/public/leaflet.pdf"));
  } finally { await f.close(); }
});

test("private documents are authenticated: unreachable by public URL, readable only through signed requests", async () => {
  const f = await fake();
  try {
    const store = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "shamba-soko", apiBase: f.base, deliveryBase: f.base });
    const key = "private/onboarding/id/0a0b0c0d-1111-4222-8333-444455556666.png";
    await store.put(key, "secret-id-scan", { httpMetadata: { contentType: "image/png" } });
    assert.ok(f.files.has("image/authenticated/shamba-soko/private/onboarding/id/0a0b0c0d-1111-4222-8333-444455556666"));
    const open = await fetch(`${f.base}/${CLOUD}/image/upload/shamba-soko/private/onboarding/id/0a0b0c0d-1111-4222-8333-444455556666.png`);
    assert.equal(open.status, 404, "the public delivery URL must not serve it");
    assert.equal(await text(await store.get(key)), "secret-id-scan");
    assert.deepEqual(await store.head(key), { size: 14 });
    assert.equal(await store.get("private/onboarding/id/missing.png"), null);
    await store.delete(key);
    assert.equal(await store.get(key), null);
  } finally { await f.close(); }
});

test("a wrong secret is rejected with a clear error that never contains the secret", async () => {
  const f = await fake();
  try {
    const store = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: "wrong-secret", folder: "", apiBase: f.base, deliveryBase: f.base });
    await assert.rejects(() => store.put("public/a.jpg", "x"), (e: Error) => /upload failed \(401: Invalid Signature\)/.test(e.message) && !e.message.includes("wrong-secret"));
  } finally { await f.close(); }
});

test("unsafe keys are refused before any request is made", async () => {
  const f = await fake();
  try {
    const store = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "shamba-soko", apiBase: f.base, deliveryBase: f.base });
    for (const bad of ["../private/x.jpg", "public/../../x.jpg", "public//x.jpg", "public/x y.jpg", "public/x?.jpg", ""]) await assert.rejects(() => store.get(bad), /Invalid storage key/);
    assert.deepEqual(f.seen, []);
  } finally { await f.close(); }
});

test("fallback store: new files go to Cloudinary, older files still load from the legacy store, deletes clear both", async () => {
  const mem = () => { const m = new Map<string, string>(); return { m, put: async (k: string, b: any) => { m.set(k, String(b)); }, get: async (k: string) => m.has(k) ? { body: new Blob([m.get(k)!]).stream() } : null, delete: async (k: string) => { m.delete(k); }, head: async (k: string) => m.has(k) ? { size: m.get(k)!.length } : null }; };
  const primary = mem(), legacy = mem();
  const store = new FallbackObjectStore(primary as any, legacy as any);
  legacy.m.set("public/old.jpg", "old-photo");
  await store.put("public/new.jpg", "new-photo");
  assert.ok(primary.m.has("public/new.jpg") && !legacy.m.has("public/new.jpg"));
  assert.equal(await text(await store.get("public/old.jpg") as any), "old-photo");
  assert.equal(await text(await store.get("public/new.jpg") as any), "new-photo");
  assert.deepEqual(await store.head("public/old.jpg"), { size: 9 });
  assert.equal(await store.get("public/none.jpg"), null);
  await store.delete("public/old.jpg"); assert.equal(legacy.m.has("public/old.jpg"), false);
  const broken = new FallbackObjectStore(primary as any, { get: async () => { throw new Error("r2 down"); } } as any);
  assert.equal(await broken.get("public/none.jpg"), null, "a broken legacy store must not break reads");
});

test("verify() reports good and bad credentials, and failures are StorageErrors with a fix hint", async () => {
  const f = await fake();
  try {
    const good = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "", apiBase: f.base, deliveryBase: f.base });
    assert.deepEqual(await good.verify(), { ok: true, detail: `connected to cloud "${CLOUD}"` });
    const bad = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: "rotated-old-secret", folder: "", apiBase: f.base, deliveryBase: f.base });
    const r = await bad.verify();
    assert.equal(r.ok, false); assert.match(r.detail, /rotated secret must be updated/); assert.ok(!r.detail.includes("rotated-old-secret"));
    await assert.rejects(() => bad.put("public/a.jpg", "x"), (e: Error) => e instanceof StorageError && e.name === "StorageError");
    const down = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "", apiBase: "http://127.0.0.1:1", deliveryBase: "http://127.0.0.1:1" });
    assert.equal((await down.verify()).ok, false);
  } finally { await f.close(); }
});

test("a key without upload permission gets a 403 that explains exactly how to fix it, and startup detects it", async () => {
  const f = await fake();
  try {
    const store = new CloudinaryObjectStore({ cloudName: CLOUD, apiKey: KEY, apiSecret: SECRET, folder: "", apiBase: f.base, deliveryBase: f.base });
    assert.equal((await store.verifyWrite()).ok, true);
    SECRET_MODE.readOnly = true;
    assert.equal((await store.verify()).ok, true, "ping alone cannot see this problem");
    const r = await store.verifyWrite();
    assert.equal(r.ok, false); assert.match(r.detail, /403.*missing permissions/); assert.match(r.detail, /Settings > API Keys/); assert.ok(!r.detail.includes(SECRET));
    await assert.rejects(() => store.put("public/a.jpg", "x"), /missing permissions.*full \(Admin\) permissions/);
  } finally { SECRET_MODE.readOnly = false; await f.close(); }
});
