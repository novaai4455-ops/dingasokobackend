// Cloudinary object storage. It implements the same ObjectStore interface as the R2/S3 store, so the routes, the
// keys saved in the database (public/<uuid>.jpg, private/...) and the /uploads/public/... URLs are all unchanged.
//
//  - public/ keys   -> Cloudinary type "upload" (publicly deliverable). The API still serves them through /uploads, as before.
//  - private/ keys  -> Cloudinary type "authenticated": never reachable by URL, only through signed API requests made here.
//  - jpg/png/webp -> resource_type image, mp4 -> video, pdf and anything else -> raw.
//
// Configuration comes only from the environment (CLOUDINARY_URL=cloudinary://API_KEY:API_SECRET@CLOUD_NAME). No secret is
// stored in the code, logged, or put into an error message.
import { createHash } from "node:crypto";
import type { ObjectStore, StoredObject } from "./runtime";

export type CloudinaryConfig = {
  cloudName: string; apiKey: string; apiSecret: string;
  /** Folder prefix inside Cloudinary. Keys keep their own public/ and private/ parts below it. */
  folder: string;
  /** Overridable only so tests can point at a local fake; production always uses Cloudinary's hosts. */
  apiBase?: string; deliveryBase?: string;
};
type Env = Record<string, string | undefined>;

const URL_FORMAT = /^cloudinary:\/\/([^:@\/\s]+):([^@\/\s]+)@([A-Za-z0-9_-]+)\/?(\?.*)?$/;
const FOLDER_FORMAT = /^[A-Za-z0-9_-]{1,40}(\/[A-Za-z0-9_-]{1,40}){0,2}$/;

/** Returns a human-readable problem (never containing the secret) or null when Cloudinary is unset or valid. */
export function cloudinaryProblem(env: Env): string | null {
  if (env.CLOUDINARY_URL) {
    if (!URL_FORMAT.test(env.CLOUDINARY_URL.trim())) return "CLOUDINARY_URL must look like cloudinary://API_KEY:API_SECRET@CLOUD_NAME";
  } else if (env.CLOUDINARY_CLOUD_NAME || env.CLOUDINARY_API_KEY || env.CLOUDINARY_API_SECRET) {
    for (const name of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) if (!env[name]) return `${name} is not set (or use CLOUDINARY_URL)`;
  }
  if (env.CLOUDINARY_FOLDER && !FOLDER_FORMAT.test(env.CLOUDINARY_FOLDER)) return "CLOUDINARY_FOLDER may only contain letters, digits, - and _ (up to three levels separated by /)";
  return null;
}

/** The Cloudinary settings, or null when Cloudinary is not configured. Call cloudinaryProblem first to report mistakes. */
export function cloudinaryConfigFrom(env: Env): CloudinaryConfig | null {
  const folder = env.CLOUDINARY_FOLDER ?? "shamba-soko";
  if (env.CLOUDINARY_URL) {
    const m = URL_FORMAT.exec(env.CLOUDINARY_URL.trim());
    return m ? { apiKey: decodeURIComponent(m[1]), apiSecret: decodeURIComponent(m[2]), cloudName: m[3], folder } : null;
  }
  if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET)
    return { cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET, folder };
  return null;
}

/** A storage failure the API reports as "could not store your file", with the real reason kept for the server log only. */
export class StorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) { super(message, options); this.name = "StorageError"; }
}

const RESOURCE_BY_EXTENSION: Record<string, string> = { jpg: "image", jpeg: "image", png: "image", webp: "image", mp4: "video" };
const SAFE_KEY = /^[A-Za-z0-9_\-./]+$/;
const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

type Located = { resource: string; type: "upload" | "authenticated"; publicId: string; format: string };

export class CloudinaryObjectStore implements ObjectStore {
  private config: CloudinaryConfig;
  private apiBase: string;
  private deliveryBase: string;
  constructor(config: CloudinaryConfig) {
    this.config = config;
    this.apiBase = config.apiBase ?? "https://api.cloudinary.com";
    this.deliveryBase = config.deliveryBase ?? "https://res.cloudinary.com";
  }

