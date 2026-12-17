// File stores for recovery points: a separate S3-compatible bucket in production, a local directory for drills.
import { mkdir, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from "@aws-sdk/client-s3";
import type { FileSink, FileSource } from "./dbtools";

export interface RecoveryStore extends FileSink, FileSource {
  list(prefix: string): Promise<string[]>; // keys under prefix, flat
  remove(path: string): Promise<void>;
}

export class DirStore implements RecoveryStore {
  private root: string;
  constructor(root: string) { this.root = resolve(root); }
  private path(p: string) { const full = resolve(this.root, p); if (!full.startsWith(this.root + sep)) throw new Error("path escapes the store"); return full; }
  async put(p: string, bytes: Uint8Array) { const f = this.path(p); await mkdir(dirname(f), { recursive: true }); await writeFile(f, bytes); }
  async get(p: string) { try { return new Uint8Array(await readFile(this.path(p))); } catch (e: any) { if (e.code === "ENOENT") return null; throw e; } }
  async remove(p: string) { await rm(this.path(p), { force: true }); }
  async list(prefix: string) {
    const out: string[] = [];
    const walk = async (dir: string, rel: string) => {
      let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) e.isDirectory() ? await walk(join(dir, e.name), `${rel}${e.name}/`) : out.push(`${rel}${e.name}`);
    };
    await walk(this.root, "");
    return out.filter((k) => k.startsWith(prefix)).sort();
  }
}

export type S3StoreConfig = { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region?: string };
export class S3Store implements RecoveryStore {
  private s3: S3Client; private bucket: string;
  constructor(c: S3StoreConfig) {
    this.bucket = c.bucket;
    this.s3 = new S3Client({ region: c.region || "auto", endpoint: c.endpoint, forcePathStyle: true, credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey }, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" });
  }
  async put(p: string, bytes: Uint8Array, contentType = "application/octet-stream") { await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: p, Body: bytes, ContentType: contentType })); }
  async get(p: string) {
    try { const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: p })); return await r.Body!.transformToByteArray(); }
    catch (e: any) { if (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null; throw e; }
  }
  async remove(p: string) { await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: p })); }
  async list(prefix: string) {
    const keys: string[] = []; let token: string | undefined;
    do { const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token })); for (const o of r.Contents || []) keys.push(o.Key!); token = r.IsTruncated ? r.NextContinuationToken : undefined; } while (token);
    return keys;
  }
}

/** Backup bucket settings come from BACKUP_* variables and must not be the live uploads bucket. */
export function storeFromEnv(env: Record<string, string | undefined>): RecoveryStore {
  if (env.BACKUP_DIR) return new DirStore(env.BACKUP_DIR);
  const endpoint = env.BACKUP_S3_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : "");
  for (const n of ["BACKUP_S3_BUCKET", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"]) if (!env[n]) throw new Error(`${n} is not set`);
  if (!endpoint) throw new Error("set BACKUP_S3_ENDPOINT (or R2_ACCOUNT_ID)");
  if (env.BACKUP_S3_BUCKET === env.S3_BUCKET && (!env.BACKUP_S3_ENDPOINT || env.BACKUP_S3_ENDPOINT === env.S3_ENDPOINT))
    throw new Error("BACKUP_S3_BUCKET must be a different bucket from the live uploads bucket S3_BUCKET");
  return new S3Store({ endpoint, bucket: env.BACKUP_S3_BUCKET!, accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID!, secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY! });
}
