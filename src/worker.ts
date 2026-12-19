import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { PrismaClient } from "./generated/prisma-node/client";
import { SignJWT, jwtVerify } from "jose";
import { KcbError, getKcbToken, initiateKcb, kcbConfig, parseKcbCallback, verifyCallbackToken, type KcbBindings } from "./kcb";
import { settleKcbPayment } from "./payments";
import { accessFor, capabilitiesFor, capabilityGuard, mountOnboarding, onboardingEnabled, policyOf } from "./onboarding";
import { deniedMessage } from "./access";
import { mountSite, ADMIN_BASE, type StaticProvider } from "./site";
import { isDatabaseUnavailable, type ObjectStore } from "./runtime";
import { parseContacts, publicContacts } from "./contacts";
import { CLASS_LABEL, FILE_KIND, LAND_FILE_FIELDS, LISTING_TYPE_LAND, LISTING_TYPE_VEHICLE, VEHICLE_FILE_FIELDS, classOf, needsLogbook, parseVehicle, vehicleOrder, vehicleWhere } from "./vehicles";
import { SAMPLE_SELLER_EMAIL, SAMPLE_SELLER_NAME, sampleListings, samplePhotoUrl } from "./samples";
import { MECHANIC_DAYS, MECHANIC_FEE_DEFAULT, extendSubscription, isListed, parseMechanic, publicMechanic } from "./mechanics";

type Bindings = KcbBindings & {
  DATABASE_URL: string;
  JWT_SECRET: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  /** Shared database client. The Node runtime owns one bounded connection pool for the life of the process. */
  DB: PrismaClient;
  /** Object storage (Cloudinary, or Cloudflare R2 through its S3-compatible API). Keys are identical to the old R2 keys. */
  UPLOADS: ObjectStore;
  /** Serves files from backend/public (admin workspace and shared assets). */
  STATIC?: StaticProvider;
  API_LIMITER: Limiter;
  AUTH_LIMITER: Limiter;
  SUPPORT_LIMITER: Limiter;
  /** Resolves the client address from the connection and the trusted proxy configuration. Never reads arbitrary headers. */
  clientIp?: (req: Request, env: unknown) => string;
  /** Public marketplace origin (for the admin "View marketplace" link and old admin.html links). */
  PUBLIC_SITE_URL?: string;
  /** Canonical admin URL (shown on the public site's old admin.html redirect). */
  ADMIN_PUBLIC_URL?: string;
  NODE_ENV?: string;
  PAYMENT_MODE?: string;
  LISTING_FEE?: string;
  SURVEYOR_FEE?: string;
  MECHANIC_FEE?: string;
  MIN_PHOTOS?: string;
  /** "grace" (default) lets accounts that were sellers/surveyors before onboarding keep working; "enforce" requires approval for new restricted actions. */
  LEGACY_ACCESS?: string;
  /** "off" closes new seller/surveyor applications (rollback switch). */
  ONBOARDING_APPLICATIONS?: string;
  SUPPORT_PHONE?: string;
  SUPPORT_WHATSAPP?: string;
  SUPPORT_EMAIL?: string;
  SUPPORT_HOURS?: string;
  ADMIN_PHONE?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_NAME?: string;
};

type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
type PublicUser = {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  role: string;
  status: string;
};

type Variables = { db: PrismaClient; user: PublicUser | null };
type AppContext = Context<{ Bindings: Bindings; Variables: Variables }>;

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
const COOKIE = "ss_token";
class UploadValidationError extends Error {}

const normalizeDates = (value: any): any => {
  if (Array.isArray(value)) return value.map(normalizeDates);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalizeDates(child)]));
  }
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value))
    return value.slice(0, 19).replace("T", " ");
  return value;
};

const FILE_TYPES: Record<string, Record<string, string>> = {
  photos: { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" },
  video: { "video/mp4": ".mp4" },
  title_deed: { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png" },
  logbook: { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png" },
  search_doc: { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png" },
  seller_id: { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png" },
};
const withDatabase: MiddlewareHandler<any> = async (c, next) => {
  if (!c.env.JWT_SECRET || !c.env.DB) return c.json({ error: "Server configuration is incomplete." }, 500);
  if (new TextEncoder().encode(c.env.JWT_SECRET).length < 32)
    return c.json({ error: "JWT_SECRET must be at least 32 bytes." }, 500);
  c.set("db", c.env.DB);
  c.set("user", null);
  await next();
};
app.use("/api/*", withDatabase);
app.use(`${ADMIN_BASE}/*`, withDatabase);
app.use("/healthz", withDatabase);

app.use("*", async (c, next) => {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'; img-src 'self' data:; media-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  await next();
  if (c.req.path.startsWith("/api/") && c.res.headers.get("content-type")?.includes("application/json")) {
    const body = await c.res.clone().json();
    const headers = new Headers(c.res.headers);
    // Private by default. Only routes that are identical for everyone (the public car and mechanic lists) opt in to a short cache.
    if (!headers.get("Cache-Control")) headers.set("Cache-Control", "no-store");
    c.res = new Response(JSON.stringify(normalizeDates(body)), {
      status: c.res.status, statusText: c.res.statusText, headers,
    });
  }
});

const clientIp = (c: Context<any>): string => (c.env.clientIp ? c.env.clientIp(c.req.raw, c.env) : "unknown") || "unknown";
app.use("/api/*", async (c, next) => {
  const { success } = await c.env.API_LIMITER.limit({ key: clientIp(c) });
  if (!success) return c.json({ error: "Too many requests. Please wait and try again." }, 429);
  await next();
});

app.onError((error, c) => {
  // A database that cannot be reached is reported as unavailable, never as empty data.
  if (isDatabaseUnavailable(error)) {
    console.error("database unavailable:", (error as any)?.code || (error as Error)?.name);
    return c.json({ error: "The service is temporarily unavailable. Your data is safe. Please try again shortly." }, 503);
  }
  if ((error as Error)?.name === "StorageError") {
    // The file store (Cloudinary) refused or could not be reached. The reason goes to the log, never to the visitor.
    console.error(`file storage failed on ${c.req.method} ${c.req.path}: ${(error as Error).message}`);
    return c.json({ error: "We could not save your file just now. Please try again in a moment." }, 503);
  }
  console.error(error);
  return c.json({ error: "Something went wrong on our side. Please try again." }, 500);
});

const clean = (value: unknown, max = 500) =>
  String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
const normPhone = (value: unknown) => {
  let phone = String(value || "").replace(/[\s\-+]/g, "");
  if (/^0[17]\d{8}$/.test(phone)) phone = `254${phone.slice(1)}`;
  return /^254[17]\d{8}$/.test(phone) ? phone : null;
};
const normEmail = (value: unknown) => {
  const email = clean(value, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
};
const publicUser = (u: any): PublicUser => ({
  id: u.id, name: u.name, phone: u.phone, email: u.email, role: u.role, status: u.status,
});
const otpDigest = async (email: string, code: string, secret: string) => {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${email}:${code}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};
const sameDigest = (left: string, right: string) => {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
};
async function sendCodeEmail(c: AppContext, email: string, code: string) {
  const fromEmail = normEmail(c.env.EMAIL_FROM);
  const fromName = clean(c.env.EMAIL_FROM_NAME, 80).replace(/[<>]/g, "");
  if (!c.env.RESEND_API_KEY || !fromEmail || !fromName) return false;
  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${c.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${fromName} <${fromEmail}>`,
        to: [email],
        subject: "Your DingaSoko password reset code",
        text: `Your DingaSoko password reset code is ${code}. It expires in 10 minutes. If you did not ask to reset your password, you can ignore this email.`,
        html: `<p>Your DingaSoko password reset code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:5px">${code}</p><p>It expires in 10 minutes. If you did not ask to reset your password, you can ignore this email.</p>`,
      }),
    });
  } catch (error) {
    console.error("Resend email request failed", error);
    return false;
  }
  if (!response.ok) console.error("Resend email delivery failed", { status: response.status });
  return response.ok;
}
const fee = (value: string | undefined, fallback: number) => Number(value) || fallback;
// Fees set by the administrator (Fees page) win; the LISTING_FEE / SURVEYOR_FEE settings are the fallback, so nothing changes until an admin saves a fee.
async function feeOf(c: any, kind: "listing" | "surveyor" | "mechanic"): Promise<number> {
  const fallback = kind === "listing" ? fee(c.env.LISTING_FEE, 400) : kind === "mechanic" ? fee(c.env.MECHANIC_FEE, MECHANIC_FEE_DEFAULT) : fee(c.env.SURVEYOR_FEE, 700);
  try {
    const row = await c.get("db").setting.findUnique({ where: { key: `${kind}_fee` } });
    const amount = Number(row?.value);
    return Number.isSafeInteger(amount) && amount > 0 ? amount : fallback;
  } catch { return fallback; }
}
const parseId = (value: string) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const addAudit = (c: AppContext, actor_id: number, action: string, detail?: string) =>
  c.get("db").auditLog.create({ data: { actor_id, action, detail: detail || null } });

async function authenticate(c: AppContext) {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  let id: number;
  try {
    const secret = new TextEncoder().encode(c.env.JWT_SECRET);
    const { payload } = await jwtVerify(token, secret);
    id = Number(payload.uid);
  } catch {
    return null;
  }
  if (!Number.isSafeInteger(id)) return null;
  const user = await c.get("db").user.findUnique({
    where: { id },
    select: { id: true, name: true, phone: true, email: true, role: true, status: true },
  });
  return user?.status === "active" ? user : null;
}

const optionalAuth: MiddlewareHandler<{ Bindings: Bindings; Variables: Variables }> = async (c, next) => {
  c.set("user", await authenticate(c));
  await next();
};
const requireAuth: MiddlewareHandler<{ Bindings: Bindings; Variables: Variables }> = async (c, next) => {
  const user = await authenticate(c);
  if (!user) return c.json({ error: "Please log in to continue." }, 401);
  c.set("user", user);
  await next();
};
const requireRole = (...roles: string[]): MiddlewareHandler<{ Bindings: Bindings; Variables: Variables }> =>
  async (c, next) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "Please log in to continue." }, 401);
    if (!roles.includes(user.role)) return c.json({ error: "You do not have access to this." }, 403);
    c.set("user", user);
    await next();
  };
