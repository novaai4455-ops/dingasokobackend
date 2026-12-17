// Node entry point for Render: listens on 0.0.0.0:$PORT and wires the runtime services into the Hono app.
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import app from "./worker";
import { validateConfig, s3ConfigFrom, s3Configured, type Env } from "./config";
import { CloudinaryObjectStore, FallbackObjectStore, cloudinaryConfigFrom } from "./cloudinary";
import { createDb, memoryLimiter, resolveClientIp, peerIp, S3ObjectStore, type DbHandle, type ObjectStore } from "./runtime";
import { staticFrom } from "./static";

export type Services = { db: DbHandle; uploads: ObjectStore };

/** Cloudinary when CLOUDINARY_URL is set (still reading older R2 files if R2 is also configured), otherwise R2/S3 as before. */
export function createUploadStore(env: Env): ObjectStore {
  const cloudinary = cloudinaryConfigFrom(env);
  if (!cloudinary) return new S3ObjectStore(s3ConfigFrom(env));
  const primary = new CloudinaryObjectStore(cloudinary);
  return s3Configured(env) ? new FallbackObjectStore(primary, new S3ObjectStore(s3ConfigFrom(env))) : primary;
}

export function buildFetch(env: Env, services: Services, publicDir: string) {
  const hops = Number(env.TRUSTED_PROXY_HOPS ?? "1");
  const api = memoryLimiter(600, 60), auth = memoryLimiter(25, 60), support = memoryLimiter(10, 60);
  // Backstop for the directly connected peer. Proxies (Render, Vercel) share one peer address, so the allowance is far larger.
  const peer = memoryLimiter(Number(env.PEER_LIMIT_PER_MINUTE || 12_000), 60);
  const base = {
    ...env,
    DB: services.db.prisma, UPLOADS: services.uploads, STATIC: staticFrom(publicDir),
    API_LIMITER: api, AUTH_LIMITER: auth, SUPPORT_LIMITER: support,
    clientIp: (req: Request, bound: any) => resolveClientIp(req.headers.get("x-forwarded-for"), bound?.incoming?.socket?.remoteAddress, hops),
  };
  return async (req: Request, bound?: { incoming?: any }) => {
    const socket = bound?.incoming?.socket?.remoteAddress;
    const p = peerIp(req.headers.get("x-forwarded-for"), socket);
    if (!(await peer.limit({ key: p })).success) return new Response(JSON.stringify({ error: "Too many requests. Please wait and try again." }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" } });
    return app.fetch(req, Object.assign(Object.create(base), { incoming: bound?.incoming }));
  };
}

async function main() {
  const env = process.env as Env;
  const problems = validateConfig(env);
  if (problems.length) {
    console.error("Configuration problems:\n - " + problems.join("\n - "));
    process.exit(1);
  }
  const db = createDb(env.DATABASE_URL!);
  const uploads = createUploadStore(env);
  const cloudinary = cloudinaryConfigFrom(env);
  if (cloudinary) void new CloudinaryObjectStore(cloudinary).verifyWrite().then((r) => console[r.ok ? "log" : "error"](`Cloudinary storage: ${r.ok ? "OK, " : "NOT WORKING. "}${r.detail}`));
  else console.log("Object storage: R2/S3 (set CLOUDINARY_URL to store images in Cloudinary)");
  const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
  const port = Number(env.PORT || 10000);
  const server = serve({ fetch: buildFetch(env, { db, uploads }, publicDir), port, hostname: "0.0.0.0" }, (info) => {
    console.log(`DingaSoko API listening on ${info.address}:${info.port}`);
  });
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return; stopping = true;
    console.log(`${signal} received, shutting down`);
    server.close();
    setTimeout(() => process.exit(0), 10_000).unref();
    await db.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("unhandledRejection", (reason) => console.error("unhandled rejection:", (reason as Error)?.message || reason));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
