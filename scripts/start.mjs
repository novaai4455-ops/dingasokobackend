// Production start: prepares the database, then starts the API (what `npm start` runs).
//   1. Applies pending migrations (`prisma migrate deploy`). It only adds what is missing and never resets or deletes data.
//   2. Makes sure the administrator account exists (`db:seed:admin`) when ADMIN_EMAIL and ADMIN_PASSWORD are set.
//      It never changes an existing account's password, and it refuses to create a second administrator.
// A failed step is logged (no secrets are printed) and the API still starts, so /healthz and the logs show the cause.
import "dotenv/config";
import { spawn, spawnSync } from "node:child_process";

const env = { ...process.env };
// Migrations need Neon's direct (non-pooled) host. When only the pooled URL is set, derive the direct one from it.
if (!env.DIRECT_DATABASE_URL && env.DATABASE_URL) {
  try {
    const u = new URL(env.DATABASE_URL);
    if (u.hostname.includes("-pooler")) { u.hostname = u.hostname.replace("-pooler", ""); env.DIRECT_DATABASE_URL = u.toString(); }
  } catch { /* an invalid DATABASE_URL is reported by the API itself */ }
}

const step = (label, command, args, shell = false) => {
  if (!env.DATABASE_URL) { console.error(`start: ${label} skipped, DATABASE_URL is not set`); return false; }
  console.log(`start: ${label}...`);
  const result = spawnSync(command, args, { stdio: "inherit", env, shell });
  const ok = result.status === 0;
  console[ok ? "log" : "error"](ok ? `start: ${label} done` : `start: ${label} FAILED (exit ${result.status ?? result.signal}); continuing`);
  return ok;
};

step("applying database migrations", "npx", ["--no-install", "prisma", "migrate", "deploy"], true);
if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) step("checking the administrator account", process.execPath, ["--import", "tsx", "scripts/seed-admin.ts"]);
else console.log("start: administrator check skipped (set ADMIN_EMAIL and ADMIN_PASSWORD to create the first administrator)");

const api = spawn(process.execPath, ["--import", "tsx", "src/node.ts"], { stdio: "inherit", env });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => api.kill(signal));
api.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