const issue = async (c: AppContext, user: PublicUser) => {
  const token = await new SignJWT({ uid: user.id })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("7d")
    .sign(new TextEncoder().encode(c.env.JWT_SECRET));
  setCookie(c, COOKIE, token, {
    httpOnly: true, sameSite: "Strict", secure: c.env.NODE_ENV === "production",
    path: "/", maxAge: 7 * 24 * 3600,
  });
};
/** Background work: Workers use waitUntil; the long-running Node process simply lets the promise finish. */
const defer = (c: Context<any>, work: Promise<unknown>) => {
  let ctx: { waitUntil(p: Promise<unknown>): void } | null = null;
  try { ctx = c.executionCtx; } catch { /* no execution context outside Workers */ }
  if (ctx) ctx.waitUntil(work);
  else work.catch(() => {});
};
const checkRequestHeader = (c: AppContext) => c.req.header("x-requested-with") === "shamba";
const onboardingDeps = {
  authenticate: (c: any) => authenticate(c), requireAuth, checkRequestHeader, clean, normPhone,
  addAudit: (c: any, actorId: number, action: string, detail?: string) => addAudit(c, actorId, action, detail),
};
// Seller/surveyor tools are restricted by approval, not by the role recorded at signup.
const requireCapability = capabilityGuard(onboardingDeps);
// Marketplace use (browse, favourites, enquiries) needs an account, never an approval. Admins use /admin.
const requireMember: MiddlewareHandler<{ Bindings: Bindings; Variables: Variables }> = async (c, next) => {
  const user = await authenticate(c);
  if (!user) return c.json({ error: "Please log in to continue." }, 401);
  if (user.role === "admin") return c.json({ error: "You do not have access to this." }, 403);
  c.set("user", user);
  await next();
};

app.get("/api/config", async (c) => c.json({
  listingFee: await feeOf(c, "listing"),
  surveyorFee: await feeOf(c, "surveyor"),
  mechanicFee: await feeOf(c, "mechanic"),
  minPhotos: fee(c.env.MIN_PHOTOS, 3),
  paymentMode: c.env.PAYMENT_MODE || "disabled",
  publicSiteUrl: c.env.PUBLIC_SITE_URL || "",
  onboardingEnabled: onboardingEnabled(c.env),
}));

app.post("/api/auth/register", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const limited = await c.env.AUTH_LIMITER.limit({ key: `${clientIp(c)}:register` });
  if (!limited.success) return c.json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const name = clean(b.name, 80), email = normEmail(b.email);
  // Every public signup is an ordinary marketplace account. Any role or licence in the payload is ignored:
  // seller and surveyor access is granted only through an approved application.
  if (name.length < 3) return c.json({ error: "Please enter your full name." }, 400);
  if (!email) return c.json({ error: "Enter a valid email address." }, 400);
  if (String(b.password || "").length < 8) return c.json({ error: "Password must have at least 8 characters." }, 400);
  const db = c.get("db");
  if (await db.user.findUnique({ where: { email }, select: { id: true } }))
    return c.json({ error: "This email already has an account. Try logging in." }, 409);
  const bcrypt = await import("bcryptjs");
  const password_hash = await bcrypt.hash(String(b.password), 12);
  let user;
  try {
    // No email is sent at signup: the account is created and signed in straight away.
    user = await db.user.create({ data: { name, phone: null, email, password_hash, role: "buyer" } });
  } catch (error) {
    if ((error as { code?: string })?.code === "P2002") return c.json({ error: "This email already has an account. Try logging in." }, 409);
    throw error;
  }
  const result = publicUser(user);
  await issue(c, result);
  return c.json({ user: result }, 201);
});

const RESET_MINUTES = 10, RESET_RESEND_SECONDS = 60, RESET_MAX_ATTEMPTS = 5;
const resetDigest = (email: string, code: string, secret: string) => otpDigest(`password-reset:${email}`, code, secret);
const emailConfigured = (c: AppContext) => !!(c.env.RESEND_API_KEY && normEmail(c.env.EMAIL_FROM) && clean(c.env.EMAIL_FROM_NAME, 80));

// Step 1: ask for a code. The answer is the same whether or not the email has an account.
app.post("/api/auth/forgot-password", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const limited = await c.env.AUTH_LIMITER.limit({ key: `${clientIp(c)}:forgot` });
  if (!limited.success) return c.json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const email = normEmail(b.email);
  if (!email) return c.json({ error: "Enter a valid email address." }, 400);
  if (!emailConfigured(c)) return c.json({ error: "Password reset email is not configured. Please contact support." }, 503);
  const db = c.get("db"), now = new Date(), generic = { sent: true, email, retryAfter: RESET_RESEND_SECONDS };
  await db.passwordReset.deleteMany({ where: { expires_at: { lte: now } } });
  const user = await db.user.findUnique({ where: { email }, select: { id: true, status: true } });
  if (!user || user.status !== "active") return c.json(generic, 202);
  const existing = await db.passwordReset.findUnique({ where: { email } });
  if (existing && existing.resend_after > now) return c.json(generic, 202); // already sent a code a moment ago
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const code_hash = await resetDigest(email, code, c.env.JWT_SECRET);
  const expires_at = new Date(now.getTime() + RESET_MINUTES * 60_000), resend_after = new Date(now.getTime() + RESET_RESEND_SECONDS * 1000);
  await db.passwordReset.upsert({
    where: { email }, create: { email, code_hash, expires_at, resend_after }, update: { code_hash, expires_at, resend_after, attempts: 0 },
  });
  if (!await sendCodeEmail(c, email, code)) {
    await db.passwordReset.deleteMany({ where: { email, code_hash } });
    console.error("password reset email could not be sent");
  }
  return c.json(generic, 202);
});

// Step 2: code + new password. A code works once and is dropped after five wrong tries.
app.post("/api/auth/reset-password", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const limited = await c.env.AUTH_LIMITER.limit({ key: `${clientIp(c)}:reset` });
  if (!limited.success) return c.json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const email = normEmail(b.email), code = String(b.code || "").trim(), password = String(b.password || "");
  if (!email || !/^\d{6}$/.test(code)) return c.json({ error: "Enter the six-digit code sent to your email." }, 400);
  if (password.length < 8) return c.json({ error: "Password must have at least 8 characters." }, 400);
  const db = c.get("db"), expired = { error: "That code has expired or is not valid. Request a new one and try again." };
  const pending = await db.passwordReset.findUnique({ where: { email } });
  if (!pending || pending.expires_at <= new Date()) {
    if (pending) await db.passwordReset.deleteMany({ where: { email, code_hash: pending.code_hash } });
    return c.json(expired, 400);
  }
  if (pending.attempts >= RESET_MAX_ATTEMPTS) {
    await db.passwordReset.deleteMany({ where: { email, code_hash: pending.code_hash } });
    return c.json({ error: "Too many incorrect codes. Request a new code." }, 429);
  }
  if (!sameDigest(await resetDigest(email, code, c.env.JWT_SECRET), pending.code_hash)) {
    await db.passwordReset.update({ where: { email }, data: { attempts: { increment: 1 } } });
    return c.json({ error: "That code is not correct." }, 400);
  }
  const bcrypt = await import("bcryptjs");
  const password_hash = await bcrypt.hash(password, 12);
  const changed = await db.$transaction(async (tx) => {
    const claimed = await tx.passwordReset.deleteMany({
      where: { email, code_hash: pending.code_hash, attempts: { lt: RESET_MAX_ATTEMPTS }, expires_at: { gt: new Date() } },
    });
    if (!claimed.count) return false;
    const updated = await tx.user.updateMany({ where: { email, status: "active" }, data: { password_hash, failed_attempts: 0, locked_until: null } });
    return updated.count > 0;
  });
  if (!changed) return c.json(expired, 400);
  return c.json({ ok: true });
});