  /** Maps an object key to where it lives in Cloudinary. Rejects anything that is not a plain relative key. */
  private locate(rawKey: string): Located {
    const key = rawKey.replace(/^\/+/, "");
    if (!key || !SAFE_KEY.test(key) || key.includes("..") || key.includes("//")) throw new Error("Invalid storage key");
    const ext = /\.([A-Za-z0-9]+)$/.exec(key)?.[1].toLowerCase() ?? "";
    const resource = RESOURCE_BY_EXTENSION[ext] ?? "raw";
    const prefix = this.config.folder ? this.config.folder + "/" : "";
    // Images and videos are addressed without their extension; raw files keep it as part of the public id.
    const publicId = prefix + (resource === "raw" ? key : key.replace(/\.[^./]+$/, ""));
    return { resource, type: key.startsWith("private/") ? "authenticated" : "upload", publicId, format: resource === "raw" ? "" : ext };
  }

  private sign(params: Record<string, string | number>): string {
    const base = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
    return sha1(base + this.config.apiSecret);
  }
  private signed(params: Record<string, string | number>) {
    return { ...params, api_key: this.config.apiKey, signature: this.sign(params) };
  }
  private path = (id: string) => id.split("/").map(encodeURIComponent).join("/");
  private deliveryUrl(l: Located) {
    return `${this.deliveryBase}/${this.config.cloudName}/${l.resource}/upload/${this.path(l.publicId)}${l.format ? "." + l.format : ""}`;
  }
  private downloadUrl(l: Located) {
    const params: Record<string, string | number> = { expires_at: Math.floor(Date.now() / 1000) + 300, public_id: l.publicId, timestamp: Math.floor(Date.now() / 1000), type: l.type };
    if (l.format) params.format = l.format;
    const query = new URLSearchParams(Object.entries(this.signed(params)).map(([k, v]) => [k, String(v)]));
    return `${this.apiBase}/v1_1/${this.config.cloudName}/${l.resource}/download?${query}`;
  }

