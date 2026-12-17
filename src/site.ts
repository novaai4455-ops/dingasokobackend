// Health check and the admin workspace pages served from backend/public.
// "public" is only a folder name: the dashboard HTML, scripts and styles are served by guarded routes below,
// never by a catch-all static handler, and nothing private (uploads, exports, secrets) lives in that folder.
import type { Hono } from "hono";

export type StaticFile = { body: Uint8Array; type: string };
export type StaticProvider = (relativePath: string) => Promise<StaticFile | null>;
type Deps = { authenticate: (c: any) => Promise<{ id: number; role: string } | null> };

const PRIVATE = { "Cache-Control": "no-store, private", "Vary": "Cookie", "X-Robots-Tag": "noindex, nofollow" };
const noindex = { "X-Robots-Tag": "noindex, nofollow" };
/** Where the admin workspace lives. Set ADMIN_PATH (for example /manage-7k2q) to move it off the default /admin; unset keeps /admin. */
export const ADMIN_RESERVED = ["api", "uploads", "shared", "healthz", "livez", "favicon.ico", "assets", "css", "js"];
export const validAdminPath = (value: string) => /^\/[A-Za-z0-9][\w-]{2,63}$/.test(value) && !ADMIN_RESERVED.includes(value.slice(1).toLowerCase());
const configuredAdminPath = (typeof process !== "undefined" ? process.env.ADMIN_PATH : "") || "";
export const ADMIN_BASE = validAdminPath(configuredAdminPath) ? configuredAdminPath : "/admin";
const B = ADMIN_BASE;
const safeNext = (value: string | undefined) => (value && new RegExp(`^${B}(/[\\w./-]*)?$`).test(value) && !value.includes("..") ? value : B);

const page = (title: string, message: string, status: number, links: string) =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} - DingaSoko</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/shared/css/style.css"></head><body><main class="wrap" style="padding-block:64px;max-width:560px"><h1>${title}</h1><p>${message}</p><p>${links}</p></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", ...PRIVATE } });

export function mountSite(app: Hono<any>, deps: Deps) {
  app.get("/livez", (c) => c.json({ status: "ok" }, 200, { "Cache-Control": "no-store" }));

  // Readiness: confirms the database answers. Reveals nothing about configuration or data.
  app.get("/healthz", async (c) => {
    let ok = false;
    try {
      await Promise.race([c.get("db").$queryRaw`SELECT 1`, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000))]);
      ok = true;
    } catch { /* reported below without details */ }
    return c.json({ status: ok ? "ok" : "unavailable", database: ok ? "ok" : "unavailable" }, ok ? 200 : 503, { "Cache-Control": "no-store" });
  });

  const serve = async (c: any, relative: string, headers: Record<string, string>) => {
    const file = await c.env.STATIC?.(relative);
    if (!file) return c.notFound();
    // Admin pages are written for /admin. When the workspace is moved, point their own links at the configured path.
    if (B !== "/admin" && file.type.startsWith("text/html"))
      file.body = new TextEncoder().encode(new TextDecoder().decode(file.body).replace(/(["'])\/admin(?=["'/])/g, `$1${B}`));
    return new Response(file.body as any, { headers: { "Content-Type": file.type, "X-Content-Type-Options": "nosniff", ...headers } });
  };

  // Shared, non-sensitive assets (stylesheet, api helper, logo and imagery).
  app.get("/shared/*", (c) => serve(c, c.req.path.slice(1), { "Cache-Control": "public, max-age=3600" }));
  app.get("/favicon.ico", (c) => c.body(null, 204));

  // Old links keep working.
  if (B === "/admin") app.get("/admin.html", (c) => c.redirect("/admin", 301));

  // Sign-in page and its script are public (they contain no data); everything else under /admin needs an admin session.
  app.get(`${B}/login`, (c) => serve(c, "admin/login.html", { ...noindex, "Cache-Control": "no-store" }));
  app.get(`${B}/login.html`, (c) => c.redirect(`${B}/login`, 301));
  app.get(`${B}/assets/login.js`, (c) => serve(c, "admin/assets/login.js", { ...noindex, "Cache-Control": "no-store" }));

  const guard = async (c: any, next: () => Promise<void>) => {
    const user = await deps.authenticate(c);
    if (!user) {
      const to = safeNext(new URL(c.req.url).pathname);
      return c.redirect(`${B}/login?next=${encodeURIComponent(to)}`, 302);
    }
    if (user.role !== "admin") {
      const site = c.env.PUBLIC_SITE_URL;
      return page("Administrators only", "This workspace is for DingaSoko administrators. You are signed in with an ordinary account.", 403,
        `<a href="${B}/login">Sign in with a different account</a>${site ? ` &middot; <a href="${String(site).replace(/"/g, "")}">Back to the marketplace</a>` : ""}`);
    }
    await next();
  };
  app.use(`${B}/*`, async (c, next) => (c.req.path === `${B}/login` || c.req.path === `${B}/login.html` || c.req.path === `${B}/assets/login.js` ? next() : guard(c, next)));
  app.get(B, (c) => serve(c, "admin/index.html", PRIVATE));
  app.get(`${B}/`, (c) => c.redirect(B, 301));
  app.get(`${B}/index.html`, (c) => c.redirect(B, 301));
  app.get(`${B}/assets/*`, (c) => serve(c, "admin" + c.req.path.slice(B.length), PRIVATE));
}