// Only used to finish a signup that was started (and emailed a code) before signup became immediate. New signups never create these rows.
app.post("/api/auth/verify-email", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const limited = await c.env.AUTH_LIMITER.limit({ key: `${clientIp(c)}:verify-email` });
  if (!limited.success) return c.json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const email = normEmail(b.email), code = String(b.code || "").trim();
  if (!email || !/^\d{6}$/.test(code)) return c.json({ error: "Enter the six-digit code sent to your email." }, 400);
  const db = c.get("db"), pending = await db.emailVerification.findUnique({ where: { email } });
  if (!pending || pending.expires_at <= new Date()) {
    if (pending) await db.emailVerification.deleteMany({ where: { email, code_hash: pending.code_hash } });
    return c.json({ error: "That verification code has expired. Request a new one and try again." }, 400);
  }
  if (pending.attempts >= 5) return c.json({ error: "Too many incorrect codes. Request a new verification code." }, 429);
  if (!sameDigest(await otpDigest(email, code, c.env.JWT_SECRET), pending.code_hash)) {
    await db.emailVerification.update({
      where: { email }, data: { attempts: { increment: 1 } },
    });
    return c.json({ error: "That verification code is not correct." }, 400);
  }
  if (await db.user.findUnique({ where: { email }, select: { id: true } })) {
    await db.emailVerification.deleteMany({ where: { email, code_hash: pending.code_hash } });
    return c.json({ error: "This email already has an account. Try logging in." }, 409);
  }
  const user = await db.$transaction(async (tx) => {
    const claimed = await tx.emailVerification.deleteMany({
      where: { email, code_hash: pending.code_hash, attempts: { lt: 5 }, expires_at: { gt: new Date() } },
    });
    if (!claimed.count) return null;
    return tx.user.create({
      data: {
        // Never trust a stored role: rows written before this change may still say seller or surveyor.
        name: pending.name, phone: null, email, password_hash: pending.password_hash, role: "buyer",
      },
    });
  });
  if (!user) return c.json({ error: "That verification code has expired or was already used. Request a new one." }, 400);
  const result = publicUser(user);
  await issue(c, result);
  return c.json({ user: result }, 201);
});

app.post("/api/auth/login", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const limited = await c.env.AUTH_LIMITER.limit({ key: `${clientIp(c)}:login` });
  if (!limited.success) return c.json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const email = normEmail(b.email), generic = { error: "Email or password is not correct." };
  if (!email) return c.json(generic, 401);
  const user = await c.get("db").user.findUnique({ where: { email } });
  const bcrypt = await import("bcryptjs");
  if (!user) {
    await bcrypt.compare("x", "$2a$12$C6UzMDM.H6dfI/f/IKcEeO5bQe6Qv1o1p8Zr0eE3xX1v1Zq9o1b1e");
    return c.json(generic, 401);
  }
  if (user.locked_until && user.locked_until > new Date())
    return c.json({ error: "Too many wrong passwords. Try again in 15 minutes, or contact support." }, 429);
  const ok = await bcrypt.compare(String(b.password || ""), user.password_hash);
  if (!ok) {
    const failed = user.failed_attempts + 1;
    await c.get("db").user.update({
      where: { id: user.id },
      data: failed >= 5
        ? { failed_attempts: 0, locked_until: new Date(Date.now() + 15 * 60_000) }
        : { failed_attempts: failed },
    });
    return c.json(generic, 401);
  }
  if (user.status !== "active") return c.json({ error: user.status === "banned" ? "This account has been banned. Please contact support." : "This account has been suspended. Please contact support." }, 403);
  await c.get("db").user.update({ where: { id: user.id }, data: { failed_attempts: 0, locked_until: null } });
  const result = publicUser(user);
  await issue(c, result);
  return c.json({ user: result });
});

app.post("/api/auth/logout", (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});
app.get("/api/auth/me", optionalAuth, async (c) => {
  const user = c.get("user");
  if (!user) return c.json({ user: null });
  return c.json({ user: { ...user, capabilities: await capabilitiesFor(c.get("db"), user, c.env) } });
});
app.put("/api/auth/contact", requireCapability("seller", "manage"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (typeof body.phone !== "string") return c.json({ error: "Enter your contact phone number." }, 400);
  const phone = body.phone.trim() ? normPhone(body.phone) : null;
  if (body.phone.trim() && !phone) return c.json({ error: "Enter a Kenyan phone number, like 0712 345 678." }, 400);
  const user = c.get("user")!;
  if (!phone && !user.email) return c.json({ error: "Keep a phone number so buyers can reach you." }, 400);
  try {
    const updated = await c.get("db").user.update({ where: { id: user.id }, data: { phone } });
    return c.json({ user: publicUser(updated) });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002")
      return c.json({ error: "That phone number is already linked to another account." }, 409);
    throw error;
  }
});
app.post("/api/auth/password", requireAuth, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const user = await c.get("db").user.findUnique({ where: { id: c.get("user")!.id } });
  const bcrypt = await import("bcryptjs");
  if (!user || !(await bcrypt.compare(String(b.current || ""), user.password_hash)))
    return c.json({ error: "Your current password is not correct." }, 400);
  if (String(b.next || "").length < 8) return c.json({ error: "New password must have at least 8 characters." }, 400);
  await c.get("db").user.update({
    where: { id: user.id },
    data: { password_hash: await bcrypt.hash(String(b.next), 12) },
  });
  return c.json({ ok: true });
});

async function getFiles(c: AppContext, listing_id: number, kinds?: string[]) {
  return c.get("db").listingFile.findMany({
    where: { listing_id, ...(kinds ? { kind: { in: kinds } } : {}) },
    orderBy: { id: "asc" },
  });
}
async function putUploads(c: AppContext, fields: Record<string, File[]>) {
  const uploaded: { key: string; field: string; file: File }[] = [];
  try {
    for (const [field, files] of Object.entries(fields)) {
      const extensions = FILE_TYPES[field];
      if (!extensions) throw new UploadValidationError("One of the files is not an allowed type.");
      for (const file of files) {
        if (!(file instanceof File) || file.size > 30 * 1024 * 1024 || !extensions[file.type])
          throw new UploadValidationError("One of the files is not an allowed type.");
        const signature = new Uint8Array(await file.slice(0, 16).arrayBuffer());
        const valid = file.type === "image/jpeg" ? signature[0] === 255 && signature[1] === 216 && signature[2] === 255
          : file.type === "image/png" ? signature.slice(0, 8).join(",") === "137,80,78,71,13,10,26,10"
          : file.type === "image/webp" ? String.fromCharCode(...signature.slice(0, 4)) === "RIFF" && String.fromCharCode(...signature.slice(8, 12)) === "WEBP"
          : file.type === "application/pdf" ? String.fromCharCode(...signature.slice(0, 4)) === "%PDF"
          : file.type === "video/mp4" ? String.fromCharCode(...signature.slice(4, 8)) === "ftyp"
          : false;
        if (!valid) throw new UploadValidationError("One of the files is damaged or is not what it says it is.");
        if (field === "photos" && file.size > 8 * 1024 * 1024)
          throw new UploadValidationError("Each photo must be smaller than 8 MB.");
        const key = `${field === "photos" || field === "video" ? "public" : "private"}/${crypto.randomUUID()}${extensions[file.type]}`;
        await c.env.UPLOADS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
        uploaded.push({ key, field, file });
      }
    }
  } catch (error) {
    await Promise.all(uploaded.map(({ key }) => c.env.UPLOADS.delete(key)));
    throw error;
  }
  return uploaded;
}

