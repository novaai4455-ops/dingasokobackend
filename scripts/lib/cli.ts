import { Pool } from "pg";

export const hostDb = (url: string) => { const u = new URL(url); return `${u.hostname.replace(/-pooler/, "")}/${u.pathname.replace(/^\//, "")}`; };
/** Same server and database name, ignoring Neon's pooler suffix, user and query string. */
export const sameDatabase = (a: string, b: string) => hostDb(a) === hostDb(b);
export const redact = (s: string) => s.replace(/postgres(ql)?:\/\/[^\s'"]+/g, "[redacted url]");
export function poolFor(url: string, max = 2) {
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
  return new Pool({ connectionString: url, max, connectionTimeoutMillis: 15_000, ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: true } });
}
export const direct = (env: Record<string, string | undefined>) => env.DIRECT_DATABASE_URL || env.DATABASE_URL;
