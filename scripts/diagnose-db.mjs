// Read-only database check. Changes nothing and never prints passwords, hashes or connection strings.
//   cd backend && npm run db:diagnose
// Uses DIRECT_DATABASE_URL (or DATABASE_URL) from backend/.env, the same database the API should use.
import "dotenv/config";
import pg from "pg";

const EXPECTED = [
  "20261211100000_init", "20261211120000_email_auth", "20261211200000_kcb_payments",
  "20261212100000_onboarding_applications", "20261214100000_password_reset",
];
const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
const say = (ok, text) => console.log(`${ok ? "OK     " : "PROBLEM"}  ${text}`);
if (!url) { say(false, "DATABASE_URL / DIRECT_DATABASE_URL is not set in backend/.env"); process.exit(1); }

let host = "unknown";
try { host = new URL(url).hostname; } catch { say(false, "the database URL is not a valid URL"); process.exit(1); }
console.log(`Database host: ${host}  (pooled: ${/-pooler/.test(host) ? "yes" : "no"})`);

const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15000, ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: true } });
let failed = false;
const problem = (text) => { failed = true; say(false, text); };
try {
  await client.connect();
  say(true, "connected to the database");
  const tables = (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rows.map((r) => r.table_name);
  console.log(`Tables found: ${tables.length ? tables.sort().join(", ") : "(none)"}`);
  for (const t of ["users", "listings", "password_resets"]) tables.includes(t) ? say(true, `table "${t}" exists`) : problem(`table "${t}" is MISSING: migrations have not been applied to this database`);

  if (tables.includes("_prisma_migrations")) {
    const rows = (await client.query("SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations")).rows;
    const done = new Set(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
    for (const m of EXPECTED) done.has(m) ? say(true, `migration applied: ${m}`) : problem(`migration NOT applied: ${m}`);
    for (const r of rows.filter((r) => !r.finished_at)) problem(`migration started but did not finish: ${r.migration_name}`);
  } else problem("no migration history (_prisma_migrations): run  npm run db:migrate:deploy");

  if (tables.includes("users")) {
    const total = (await client.query("SELECT count(*)::int AS n FROM users")).rows[0].n;
    const admins = (await client.query("SELECT email, status, failed_attempts, (locked_until IS NOT NULL AND locked_until > now()) AS locked FROM users WHERE role='admin'")).rows;
    console.log(`Accounts: ${total}`);
    if (!admins.length) problem("no administrator account exists: run  npm run db:seed:admin");
    for (const a of admins) {
      say(a.status === "active", `admin ${a.email || "(no email)"}: status ${a.status}${a.locked ? ", LOCKED after too many wrong passwords (wait 15 minutes)" : ""}`);
      if (a.status !== "active" || a.locked) failed = true;
    }
    const wanted = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    if (wanted && admins.length && !admins.some((a) => (a.email || "").toLowerCase() === wanted)) problem(`ADMIN_EMAIL in .env (${wanted}) does not match the administrator in the database`);
  }
} catch (error) {
  failed = true;
  say(false, `could not use the database: ${error.code || error.name}: ${String(error.message).replace(/postgres(ql)?:\/\/\S+/g, "[url hidden]")}`);
} finally { await client.end().catch(() => {}); }
console.log(failed ? "\nResult: problems found (see PROBLEM lines above)." : "\nResult: the database looks healthy.");
process.exit(failed ? 1 : 0);