app.get("/uploads/*", async (c) => {
  const key = c.req.path.slice("/uploads/".length);
  if (!key.startsWith("public/")) return c.notFound();
  const obj = await c.env.UPLOADS.get(key);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
      "Cache-Control": "public, max-age=604800",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

const cardSelect = {
  id: true, title: true, price: true, negotiable: true, county: true, subcounty: true,
  size_acres: true, land_use: true, water: true, title_checked: true, id_verified: true, created_at: true,
  listing_type: true, make: true, model: true, year: true, body_type: true, mileage_km: true, fuel: true,
  transmission: true, vehicle_condition: true, engine_cc: true, vehicle_class: true, battery_range_km: true, is_sample: true,
  files: { where: { kind: "photo" }, orderBy: { id: "asc" as const }, take: 5, select: { filename: true } },
};
// Public inventory is cars only. Listings from before DingaSoko (listing_type "land") stay reachable by their owner and the admin.
const liveWhere = () => ({ status: "live", listing_type: LISTING_TYPE_VEHICLE, expires_at: { gt: new Date() }, seller: { status: "active" } });
app.get("/api/listings", async (c) => {
  const q = c.req.query(), where: any = { ...liveWhere(), ...vehicleWhere(q) };
  if (q.verified === "1") where.title_checked = true;
  const limit = Math.min(Number(q.limit) || 12, 48), page = Math.max(Number(q.page) || 1, 1);
  const db = c.get("db");
  // The same for every visitor, so a short shared cache keeps busy periods off the database.
  c.header("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=60");
  const [total, found] = await Promise.all([
    db.listing.count({ where }),
    db.listing.findMany({
      where, select: cardSelect, orderBy: [vehicleOrder(q.sort), { id: "desc" }],
      take: limit, skip: (page - 1) * limit,
    }),
  ]);
  return c.json({
    total, page, pages: Math.ceil(total / limit),
    listings: found.map(({ files, ...listing }) => ({ ...listing, cover: files[0]?.filename || null, photos: files.map((f) => f.filename) })),
  });
});

app.get("/api/listings/mine", requireMember, async (c) => {
  const rows = await c.get("db").listing.findMany({
    where: { seller_id: c.get("user")!.id },
    include: { files: { where: { kind: "photo" }, orderBy: { id: "asc" }, take: 1 }, _count: { select: { enquiries: true } } },
    orderBy: { created_at: "desc" },
  });
  const now = new Date();
  return c.json({
    listings: rows.map(({ files, _count, ...l }) => ({
      ...l, state: l.status === "live" && l.expires_at && l.expires_at <= now ? "expired" : l.status,
      enquiries: _count.enquiries, cover: files[0]?.filename || null,
    })),
    fee: await feeOf(c, "listing"),
  });
});

app.get("/api/listings/favourites/mine", requireAuth, async (c) => {
  const rows = await c.get("db").favourite.findMany({
    where: { user_id: c.get("user")!.id, listing: liveWhere() },
    include: { listing: { select: cardSelect } },
  });
  return c.json({ listings: rows.map(({ listing }) => {
    const { files, ...data } = listing;
    return { ...data, cover: files[0]?.filename || null };
  }) });
});

app.get("/api/listings/:id", optionalAuth, async (c) => {
  const id = parseId(c.req.param("id"));
  if (!id) return c.json({ error: "This listing is no longer available." }, 404);
  const db = c.get("db"), user = c.get("user");
  const l = await db.listing.findUnique({ where: { id }, include: { seller: true } });
  const isOwner = !!user && (user.id === l?.seller_id || user.role === "admin");
  // Strangers only ever see live cars. Older land listings are reachable by their owner and the admin.
  if (!l || (l.status !== "live" || l.listing_type !== LISTING_TYPE_VEHICLE || !l.expires_at || l.expires_at <= new Date() || l.seller?.status !== "active") && !isOwner)
    return c.json({ error: "This listing is no longer available." }, 404);
  const [files, fav] = await Promise.all([
    getFiles(c, id, ["photo", "video"]),
    user ? db.favourite.findUnique({ where: { user_id_listing_id: { user_id: user.id, listing_id: id } } }) : null,
  ]);
  if (!isOwner) await db.listing.update({ where: { id }, data: { views: { increment: 1 } } });
  // The registration number is private review evidence, like the parcel number: it is never sent to the public page.
  const { seller, seller_id, parcel_no, registration_no, reject_reason, contact_phone, contact_whatsapp, contact_other, ...pub } = l;
  return c.json({
    listing: { ...pub, seller_name: seller.name, seller_since: seller.created_at, parcel_hint: parcel_no ? `••••${parcel_no.slice(-3)}` : null,
      // Any signed-in marketplace account can see contact details; guests cannot. Approval is not involved.
      // Sample listings have no seller to contact, so they never carry contact details.
      ...(user && !l.is_sample ? publicContacts(l, seller.phone, seller.email)
        : { seller_phone: null, seller_whatsapp: null, seller_other: null, seller_email: null }) },
    photos: files.filter((f) => f.kind === "photo").map((f) => `/uploads/${f.filename}`),
    video: files.find((f) => f.kind === "video") ? `/uploads/${files.find((f) => f.kind === "video")!.filename}` : null,
    isOwner: !!user && user.id === seller_id, favourite: !!fav,
  });
});

app.post("/api/listings/:id/favourite", requireAuth, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id"));
  if (!id || !await c.get("db").listing.findUnique({ where: { id }, select: { id: true } }))
    return c.json({ error: "Not found." }, 404);
  const key = { user_id_listing_id: { user_id: c.get("user")!.id, listing_id: id } };
  const has = await c.get("db").favourite.findUnique({ where: key });
  if (has) await c.get("db").favourite.delete({ where: key });
  else await c.get("db").favourite.create({ data: key.user_id_listing_id });
  return c.json({ favourite: !has });
});

app.post("/api/listings", requireCapability("seller", "operate"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const body = await c.req.parseBody({ all: true }) as Record<string, string | File | (string | File)[]>;
  // DingaSoko sends listing_type=vehicle. A submission without it is an older land listing and keeps its original rules.
  const rawType = typeof body.listing_type === "string" ? body.listing_type : "";
  if (rawType && rawType !== LISTING_TYPE_VEHICLE && rawType !== LISTING_TYPE_LAND) return c.json({ error: "Unknown listing type." }, 400);
  const listingType = rawType === LISTING_TYPE_VEHICLE ? LISTING_TYPE_VEHICLE : LISTING_TYPE_LAND;
  const isVehicle = listingType === LISTING_TYPE_VEHICLE;
  const allowedFiles: readonly string[] = isVehicle ? VEHICLE_FILE_FIELDS : LAND_FILE_FIELDS;
  const filesByField: Record<string, File[]> = {};
  for (const [key, value] of Object.entries(body)) {
    const values = Array.isArray(value) ? value : [value];
    const files = values.filter((v): v is File => v instanceof File);
    if (files.length && !allowedFiles.includes(key))
      return c.json({ error: "There was a problem with the files you sent." }, 400);
    if (files.length) filesByField[key] = files;
  }
  const allUploads = Object.values(filesByField).flat();
  if (allUploads.length > 20 || (filesByField.photos?.length || 0) > 15 ||
      allowedFiles.filter((key) => key !== "photos").some((key) => (filesByField[key]?.length || 0) > 1))
    return c.json({ error: "There was a problem with the files you sent." }, 400);
  if (Object.keys(body).length > 40) return c.json({ error: "There were too many form fields." }, 400);
  const get = (name: string) => {
    const value = body[name];
    return typeof value === "string" ? value : "";
  };
  const fail = (message: string) => c.json({ error: message }, 400);
  const num = (key: string) => Number(get(key));
  const coordinates = {
    lat: Number.isFinite(num("lat")) && get("lat") ? num("lat") : null,
    lng: Number.isFinite(num("lng")) && get("lng") ? num("lng") : null,
  };
  let data: Record<string, unknown>;
  if (isVehicle) {
    const parsed = parseVehicle(get);
    if (!parsed.ok) return fail(parsed.error);
    const cls = parsed.data.vehicle_class, noun = CLASS_LABEL[cls];
    if (!get("declare")) return fail(`Please tick the box to confirm that you own this ${noun} or are allowed to sell it, and that the information is true.`);
    if (needsLogbook(cls) ? !filesByField.logbook?.length || !filesByField.seller_id?.length : !filesByField.seller_id?.length)
      return fail(needsLogbook(cls) ? "Upload the logbook (vehicle registration document) and your ID. Only our review team sees them." : "Upload your ID. If the bike has a logbook or purchase receipt you may add it too. Only our review team sees them.");
    if ((filesByField.photos || []).length < fee(c.env.MIN_PHOTOS, 3))
      return fail(`Please upload at least ${fee(c.env.MIN_PHOTOS, 3)} photos of the ${noun}.`);
    // Vehicle details go in vehicle columns. size_acres and parcel_no stay empty: nothing here is filed as land.
    const contacts = parseContacts(get);
    if (!contacts.ok) return fail(contacts.error);
    data = { ...parsed.data, ...contacts.data, ...coordinates, listing_type: LISTING_TYPE_VEHICLE };
  } else {
    const title = clean(get("title"), 120), description = clean(get("description"), 3000);
    const price = Math.round(Number(get("price"))), county = clean(get("county"), 40), subcounty = clean(get("subcounty"), 60);
    const size_acres = Number(get("size_acres")), parcel_no = clean(get("parcel_no"), 60);
    if (title.length < 8) return fail("Give the listing a clear title (at least 8 letters).");
    if (description.length < 30) return fail("Please describe the farm in a few sentences.");
    if (!(price >= 10000)) return fail("Enter the asking price in KES.");
    if (!(size_acres > 0 && size_acres < 100000)) return fail("Enter the size of the land in acres.");
    if (!county || !subcounty) return fail("County and sub-county are needed.");
    if (!parcel_no) return fail("Enter the parcel (LR) number from the title deed.");
    if (!get("declare")) return fail("Please tick the box to confirm that the information is true.");
    if (!filesByField.title_deed?.length || !filesByField.seller_id?.length || !filesByField.search_doc?.length)
      return fail("Upload the title deed, the official search and your ID.");
    if ((filesByField.photos || []).length < fee(c.env.MIN_PHOTOS, 3))
      return fail(`Please upload at least ${fee(c.env.MIN_PHOTOS, 3)} photos of the farm.`);
    data = {
      title, description, price, negotiable: !!get("negotiable"), county, subcounty,
      ward: clean(get("ward"), 60) || null, landmark: clean(get("landmark"), 120) || null, ...coordinates,
      size_acres, land_use: clean(get("land_use"), 40) || null, soil: clean(get("soil"), 40) || null,
      water: clean(get("water"), 40) || null, road_access: clean(get("road_access"), 40) || null,
      electricity: !!get("electricity"), parcel_no,
      rates_cleared: clean(get("rates_cleared"), 20) || null,
      lcb_status: clean(get("lcb_status"), 40) || null, disputed: clean(get("disputed"), 20) || null,
    };
  }
  let stored: Awaited<ReturnType<typeof putUploads>> = [];
  try {
    stored = await putUploads(c, filesByField);
    const listing = await c.get("db").listing.create({
      data: {
        seller_id: c.get("user")!.id, ...data,
        files: { create: stored.map(({ key, field, file }) => ({
          kind: FILE_KIND[field], filename: key, original_name: clean(file.name, 120),
        })) },
      } as any,
    });
    return c.json({ id: listing.id, fee: await feeOf(c, "listing") }, 201);
  } catch (error) {
    await Promise.all(stored.map(({ key }) => c.env.UPLOADS.delete(key)));
    if (error instanceof UploadValidationError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

app.post("/api/listings/:id/sold", requireCapability("seller", "manage"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id"));
  if (!id) return c.json({ error: "Not found." }, 404);
  const result = await c.get("db").listing.updateMany({
    where: { id, seller_id: c.get("user")!.id, status: "live" }, data: { status: "sold" },
  });
  return result.count ? c.json({ ok: true }) : c.json({ error: "Not found." }, 404);
});

app.delete("/api/listings/:id", requireCapability("seller", "manage"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id"));
  const listing = id ? await c.get("db").listing.findFirst({
    where: { id, seller_id: c.get("user")!.id }, include: { files: true },
  }) : null;
  if (!listing) return c.json({ error: "Not found." }, 404);
  if (listing.status === "pending") return c.json({ error: "This listing is paid and waiting for review. Contact support if you want to remove it." }, 400);
  await c.get("db").listing.delete({ where: { id: listing.id } });
  await Promise.all(listing.files.map((file) => c.env.UPLOADS.delete(file.filename)));
  return c.json({ ok: true });
});

app.post("/api/enquiries", requireMember, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const id = parseId(String(b.listing_id || "")), message = clean(b.message, 1000);
  if (message.length < 5) return c.json({ error: "Please write a short message to the seller." }, 400);
  const listing = id ? await c.get("db").listing.findFirst({ where: { id, is_sample: false, ...liveWhere() }, select: { id: true, seller_id: true } }) : null;
  if (!listing) return c.json({ error: "This listing is no longer available." }, 404);
  if (listing.seller_id === c.get("user")!.id) return c.json({ error: "This is your own listing." }, 400);
  const pending = await c.get("db").enquiry.findFirst({
    where: { listing_id: id!, buyer_id: c.get("user")!.id, status: "pending" }, select: { id: true },
  });
  if (pending) return c.json({ error: "You already sent a message about this listing. Please wait for the seller to reply." }, 409);
  await c.get("db").enquiry.create({ data: { listing_id: id!, buyer_id: c.get("user")!.id, message } });
  return c.json({ ok: true }, 201);
});
app.get("/api/enquiries/received", requireCapability("seller", "manage"), async (c) => {
  const rows = await c.get("db").enquiry.findMany({
    where: { listing: { seller_id: c.get("user")!.id } },
    include: { listing: { select: { id: true, title: true } }, buyer: { select: { name: true, phone: true, email: true } } },
    orderBy: { created_at: "desc" },
  });
  return c.json({ enquiries: rows.map(({ listing, buyer, ...e }) => ({
    ...e, listing_id: listing.id, title: listing.title, buyer_name: buyer.name, buyer_phone: buyer.phone, buyer_email: buyer.email,
  })) });
});
app.get("/api/enquiries/sent", requireMember, async (c) => {
  const rows = await c.get("db").enquiry.findMany({
    where: { buyer_id: c.get("user")!.id },
    include: { listing: { select: { id: true, title: true, seller: { select: { name: true, phone: true, email: true } } } } },
    orderBy: { created_at: "desc" },
  });
  return c.json({ enquiries: rows.map(({ listing, ...e }) => ({
    ...e, listing_id: listing.id, title: listing.title, seller_name: listing.seller.name,
    seller_phone: listing.seller.phone,
    seller_email: listing.seller.email,
  })) });
});
app.post("/api/enquiries/:id/respond", requireCapability("seller", "manage"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const status = (await c.req.json().catch(() => ({})) as any).status;
  if (!["accepted", "declined"].includes(status)) return c.json({ error: "Invalid choice." }, 400);
  const id = parseId(c.req.param("id"));
  const updated = id ? await c.get("db").enquiry.updateMany({
    where: { id, listing: { seller_id: c.get("user")!.id } }, data: { status },
  }) : { count: 0 };
  return updated.count ? c.json({ ok: true }) : c.json({ error: "Not found." }, 404);
});

// Directory and job eligibility: the existing verified + subscribed rule, plus an approved onboarding application.
// Accounts that were surveyors before onboarding stay listed only while LEGACY_ACCESS is "grace".
const activeSurveyor = (env: Bindings) => ({
  verified: true, sub_until: { gt: new Date() },
  user: {
    status: "active",
    OR: [
      { surveyor_application: { is: { status: "approved" } } },
      ...(policyOf(env) === "grace" ? [{ role: "surveyor", surveyor_application: { is: null } }, { role: "surveyor", surveyor_application: { is: { status: { notIn: ["suspended", "revoked"] } } } }] : []),
    ],
  },
});
app.get("/api/surveyors", async (c) => {
  const county = clean(c.req.query("county"), 40);
  const rows = await c.get("db").surveyor.findMany({
    where: { ...activeSurveyor(c.env), ...(county ? { counties: { contains: county, mode: "insensitive" } } : {}) },
    include: { user: { select: { name: true } } }, orderBy: { user: { name: "asc" } },
  });
  return c.json({ surveyors: rows.map(({ user_id, user, ...s }) => ({ id: user_id, name: user.name, ...s })) });
});
app.get("/api/surveyors/me", requireCapability("surveyor", "manage"), async (c) => {
  const profile = await c.get("db").surveyor.findUnique({ where: { user_id: c.get("user")!.id } });
  return c.json({ profile: profile && { ...profile, subscribed: !!profile.sub_until && profile.sub_until > new Date() }, fee: await feeOf(c, "surveyor") });
});
app.put("/api/surveyors/me", requireCapability("surveyor", "operate"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  await c.get("db").surveyor.update({
    where: { user_id: c.get("user")!.id },
    data: { counties: clean(b.counties, 200), services: clean(b.services, 300), price_note: clean(b.price_note, 150), bio: clean(b.bio, 800) },
  });
  return c.json({ ok: true });
});

// ---- Mechanics: public directory, self-service profile (no verification), yearly fee ----
app.get("/api/mechanics", async (c) => {
  const county = clean(c.req.query("county"), 40), q = clean(c.req.query("q"), 60);
  const rows = await c.get("db").mechanic.findMany({
    where: {
      hidden: false, sub_until: { gt: new Date() }, user: { status: "active" },
      ...(county ? { county: { equals: county, mode: "insensitive" as const } } : {}),
      ...(q ? { OR: ["business_name", "town", "landmark", "services"].map((field) => ({ [field]: { contains: q, mode: "insensitive" as const } })) } : {}),
    },
    orderBy: [{ county: "asc" }, { town: "asc" }, { business_name: "asc" }], take: 200,
  });
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ mechanics: rows.map(publicMechanic) });
});
app.get("/api/mechanics/me", requireMember, async (c) => {
  const profile = await c.get("db").mechanic.findUnique({ where: { user_id: c.get("user")!.id } });
  const now = new Date();
  return c.json({
    profile: profile && { ...profile, phone: publicMechanic(profile).phone, listed: isListed(profile, now),
      days_left: profile.sub_until && profile.sub_until > now ? Math.ceil((profile.sub_until.getTime() - now.getTime()) / 86_400_000) : 0 },
    fee: await feeOf(c, "mechanic"), days: MECHANIC_DAYS,
  });
});
app.put("/api/mechanics/me", requireMember, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const parsed = parseMechanic(await c.req.json().catch(() => ({})));
  if (!parsed.ok) return c.json({ error: parsed.error, field: parsed.field }, 400);
  const user = c.get("user")!;
  await c.get("db").mechanic.upsert({ where: { user_id: user.id }, create: { user_id: user.id, ...parsed.data }, update: parsed.data });
  return c.json({ ok: true });
});
app.delete("/api/mechanics/me", requireMember, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  await c.get("db").mechanic.deleteMany({ where: { user_id: c.get("user")!.id } });
  return c.json({ ok: true });
});
app.post("/api/surveyors/requests", requireMember, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const user = c.get("user")!;
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const surveyorId = parseId(String(b.surveyor_id || ""));
  const surveyor = surveyorId ? await c.get("db").surveyor.findFirst({ where: { user_id: surveyorId, ...activeSurveyor(c.env) } }) : null;
  if (!surveyor) return c.json({ error: "This broker is not available." }, 404);
  if (surveyor.user_id === user.id) return c.json({ error: "You cannot send a request to yourself." }, 400);
  const note = clean(b.note, 800);
  if (note.length < 5) return c.json({ error: "Tell the broker a little about what you need." }, 400);
  await c.get("db").surveyRequest.create({ data: {
    surveyor_id: surveyor.user_id, requester_id: user.id, service: clean(b.service, 60),
    county: clean(b.county, 40), parcel_no: clean(b.parcel_no, 60), note,
  } });
  return c.json({ ok: true }, 201);
});
app.get("/api/surveyors/requests/received", requireCapability("surveyor", "manage"), async (c) => {
  const rows = await c.get("db").surveyRequest.findMany({
    where: { surveyor_id: c.get("user")!.id }, include: { requester: { select: { name: true, phone: true, email: true } } },
    orderBy: { created_at: "desc" },
  });
  return c.json({ requests: rows.map(({ requester, ...r }) => ({ ...r, client_name: requester.name, client_phone: requester.phone, client_email: requester.email })) });
});
app.get("/api/surveyors/requests/sent", requireAuth, async (c) => {
  const rows = await c.get("db").surveyRequest.findMany({
    where: { requester_id: c.get("user")!.id }, include: { surveyor: { include: { user: { select: { name: true, phone: true, email: true } } } } },
    orderBy: { created_at: "desc" },
  });
  return c.json({ requests: rows.map(({ surveyor, ...r }) => ({
    ...r, surveyor_name: surveyor.user.name, surveyor_phone: r.status === "accepted" ? surveyor.user.phone : null,
    surveyor_email: r.status === "accepted" ? surveyor.user.email : null,
  })) });
});
app.post("/api/surveyors/requests/:id/respond", requireCapability("surveyor", "manage"), async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const status = (await c.req.json().catch(() => ({})) as any).status;
  if (!["accepted", "declined", "done"].includes(status)) return c.json({ error: "Invalid choice." }, 400);
  const id = parseId(c.req.param("id"));
  const updated = id ? await c.get("db").surveyRequest.updateMany({
    where: { id, surveyor_id: c.get("user")!.id }, data: { status },
  }) : { count: 0 };
  return updated.count ? c.json({ ok: true }) : c.json({ error: "Not found." }, 404);
});