  private async request(url: string, init: RequestInit, attempts = 3): Promise<Response> {
    let last: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
        if (res.status < 500 && res.status !== 429) return res;
        last = new Error(`Cloudinary responded ${res.status}`);
        await res.body?.cancel().catch(() => {});
      } catch (error) { last = error; }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, 300 * attempt));
    }
    throw new StorageError("Cloudinary is unreachable or unavailable", { cause: last });
  }
  private async failure(action: string, res: Response): Promise<Error> {
    let detail = "";
    try { detail = ((await res.json()) as any)?.error?.message ?? ""; } catch { /* body was not JSON */ }
    const hint = res.status === 403 && /permission/i.test(String(detail))
      ? " This API key is not allowed to do that. In the Cloudinary console open Settings > API Keys and use a key with full (Admin) permissions, or edit this key to allow uploading, reading and deleting, then update CLOUDINARY_URL in Render." : "";
    return new StorageError(`Cloudinary ${action} failed (${res.status}${detail ? ": " + String(detail).slice(0, 200) : ""})${hint}`);
  }

  /** Proves the key may upload, read and delete (permissions can be restricted per key) using a 1x1 private test image. Never throws. */
  async verifyWrite(): Promise<{ ok: boolean; detail: string }> {
    const base = await this.verify();
    if (!base.ok) return base;
    const key = `private/startup-check-${Date.now()}.png`;
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64"));
    try {
      await this.put(key, png, { httpMetadata: { contentType: "image/png" } });
      const got = await this.get(key);
      if (!got) throw new StorageError("an uploaded test file could not be read back");
      await got.body.cancel().catch(() => {});
      await this.delete(key);
      return { ok: true, detail: `connected to cloud "${this.config.cloudName}"; upload, read and delete all work` };
    } catch (error) {
      await this.delete(key).catch(() => {});
      return { ok: false, detail: (error as Error).message };
    }
  }

  /** Cheap credential check used at startup and by `npm run storage:check`. Never throws; the detail never contains the secret. */
  async verify(): Promise<{ ok: boolean; detail: string }> {
    try {
      const auth = "Basic " + Buffer.from(`${this.config.apiKey}:${this.config.apiSecret}`).toString("base64");
      const res = await this.request(`${this.apiBase}/v1_1/${this.config.cloudName}/ping`, { method: "GET", headers: { Authorization: auth } }, 2);
      if (res.ok) { await res.body?.cancel().catch(() => {}); return { ok: true, detail: `connected to cloud "${this.config.cloudName}"` }; }
      const why = (await this.failure("check", res)).message;
      const hint = res.status === 401 || res.status === 403 ? " Check that CLOUDINARY_URL uses the current API key and secret from the Cloudinary console (a rotated secret must be updated in Render)."
        : res.status === 404 ? ` Check the cloud name "${this.config.cloudName}" at the end of CLOUDINARY_URL.` : "";
      return { ok: false, detail: why + "." + hint };
    } catch (error) { return { ok: false, detail: `Cloudinary could not be reached (${(error as Error)?.cause ? String(((error as Error).cause as Error)?.message ?? "network error").slice(0, 120) : (error as Error)?.message}).` }; }
  }

  async put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }) {
    const l = this.locate(key);
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(await new Response(body as ReadableStream).arrayBuffer());
    const fields = this.signed({ overwrite: "true", public_id: l.publicId, timestamp: Math.floor(Date.now() / 1000), type: l.type });
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, String(value));
    form.append("file", new Blob([bytes as BlobPart], { type: options?.httpMetadata?.contentType || "application/octet-stream" }), key.split("/").pop() || "file");
    const res = await this.request(`${this.apiBase}/v1_1/${this.config.cloudName}/${l.resource}/upload`, { method: "POST", body: form });
    if (!res.ok) throw await this.failure("upload", res);
    await res.body?.cancel().catch(() => {});
  }

  async get(key: string): Promise<StoredObject | null> {
    const l = this.locate(key);
    const res = await this.request(l.type === "authenticated" ? this.downloadUrl(l) : this.deliveryUrl(l), { method: "GET" });
    if (res.status === 404) { await res.body?.cancel().catch(() => {}); return null; }
    if (!res.ok || !res.body) throw await this.failure("download", res);
    const length = Number(res.headers.get("content-length"));
    return { body: res.body as ReadableStream, httpMetadata: { contentType: res.headers.get("content-type") || undefined }, size: Number.isFinite(length) && length > 0 ? length : undefined };
  }

  async head(key: string): Promise<{ size: number } | null> {
    const l = this.locate(key);
    if (l.type === "upload") {
      const res = await this.request(this.deliveryUrl(l), { method: "HEAD" });
      if (res.status === 404) return null;
      if (!res.ok) throw await this.failure("lookup", res);
      return { size: Number(res.headers.get("content-length")) || 0 };
    }
    const auth = "Basic " + Buffer.from(`${this.config.apiKey}:${this.config.apiSecret}`).toString("base64");
    const res = await this.request(`${this.apiBase}/v1_1/${this.config.cloudName}/resources/${l.resource}/${l.type}/${this.path(l.publicId)}`, { method: "GET", headers: { Authorization: auth } });
    if (res.status === 404) { await res.body?.cancel().catch(() => {}); return null; }
    if (!res.ok) throw await this.failure("lookup", res);
    return { size: Number(((await res.json()) as any)?.bytes) || 0 };
  }

  async delete(key: string): Promise<void> {
    const l = this.locate(key);
    const fields = this.signed({ invalidate: "true", public_id: l.publicId, timestamp: Math.floor(Date.now() / 1000), type: l.type });
    const res = await this.request(`${this.apiBase}/v1_1/${this.config.cloudName}/${l.resource}/destroy`, { method: "POST", body: new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)])) });
    if (!res.ok) throw await this.failure("delete", res);
    const result = ((await res.json()) as any)?.result;
    if (result !== "ok" && result !== "not found") throw new Error(`Cloudinary delete failed (${String(result).slice(0, 60)})`);
  }
}

/**
 * Used while old R2 photos still exist: new files go to Cloudinary, reads fall back to the old store when Cloudinary
 * does not have the key, and deletes clear both. Nothing uploaded before the switch stops working.
 */
export class FallbackObjectStore implements ObjectStore {
  private primary: ObjectStore;
  private legacy: ObjectStore;
  constructor(primary: ObjectStore, legacy: ObjectStore) { this.primary = primary; this.legacy = legacy; }
  put(key: string, body: ReadableStream | ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }) { return this.primary.put(key, body, options); }
  async get(key: string) {
    const found = await this.primary.get(key);
    if (found) return found;
    try { return await this.legacy.get(key); } catch (error) { console.error("legacy storage read failed", (error as Error)?.name); return null; }
  }
  async head(key: string) {
    const found = await this.primary.head?.(key);
    if (found) return found;
    try { return (await this.legacy.head?.(key)) ?? null; } catch { return null; }
  }
  async delete(key: string) {
    await this.primary.delete(key);
    await this.legacy.delete(key).catch(() => {});
  }
}
