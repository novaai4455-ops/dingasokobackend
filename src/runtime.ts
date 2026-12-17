// Runtime services for the long-running Node process (Render). worker.ts only sees these through its bindings.
import { Readable } from "node:stream";
import { S3Client, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { Pool, type PoolConfig } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma-node/client";

/* ---------- Database ---------- */

export type DbHandle = { prisma: PrismaClient; pool: Pool; ping(timeoutMs?: number): Promise<boolean>; close(): Promise<void> };

/** One bounded, reusable pool for the whole process. Neon requires TLS; use the pooled (-pooler) host for DATABASE_URL. */
export function createDb(connectionString: string, options: Partial<PoolConfig> = {}): DbHandle {
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString);
  const pool = new Pool({
    connectionString,
    max: Number(process.env.DB_POOL_MAX || 8),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
    ssl: local || /sslmode=disable/.test(connectionString) ? undefined : { rejectUnauthorized: true },
    ...options,
  });
  // A dropped idle connection must not crash the process.
  pool.on("error", (error) => console.error("database pool error:", (error as any).code || error.name));
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return {
    prisma, pool,
    async ping(timeoutMs = 3000) {
      try {
        await Promise.race([pool.query("SELECT 1"), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs))]);
        return true;
      } catch { return false; }
    },
    async close() { await prisma.$disconnect(); await pool.end().catch(() => {}); },
  };
}

const UNAVAILABLE_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE", "57P01", "57P02", "57P03", "08000", "08001", "08003", "08004", "08006", "P1001", "P1002", "P1008", "P1017", "P2024"]);
/** True when an error means "the database cannot be reached", as opposed to a bug or bad input. */
export function isDatabaseUnavailable(error: unknown): boolean {
  const seen = new Set<unknown>();
  let e: any = error;
  while (e && !seen.has(e)) {
    seen.add(e);
    if (UNAVAILABLE_CODES.has(e.code) || UNAVAILABLE_CODES.has(e.meta?.driverAdapterError?.cause?.kind)) return true;
    if (/Connection terminated|connection timeout|timeout exceeded when trying to connect|Can't reach database|Server has closed the connection/i.test(String(e.message || ""))) return true;
    e = e.cause;
  }
  return false;
}

/* ---------- Object storage (R2 through the S3-compatible API) ---------- */

export type StoredObject = { body: ReadableStream; httpMetadata?: { contentType?: string }; size?: number };
export interface ObjectStore {
  put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  head?(key: string): Promise<{ size: number } | null>;
}
export type S3Config = { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region?: string };

const isMissing = (error: any) => error?.name === "NoSuchKey" || error?.name === "NotFound" || error?.$metadata?.httpStatusCode === 404;

export class S3ObjectStore implements ObjectStore {
  private client: S3Client;
  constructor(private config: S3Config) {
    this.client = new S3Client({
      region: config.region || "auto", endpoint: config.endpoint, forcePathStyle: true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      maxAttempts: 3,
      // R2 does not accept the newer default checksum trailers; only send them when an operation requires one.
      requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  async put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }) {
    const Body = body instanceof ReadableStream ? Readable.fromWeb(body as any) : typeof body === "string" ? body : body instanceof Uint8Array ? body : new Uint8Array(body);
    // lib-storage streams large bodies in parts, so a 20 MB video is never held in memory at once.
    await new Upload({ client: this.client, params: { Bucket: this.config.bucket, Key: key, Body, ContentType: options?.httpMetadata?.contentType }, queueSize: 2, partSize: 5 * 1024 * 1024 }).done();
  }
  async get(key: string): Promise<StoredObject | null> {
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
      if (!out.Body) return null;
      return { body: Readable.toWeb(out.Body as Readable) as unknown as ReadableStream, httpMetadata: { contentType: out.ContentType }, size: out.ContentLength };
    } catch (error) { if (isMissing(error)) return null; throw error; }
  }
  async head(key: string) {
    try { const out = await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key })); return { size: out.ContentLength ?? 0 }; }
    catch (error) { if (isMissing(error)) return null; throw error; }
  }
  async delete(key: string) { await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key })); }
}

/* ---------- Rate limiting (in-process; one Render instance) ---------- */

export type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
/** Fixed-window limiter with a hard cap on tracked keys so a flood of fake keys cannot exhaust memory. */
export function memoryLimiter(limit: number, periodSeconds: number, maxKeys = 50_000, now: () => number = Date.now): Limiter {
  const hits = new Map<string, { count: number; reset: number }>();
  return {
    async limit({ key }) {
      const t = now();
      if (hits.size > maxKeys) for (const [k, v] of hits) if (v.reset <= t) hits.delete(k);
      if (hits.size > maxKeys) hits.clear(); // still over: drop everything rather than grow without bound
      const entry = hits.get(key);
      if (!entry || entry.reset <= t) { hits.set(key, { count: 1, reset: t + periodSeconds * 1000 }); return { success: true }; }
      entry.count++;
      return { success: entry.count <= limit };
    },
  };
}

/* ---------- Client address ---------- */

/**
 * Resolve the client address without trusting arbitrary headers.
 * TRUSTED_PROXY_HOPS = number of proxies we operate or trust in front of the app (Render's load balancer = 1).
 * The address is taken from the right of X-Forwarded-For, skipping exactly that many trusted hops, so values a
 * client prepends are ignored. With 0 hops the socket address is used and X-Forwarded-For is ignored.
 * When the public site proxies /api through Vercel or Netlify, set the hops to 2; see docs/DEPLOYMENT.md for the trade-off.
 */
export function resolveClientIp(forwardedFor: string | null | undefined, socketAddress: string | undefined, trustedHops: number): string {
  if (trustedHops <= 0 || !forwardedFor) return socketAddress || "unknown";
  const parts = forwardedFor.split(",").map((p) => p.trim()).filter(Boolean);
  const candidate = parts[parts.length - trustedHops] ?? parts[0];
  return /^[0-9a-fA-F:.]{3,45}$/.test(candidate || "") ? candidate : socketAddress || "unknown";
}

/** Secondary key: the address of the directly connected peer (Render's proxy appends it as the last X-Forwarded-For entry). */
export const peerIp = (forwardedFor: string | null | undefined, socketAddress: string | undefined) =>
  resolveClientIp(forwardedFor, socketAddress, 1);