app.get("/api/support/config", (c) => c.json({
  phone: c.env.SUPPORT_PHONE || "", whatsapp: c.env.SUPPORT_WHATSAPP || "",
  email: c.env.SUPPORT_EMAIL || "", hours: c.env.SUPPORT_HOURS || "",
}));
app.post("/api/support", optionalAuth, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const limited = await c.env.SUPPORT_LIMITER.limit({ key: clientIp(c) });
  if (!limited.success) return c.json({ error: "You have sent many messages. Please wait a while, or call us." }, 429);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>, user = c.get("user");
  const name = user ? user.name : clean(b.name, 80), phone = user ? user.phone : normPhone(b.phone);
  const subject = clean(b.subject, 120), message = clean(b.message, 2000);
  if (name.length < 2) return c.json({ error: "Please tell us your name." }, 400);
  if (!user && !phone) return c.json({ error: "Enter a phone number we can reach you on." }, 400);
  if (subject.length < 3) return c.json({ error: "Please add a short subject." }, 400);
  if (message.length < 10) return c.json({ error: "Please write a little more so we can help." }, 400);
  const ticket = await c.get("db").ticket.create({
    data: {
      user_id: user?.id || null, name, phone, email: user?.email || clean(b.email, 120) || null, subject,
      messages: { create: { sender: "user", body: message } },
    },
  });
  return c.json({ ok: true, reference: `SS-${String(ticket.id).padStart(5, "0")}`, loggedIn: !!user }, 201);
});
app.get("/api/support/mine", requireAuth, async (c) => {
  const rows = await c.get("db").ticket.findMany({
    where: { user_id: c.get("user")!.id }, include: { messages: { orderBy: { id: "asc" }, select: { sender: true, body: true, created_at: true } } },
    orderBy: { updated_at: "desc" },
  });
  return c.json({ tickets: rows.map(({ messages, ...t }) => ({ ...t, messages })) });
});
app.post("/api/support/:id/reply", requireAuth, async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), body = clean(((await c.req.json().catch(() => ({})) as any).body), 2000);
  const ticket = id ? await c.get("db").ticket.findFirst({ where: { id, user_id: c.get("user")!.id }, select: { id: true } }) : null;
  if (!ticket) return c.json({ error: "Not found." }, 404);
  if (body.length < 2) return c.json({ error: "Write your message first." }, 400);
  await c.get("db").$transaction([
    c.get("db").ticketMessage.create({ data: { ticket_id: ticket.id, sender: "user", body } }),
    c.get("db").ticket.update({ where: { id: ticket.id }, data: { status: "open" } }),
  ]);
  return c.json({ ok: true });
});

app.post("/api/payments/initiate", requireAuth, async (c) => {
  const mode = c.env.PAYMENT_MODE || "disabled";
  if (mode !== "kcb" && mode !== "mock") return c.json({ error: "Payments are temporarily unavailable." }, 503);
  if (mode === "mock" && c.env.NODE_ENV === "production") return c.json({ error: "Payments are temporarily unavailable." }, 503);
  if (mode === "kcb") {
    try { kcbConfig(c.env); } catch { return c.json({ error: "Payments are temporarily unavailable." }, 503); }
  }
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>, user = c.get("user")!;
  const phone = normPhone(b.phone);
  if (!phone) return c.json({ error: "Enter the M-PESA phone number, like 0712 345 678." }, 400);
  let kind: string, ref_id: number, amount: number;
  const statuses = b.kind === "listing" || b.kind === "surveyor" ? await accessFor(c, user, b.kind === "listing" ? "seller" : "surveyor") : null;
  if (statuses && !(b.kind === "listing" ? statuses.canManage : statuses.canOperate))
    return c.json({ error: deniedMessage(b.kind === "listing" ? "seller" : "surveyor", statuses), code: "application_required", status: statuses.status }, 403);
  if (b.kind === "listing" && statuses?.canManage) {
    const listing = await c.get("db").listing.findFirst({
      where: { id: parseId(String(b.ref_id || "")) || -1, seller_id: user.id, status: { in: ["unpaid", "live"] } },
      select: { id: true },
    });
    if (!listing) return c.json({ error: "This listing cannot be paid for right now." }, 400);
    kind = "listing"; ref_id = listing.id; amount = await feeOf(c, "listing");
  } else if (b.kind === "surveyor" && statuses?.canOperate) {
    kind = "surveyor"; ref_id = user.id; amount = await feeOf(c, "surveyor");
  } else if (b.kind === "mechanic") {
    // Any signed-in member who has saved a mechanic profile may pay to list it; there is no approval step.
    const profile = user.role === "admin" ? null : await c.get("db").mechanic.findUnique({ where: { user_id: user.id }, select: { user_id: true } });
    if (!profile) return c.json({ error: "Save your mechanic profile first, then pay to go live." }, 400);
    kind = "mechanic"; ref_id = user.id; amount = await feeOf(c, "mechanic");
  } else return c.json({ error: "Nothing to pay for." }, 400);
  if (!Number.isSafeInteger(amount) || amount < 1) return c.json({ error: "Payments are temporarily unavailable." }, 503);
  const payment = await c.get("db").$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;
    const recent = await tx.payment.findFirst({
      where: { user_id: user.id, kind, ref_id, status: "pending", created_at: { gt: new Date(Date.now() - 600_000) } },
    });
    if (recent) return null;
    return tx.payment.create({ data: { user_id: user.id, kind, ref_id, amount, phone, provider: mode } });
  });
  if (!payment) return c.json({ error: "A payment is still awaiting confirmation. Check your phone and payment history before trying again in 10 minutes." }, 409);
  if (mode === "mock") {
    const db = c.get("db");
    defer(c, new Promise<void>((resolve) => setTimeout(resolve, 3500)).then(async () => {
      {
        await db.$transaction(async (tx) => {
        const current = await tx.payment.findUnique({ where: { id: payment.id } });
        if (!current || current.status !== "pending") return;
        await tx.payment.update({ where: { id: current.id }, data: { status: "success", provider_ref: `MOCK${Date.now()}`, completed_at: new Date() } });
        if (kind === "listing") {
          const listing = await tx.listing.findUnique({ where: { id: ref_id } });
          if (listing?.status === "unpaid") await tx.listing.update({ where: { id: ref_id }, data: { status: "pending" } });
          else if (listing?.status === "live") await tx.listing.update({ where: { id: ref_id }, data: { expires_at: new Date(Math.max(listing.expires_at?.getTime() || 0, Date.now()) + 30 * 86400_000) } });
        } else if (kind === "mechanic") {
          const mechanic = await tx.mechanic.findUnique({ where: { user_id: ref_id } });
          if (mechanic) await tx.mechanic.update({ where: { user_id: ref_id }, data: { sub_until: extendSubscription(mechanic.sub_until) } });
        } else {
          const surveyor = await tx.surveyor.findUnique({ where: { user_id: ref_id } });
          await tx.surveyor.update({ where: { user_id: ref_id }, data: { sub_until: new Date(Math.max(surveyor?.sub_until?.getTime() || 0, Date.now()) + 30 * 86400_000) } });
        }
        });
      }
    }).catch((error) => console.error("Mock payment completion failed:", error)));
  } else {
    try {
      const accepted = await initiateKcb(c.env, payment);
      // An authenticated callback may have arrived before the HTTP acknowledgment.
      await c.get("db").payment.updateMany({
        where: { id: payment.id, status: "pending", checkout_id: null },
        data: { checkout_id: accepted.checkoutId, merchant_id: accepted.merchantId },
      });
    } catch (error) {
      const uncertain = !(error instanceof KcbError) || error.uncertain;
      console.error("KCB initiation", { paymentId: payment.id, code: error instanceof KcbError ? error.code : "payment_storage_error" });
      if (uncertain) return c.json({ id: payment.id, amount, mode, pendingConfirmation: true }, 202);
      await c.get("db").payment.updateMany({
        where: { id: payment.id, status: "pending" }, data: { status: "failed", completed_at: new Date() },
      });
      return c.json({ error: "The payment request could not be sent. Please try again shortly." }, 502);
    }
  }
  return c.json({ id: payment.id, amount, mode }, 201);
});
app.get("/api/payments/mine", requireAuth, async (c) => {
  const payments = await c.get("db").payment.findMany({
    where: { user_id: c.get("user")!.id }, select: { id: true, kind: true, amount: true, status: true, created_at: true },
    orderBy: { id: "desc" }, take: 50,
  });
  return c.json({ payments });
});
app.get("/api/payments/:id", requireAuth, async (c) => {
  const id = parseId(c.req.param("id"));
  const payment = id ? await c.get("db").payment.findFirst({
    where: { id, user_id: c.get("user")!.id }, select: { id: true, amount: true, status: true },
  }) : null;
  return payment ? c.json({ payment }) : c.json({ error: "Not found." }, 404);
});
app.post("/api/payments/callback", async (c) => {
  const id = parseId(c.req.query("payment") || "");
  if (!id || !await verifyCallbackToken(c.env.KCB_CALLBACK_SECRET, id, c.req.query("token") || ""))
    return c.json({ error: "Forbidden." }, 403);
  const body = await c.req.json().catch(() => null);
  const callback = parseKcbCallback(body);
  if (!callback) return c.json({ error: "Invalid callback." }, 400);
  try {
    const result = await settleKcbPayment(c.get("db"), id, callback);
    if (result === "invalid") return c.json({ error: "Invalid payment." }, 400);
  } catch (error) {
    // Unique checkout/receipt constraints prevent a receipt crediting multiple payments.
    if ((error as { code?: string })?.code === "P2002") return c.json({ error: "Duplicate payment reference." }, 409);
    console.error("KCB callback storage failed", { paymentId: id });
    return c.json({ error: "Unable to record payment. Retry callback." }, 503);
  }
  return c.json({ ResultCode: 0, ResultDesc: "Accepted" });
});

app.use("/api/admin/*", requireRole("admin"));
// Check production connectivity without creating a payment or returning an access token.
app.post("/api/admin/payments/check", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  if (c.env.PAYMENT_MODE !== "kcb") return c.json({ error: "KCB payments are not enabled." }, 503);
  try {
    await getKcbToken(c.env);
    return c.json({ ok: true, provider: "kcb", authentication: "ready" });
  } catch (error) {
    const code = error instanceof KcbError ? error.code : "kcb_configuration_error";
    console.error("KCB authentication check", { code });
    return c.json({ ok: false, provider: "kcb", code }, 502);
  }
});
app.get("/api/admin/stats", async (c) => {
  const db = c.get("db"), now = new Date();
  const [pendingListings, liveListings, users, sellers, buyers, surveyorsToVerify, openTickets, monthPayments, allPayments, pendingApplications] =
    await Promise.all([
      db.listing.count({ where: { status: "pending" } }),
      db.listing.count({ where: { status: "live", is_sample: false, expires_at: { gt: now } } }),
      db.user.count({ where: { role: { not: "admin" } } }),
      db.user.count({ where: { OR: [{ role: "seller" }, { seller_application: { is: { status: "approved" } } }] } }),
      db.user.count({ where: { role: "buyer" } }),
      // Surveyors with no onboarding application yet (legacy accounts awaiting the old licence check).
      db.surveyor.count({ where: { verified: false, user: { surveyor_application: { is: null } } } }),
      db.ticket.count({ where: { status: "open" } }),
      db.payment.aggregate({ where: { status: "success", completed_at: { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) } }, _sum: { amount: true } }),
      db.payment.aggregate({ where: { status: "success" }, _sum: { amount: true } }),
      Promise.all([
        db.sellerApplication.count({ where: { status: { in: ["submitted", "under_review"] } } }),
        db.surveyorApplication.count({ where: { status: { in: ["submitted", "under_review"] } } }),
      ]).then(([seller, surveyor]) => ({ seller, surveyor, total: seller + surveyor })),
    ]);
  return c.json({
    pendingListings, liveListings, users, sellers, buyers, surveyorsToVerify, openTickets, pendingApplications,
    revenueMonth: monthPayments._sum.amount || 0, revenueTotal: allPayments._sum.amount || 0,
  });
});
app.get("/api/admin/listings", async (c) => {
  const status = clean(c.req.query("status"), 20), sample = c.req.query("sample");
  const rows = await c.get("db").listing.findMany({
    where: { ...(status ? { status } : {}), ...(sample === "1" ? { is_sample: true } : sample === "0" ? { is_sample: false } : {}) }, include: { seller: { select: { name: true, phone: true } } },
    orderBy: { created_at: "desc" }, take: 200,
  });
  return c.json({ listings: rows.map(({ seller, ...l }) => ({ ...l, seller: seller.name, seller_phone: seller.phone })) });
});
app.get("/api/admin/listings/:id", async (c) => {
  const id = parseId(c.req.param("id"));
  const listing = id ? await c.get("db").listing.findUnique({
    where: { id }, include: { seller: { select: { name: true, phone: true, email: true } }, files: { orderBy: { id: "asc" } } },
  }) : null;
  if (!listing) return c.json({ error: "Not found." }, 404);
  const { seller, files, ...data } = listing;
  return c.json({
    listing: { ...data, seller_name: seller.name, seller_phone: seller.phone, seller_email: seller.email },
    files: files.map(({ filename: _filename, ...file }) => file),
  });
});
// Sample listings: add the placeholder set once, remove one, or remove them all. Real listings are never touched.
const sampleSeller = async (c: AppContext) => {
  const db = c.get("db");
  const existing = await db.user.findUnique({ where: { email: SAMPLE_SELLER_EMAIL } });
  if (existing) return existing;
  const bcrypt = await import("bcryptjs");
  // The password is random and thrown away: nobody can sign in as this account.
  const password_hash = await bcrypt.hash(crypto.randomUUID() + crypto.randomUUID(), 10);
  return db.user.create({ data: { name: SAMPLE_SELLER_NAME, phone: null, email: SAMPLE_SELLER_EMAIL, password_hash, role: "buyer" } });
};
app.post("/api/admin/samples", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const db = c.get("db");
  if (await db.listing.count({ where: { is_sample: true } })) return c.json({ error: "Sample listings are already added. Remove them first if you want a fresh set." }, 409);
  const seller = await sampleSeller(c);
  const rows = sampleListings().map((row) => ({ ...row, seller_id: seller.id }));
  const made = await db.listing.createMany({ data: rows as any });
  await addAudit(c, c.get("user")!.id, "samples.add", `${made.count} sample listings`);
  return c.json({ ok: true, added: made.count }, 201);
});
// Copies one stock photo per sample listing into our own storage, so visitors never depend on another site being reachable.
// Works in small batches (the admin page calls it until "remaining" is 0). Only samples without a photo are touched.
app.post("/api/admin/samples/photos", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const db = c.get("db");
  const todo = await db.listing.findMany({ where: { is_sample: true, files: { none: { kind: "photo" } } }, select: { id: true, vehicle_class: true }, orderBy: { id: "asc" }, take: 12 });
  let added = 0, failed = 0;
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map(async (row) => {
      let key = "";
      try {
        const res = await fetch(samplePhotoUrl(row.vehicle_class, row.id), { redirect: "follow", signal: AbortSignal.timeout(12000) });
        const type = (res.headers.get("content-type") || "").split(";")[0].trim();
        const ext = ({ "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" } as Record<string, string>)[type];
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!res.ok || !ext || bytes.length < 2000 || bytes.length > 8 * 1024 * 1024) { failed++; return; }
        key = `public/${crypto.randomUUID()}${ext}`;
        await c.env.UPLOADS.put(key, bytes, { httpMetadata: { contentType: type } });
        await db.listingFile.create({ data: { listing_id: row.id, kind: "photo", filename: key, original_name: "sample-photo" + ext } });
        added++;
      } catch {
        failed++;
        if (key) await c.env.UPLOADS.delete(key).catch(() => {});
      }
    }));
  }
  const remaining = await db.listing.count({ where: { is_sample: true, files: { none: { kind: "photo" } } } });
  await addAudit(c, c.get("user")!.id, "samples.photos", `${added} added, ${failed} failed`);
  return c.json({ ok: true, added, failed, remaining });
});
const removeSampleFiles = async (c: AppContext, where: Record<string, unknown>) => {
  const files = await c.get("db").listingFile.findMany({ where: { listing: { is_sample: true, ...where } }, select: { filename: true } });
  await Promise.all(files.map((f) => c.env.UPLOADS.delete(f.filename).catch(() => {})));
};
app.post("/api/admin/samples/remove", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  await removeSampleFiles(c, {});
  const removed = await c.get("db").listing.deleteMany({ where: { is_sample: true } });
  await addAudit(c, c.get("user")!.id, "samples.remove_all", `${removed.count} sample listings`);
  return c.json({ ok: true, removed: removed.count });
});
app.delete("/api/admin/listings/:id", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id"));
  // Only sample listings are removed this way. A real listing is rejected so its seller gets a reason.
  if (id) await removeSampleFiles(c, { id });
  const removed = id ? await c.get("db").listing.deleteMany({ where: { id, is_sample: true } }) : { count: 0 };
  if (!removed.count) return c.json({ error: "Only sample listings can be removed here. Reject a real listing instead." }, 400);
  await addAudit(c, c.get("user")!.id, "samples.remove", `listing ${id}`);
  return c.json({ ok: true });
});
app.post("/api/admin/listings/:id/approve", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const updated = id ? await c.get("db").listing.updateMany({
    where: { id, status: "pending" },
    data: { status: "live", expires_at: new Date(Date.now() + 30 * 86400_000), reject_reason: null, title_checked: !!b.title_checked, id_verified: !!b.id_verified },
  }) : { count: 0 };
  if (!updated.count) return c.json({ error: "Only paid listings that are waiting for review can be approved." }, 400);
  await addAudit(c, c.get("user")!.id, "listing.approve", `listing ${id}`);
  return c.json({ ok: true });
});
app.post("/api/admin/listings/:id/reject", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), reason = clean(((await c.req.json().catch(() => ({})) as any).reason), 300);
  if (reason.length < 5) return c.json({ error: "Write the reason so the seller understands." }, 400);
  const updated = id ? await c.get("db").listing.updateMany({
    where: { id, status: { in: ["pending", "live"] } }, data: { status: "rejected", reject_reason: reason },
  }) : { count: 0 };
  if (!updated.count) return c.json({ error: "This listing cannot be rejected." }, 400);
  await addAudit(c, c.get("user")!.id, "listing.reject", `listing ${id}: ${reason}`);
  return c.json({ ok: true });
});
app.get("/api/admin/files/:id", async (c) => {
  const id = parseId(c.req.param("id"));
  const file = id ? await c.get("db").listingFile.findUnique({ where: { id } }) : null;
  if (!file) return c.notFound();
  await addAudit(c, c.get("user")!.id, "file.view", `file ${file.id} (${file.kind}) listing ${file.listing_id}`);
  const object = await c.env.UPLOADS.get(file.filename);
  if (!object) return c.notFound();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType || "application/octet-stream",
      "Content-Disposition": `inline; filename="${clean(file.original_name, 120).replace(/["\\\r\n]/g, "_") || "document"}"`,
    },
  });
});
app.get("/api/admin/users", async (c) => {
  const users = await c.get("db").user.findMany({
    where: { role: { not: "admin" } },
    select: {
      id: true, name: true, email: true, phone: true, role: true, status: true, created_at: true,
      seller_application: { select: { status: true } }, surveyor_application: { select: { status: true } },
    },
    orderBy: { id: "desc" }, take: 300,
  });
  return c.json({ users: users.map(({ seller_application, surveyor_application, ...u }) => ({
    ...u, seller_status: seller_application?.status ?? null, surveyor_status: surveyor_application?.status ?? null,
  })) });
});
app.post("/api/admin/users/:id/status", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), status = ((await c.req.json().catch(() => ({})) as any).status);
  if (!["active", "suspended", "banned"].includes(status)) return c.json({ error: "Invalid status." }, 400);
  const updated = id ? await c.get("db").user.updateMany({
    where: { id, role: { not: "admin" } }, data: { status },
  }) : { count: 0 };
  if (!updated.count) return c.json({ error: "Not found." }, 404);
  await addAudit(c, c.get("user")!.id, `user.${status}`, `user ${id}`);
  return c.json({ ok: true });
});
app.get("/api/admin/fees", async (c) => c.json({ listingFee: await feeOf(c, "listing"), surveyorFee: await feeOf(c, "surveyor"), mechanicFee: await feeOf(c, "mechanic") }));
app.post("/api/admin/fees", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const b = await c.req.json().catch(() => ({})) as Record<string, any>;
  const values: Record<string, number> = { listing_fee: Number(b.listingFee), surveyor_fee: Number(b.surveyorFee) };
  // Older admin pages do not send the mechanic fee: leave it unchanged then.
  if (b.mechanicFee !== undefined) values.mechanic_fee = Number(b.mechanicFee);
  for (const amount of Object.values(values))
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 250000) return c.json({ error: "Enter each fee as a whole number of shillings between 1 and 250,000." }, 400);
  const db = c.get("db");
  for (const [key, amount] of Object.entries(values))
    await db.setting.upsert({ where: { key }, create: { key, value: String(amount) }, update: { value: String(amount) } });
  await addAudit(c, c.get("user")!.id, "fees.update", `listing ${values.listing_fee}, surveyor ${values.surveyor_fee}${values.mechanic_fee ? `, mechanic ${values.mechanic_fee}` : ""}`);
  return c.json({ ok: true, listingFee: values.listing_fee, surveyorFee: values.surveyor_fee, mechanicFee: await feeOf(c, "mechanic") });
});
app.get("/api/admin/mechanics", async (c) => {
  const rows = await c.get("db").mechanic.findMany({ include: { user: { select: { name: true, email: true, phone: true, status: true } } }, orderBy: { created_at: "desc" }, take: 500 });
  const now = new Date();
  return c.json({ mechanics: rows.map(({ user, ...m }) => ({ ...m, owner: user.name, email: user.email, account_phone: user.phone, account_status: user.status, listed: isListed(m, now) && user.status === "active" })) });
});
app.post("/api/admin/mechanics/:id/hide", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), b = await c.req.json().catch(() => ({})) as Record<string, any>, hidden = b.hidden === true;
  const updated = id ? await c.get("db").mechanic.updateMany({ where: { user_id: id }, data: { hidden } }) : { count: 0 };
  if (!updated.count) return c.json({ error: "Mechanic not found." }, 404);
  await addAudit(c, c.get("user")!.id, hidden ? "mechanic.hide" : "mechanic.unhide", `user ${id}`);
  return c.json({ ok: true });
});
app.get("/api/admin/surveyors", async (c) => {
  const rows = await c.get("db").surveyor.findMany({
    include: { user: { select: { name: true, email: true, phone: true } } },
    orderBy: [{ verified: "asc" }, { user_id: "desc" }],
  });
  return c.json({ surveyors: rows.map(({ user, ...s }) => ({ ...s, name: user.name, email: user.email, phone: user.phone })) });
});
app.post("/api/admin/surveyors/:id/verify", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), verified = !!((await c.req.json().catch(() => ({})) as any).verified);
  // Accounts with an onboarding application are verified through its review, so the decision has an evidence trail.
  if (id && await c.get("db").surveyorApplication.findUnique({ where: { user_id: id }, select: { id: true } }))
    return c.json({ error: "This broker applied through onboarding. Use the verification queue to review, approve or revoke." }, 409);
  const updated = id ? await c.get("db").surveyor.updateMany({ where: { user_id: id }, data: { verified } }) : { count: 0 };
  if (!updated.count) return c.json({ error: "Not found." }, 404);
  await addAudit(c, c.get("user")!.id, verified ? "surveyor.verify" : "surveyor.unverify", `user ${id}`);
  return c.json({ ok: true });
});
app.get("/api/admin/payments", async (c) => {
  const rows = await c.get("db").payment.findMany({
    include: { user: { select: { name: true } } }, orderBy: { id: "desc" }, take: 300,
  });
  return c.json({ payments: rows.map(({ user, ...p }) => ({ ...p, name: user.name })) });
});
app.get("/api/admin/tickets", async (c) => {
  const status = clean(c.req.query("status"), 20);
  const db = c.get("db");
  const tickets = status
    ? await db.ticket.findMany({ where: { status }, orderBy: { updated_at: "desc" }, take: 200 })
    : await (async () => {
      const open = await db.ticket.findMany({ where: { status: "open" }, orderBy: { updated_at: "desc" }, take: 200 });
      const other = open.length < 200 ? await db.ticket.findMany({
        where: { status: { not: "open" } }, orderBy: { updated_at: "desc" }, take: 200 - open.length,
      }) : [];
      return [...open, ...other];
    })();
  return c.json({ tickets: tickets.map((t) => ({ ...t, registered: t.user_id !== null })) });
});
app.get("/api/admin/tickets/:id", async (c) => {
  const id = parseId(c.req.param("id"));
  const ticket = id ? await c.get("db").ticket.findUnique({
    where: { id }, include: { messages: { orderBy: { id: "asc" }, select: { sender: true, body: true, created_at: true } } },
  }) : null;
  if (!ticket) return c.json({ error: "Not found." }, 404);
  const { messages, ...data } = ticket;
  return c.json({ ticket: data, messages });
});
app.post("/api/admin/tickets/:id/reply", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), body = clean(((await c.req.json().catch(() => ({})) as any).body), 2000);
  if (body.length < 2) return c.json({ error: "Write your reply first." }, 400);
  const ticket = id ? await c.get("db").ticket.findUnique({ where: { id }, select: { id: true } }) : null;
  if (!ticket) return c.json({ error: "Not found." }, 404);
  await c.get("db").$transaction([
    c.get("db").ticketMessage.create({ data: { ticket_id: id!, sender: "admin", body } }),
    c.get("db").ticket.update({ where: { id: id! }, data: { status: "answered" } }),
  ]);
  return c.json({ ok: true });
});
app.post("/api/admin/tickets/:id/status", async (c) => {
  if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
  const id = parseId(c.req.param("id")), status = ((await c.req.json().catch(() => ({})) as any).status);
  if (!["open", "answered", "closed"].includes(status)) return c.json({ error: "Invalid status." }, 400);
  const updated = id ? await c.get("db").ticket.updateMany({ where: { id }, data: { status } }) : { count: 0 };
  return updated.count ? c.json({ ok: true }) : c.json({ error: "Not found." }, 404);
});

// Seller and surveyor onboarding. Mounted after the admin guard above so /api/admin/applications is admin-only.
mountOnboarding(app, onboardingDeps);
mountSite(app, { authenticate: (c: any) => authenticate(c) });

app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));
app.all("*", (c) => c.notFound());

export default app;
