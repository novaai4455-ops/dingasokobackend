// Seller and surveyor onboarding: applications, private identity evidence and admin review.
// Mounted from worker.ts. Every decision is enforced here on the server; the browser only mirrors it.
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { ObjectStore } from "./runtime";
import type { PrismaClient } from "./generated/prisma-node/client";
import {
  APPLICANT_EDITABLE, CONSENT_VERSION, DOC_KINDS, DOC_TYPES, ID_TYPES, KINDS, MAX_DOC_BYTES, REVIEWER_ACTIONS,
  TRANSITIONS, canTransition, computeAccess, deniedMessage, legacyPolicy, missingForSubmit, signatureMatches,
  type Access, type Action, type Kind, type LegacyPolicy,
} from "./access";

export type OnboardingEnv = {
  UPLOADS: ObjectStore;
  LEGACY_ACCESS?: string;
  ONBOARDING_APPLICATIONS?: string;
};
type User = { id: number; name: string; phone: string | null; email: string | null; role: string; status: string };
type Vars = { db: PrismaClient; user: User | null };
type Ctx = Context<{ Bindings: OnboardingEnv; Variables: Vars }>;
type Mw = MiddlewareHandler<any>;

export type OnboardingDeps = {
  authenticate: (c: any) => Promise<User | null>;
  requireAuth: Mw;
  checkRequestHeader: (c: any) => boolean;
  clean: (value: unknown, max?: number) => string;
  normPhone: (value: unknown) => string | null;
  addAudit: (c: any, actor_id: number, action: string, detail?: string) => Promise<unknown>;
};

const APPLICATIONS_OFF = "Seller and broker applications are not open yet. Please check back soon.";
export const onboardingEnabled = (env: OnboardingEnv) => env.ONBOARDING_APPLICATIONS !== "off";
export const policyOf = (env: OnboardingEnv): LegacyPolicy => legacyPolicy(env.LEGACY_ACCESS);

const delegate = (db: PrismaClient, kind: Kind): any => (kind === "seller" ? db.sellerApplication : db.surveyorApplication);
const fk = (kind: Kind) => (kind === "seller" ? "seller_application_id" : "surveyor_application_id");
const parseKind = (value: string): Kind | null => ((KINDS as readonly string[]).includes(value) ? (value as Kind) : null);
const parseId = (value: string) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** Application status for each capability, in one round trip. */
export async function loadStatuses(db: PrismaClient, userId: number) {
  const [seller, surveyor] = await Promise.all([
    db.sellerApplication.findUnique({ where: { user_id: userId }, select: { status: true } }),
    db.surveyorApplication.findUnique({ where: { user_id: userId }, select: { status: true } }),
  ]);
  return { seller: seller?.status ?? null, surveyor: surveyor?.status ?? null };
}

export async function capabilitiesFor(db: PrismaClient, user: User, env: OnboardingEnv) {
  const statuses = await loadStatuses(db, user.id), policy = policyOf(env);
  return {
    seller: computeAccess("seller", user.role, statuses.seller, policy),
    surveyor: computeAccess("surveyor", user.role, statuses.surveyor, policy),
  };
}

/** Guard for restricted tools. "operate" starts new restricted work; "manage" works with existing records. */
export function capabilityGuard(deps: OnboardingDeps) {
  return (kind: Kind, level: "operate" | "manage"): Mw => async (c, next) => {
    const user = await deps.authenticate(c);
    if (!user) return c.json({ error: "Please log in to continue." }, 401);
    const statuses = await loadStatuses(c.get("db"), user.id);
    const access = computeAccess(kind, user.role, statuses[kind], policyOf(c.env));
    if (!(level === "operate" ? access.canOperate : access.canManage)) {
      return c.json({ error: deniedMessage(kind, access), code: "application_required", kind, status: access.status }, 403);
    }
    c.set("user", user);
    await next();
  };
}

export async function accessFor(c: { get: (key: any) => any; env: any }, user: User, kind: Kind): Promise<Access> {
  const statuses = await loadStatuses(c.get("db") as PrismaClient, user.id);
  return computeAccess(kind, user.role, statuses[kind], policyOf(c.env));
}

const publicDocument = (d: any) => ({
  id: d.id, kind: d.kind, original_name: d.original_name, content_type: d.content_type, size_bytes: d.size_bytes, created_at: d.created_at,
});
const SHOW_REASON = ["changes_requested", "rejected", "suspended", "revoked"];
function publicApplication(kind: Kind, app: any, docs: any[]) {
  return {
    kind, id: app.id, status: app.status, version: app.version,
    editable: (APPLICANT_EDITABLE as readonly string[]).includes(app.status),
    legal_name: app.legal_name, contact_phone: app.contact_phone, id_type: app.id_type,
    ...(kind === "surveyor" ? { license_no: app.license_no } : {}),
    consented: !!app.consented_at, submitted_at: app.submitted_at,
    decision_reason: SHOW_REASON.includes(app.status) ? app.decision_reason : null,
    documents: docs.map(publicDocument),
  };
}

const DAY = 86_400_000;
const RETENTION_DAYS: Record<string, number> = { reject: 90, revoke: 365 };

export function mountOnboarding(app: Hono<any>, deps: OnboardingDeps) {
  const { clean, normPhone, checkRequestHeader } = deps;
  const blockedOff: Mw = async (c, next) => {
    if (!onboardingEnabled(c.env)) return c.json({ error: APPLICATIONS_OFF }, 503);
    await next();
  };
  // Applicants must be ordinary marketplace users with an email address. Admins never apply.
  const applicantOnly: Mw = async (c, next) => {
    const user = c.get("user")!;
    if (user.role === "admin") return c.json({ error: "Administrator accounts cannot apply." }, 403);
    if (!user.email) return c.json({ error: "Add an email address to your account before applying." }, 403);
    await next();
  };
  const event = (db: PrismaClient | any, kind: Kind, applicationId: number, actor: number | null, action: string, extra: { from?: string; to?: string; reason?: string } = {}) =>
    db.applicationEvent.create({ data: {
      [fk(kind)]: applicationId, actor_id: actor, action, from_status: extra.from ?? null, to_status: extra.to ?? null, reason: extra.reason ?? null,
    } });

  // ---- Applicant ---------------------------------------------------------------------------------
  app.get("/api/onboarding", deps.requireAuth, async (c: Ctx) => {
    const user = c.get("user")!;
    const statuses = await loadStatuses(c.get("db"), user.id), policy = policyOf(c.env);
    const [sellerApp, surveyorApp] = await Promise.all([
      c.get("db").sellerApplication.findUnique({ where: { user_id: user.id } }),
      c.get("db").surveyorApplication.findUnique({ where: { user_id: user.id } }),
    ]);
    const summary = (kind: Kind, row: any) => ({
      ...computeAccess(kind, user.role, statuses[kind], policy),
      decision_reason: row && SHOW_REASON.includes(row.status) ? row.decision_reason : null,
      submitted_at: row?.submitted_at ?? null,
    });
    return c.json({ enabled: onboardingEnabled(c.env), seller: summary("seller", sellerApp), surveyor: summary("surveyor", surveyorApp) });
  });

  app.get("/api/onboarding/:kind", deps.requireAuth, async (c: Ctx) => {
    const kind = parseKind(c.req.param("kind")!);
    if (!kind) return c.json({ error: "Not found." }, 404);
    const user = c.get("user")!, db = c.get("db");
    const row = await delegate(db, kind).findUnique({ where: { user_id: user.id }, include: { documents: { orderBy: { id: "asc" } } } });
    const access = computeAccess(kind, user.role, row?.status, policyOf(c.env));
    return c.json({
      enabled: onboardingEnabled(c.env), access, idTypes: ID_TYPES, consentVersion: CONSENT_VERSION,
      application: row ? publicApplication(kind, row, row.documents) : null,
    });
  });

  // Save answers (creates the draft on first save). Partial answers are fine; format errors are not.
  app.put("/api/onboarding/:kind", deps.requireAuth, blockedOff, applicantOnly, async (c: Ctx) => {
    if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
    const kind = parseKind(c.req.param("kind")!);
    if (!kind) return c.json({ error: "Not found." }, 404);
    const user = c.get("user")!, db = c.get("db");
    const b = await c.req.json().catch(() => ({})) as Record<string, any>;
    const data: Record<string, unknown> = {};
    const errors: Record<string, string> = {};
    if (b.legal_name !== undefined) {
      const name = clean(b.legal_name, 120);
      if (name && name.length < 5) errors.legal_name = "Enter your full legal name as it appears on your ID.";
      data.legal_name = name || null;
    }
    if (b.contact_phone !== undefined) {
      const raw = clean(b.contact_phone, 20);
      const phone = raw ? normPhone(raw) : null;
      if (raw && !phone) errors.contact_phone = "Enter a Kenyan phone number, like 0712 345 678.";
      data.contact_phone = phone;
    }
    if (b.id_type !== undefined) {
      if (b.id_type && !(ID_TYPES as readonly string[]).includes(b.id_type)) errors.id_type = "Choose one of the listed ID types.";
      data.id_type = b.id_type || null;
    }
    if (kind === "surveyor" && b.license_no !== undefined) {
      const license = clean(b.license_no, 40);
      if (license && license.length < 3) errors.license_no = "Enter your licence or registration number.";
      data.license_no = license || null;
    }
    if (b.consent !== undefined) {
      data.consented_at = b.consent === true ? new Date() : null;
      data.consent_version = b.consent === true ? CONSENT_VERSION : null;
    }
    if (Object.keys(errors).length) return c.json({ error: "Please fix the highlighted fields.", fields: errors }, 400);

    const model = delegate(db, kind);
    let row = await model.findUnique({ where: { user_id: user.id } });
    if (!row) {
      try {
        row = await model.create({ data: { user_id: user.id, ...data } });
        await event(db, kind, row.id, user.id, "draft_created", { to: "draft" });
      } catch (error) {
        if ((error as { code?: string }).code !== "P2002") throw error;
        row = await model.findUnique({ where: { user_id: user.id } }); // a parallel request created it
      }
      if (!row) return c.json({ error: "Please try again." }, 409);
      if (row.status === "draft" && Object.keys(data).length) {
        // Created by a parallel request: apply this request's answers too.
        await model.updateMany({ where: { id: row.id, status: "draft" }, data });
      }
    } else {
      if (row.status === "approved") return c.json({ error: "You already have this access." }, 409);
      if (row.status === "suspended" || row.status === "revoked") return c.json({ error: deniedMessage(kind, computeAccess(kind, user.role, row.status, policyOf(c.env))) }, 403);
      if (!(APPLICANT_EDITABLE as readonly string[]).includes(row.status))
        return c.json({ error: "Your application is being reviewed and cannot be edited right now." }, 409);
      const reopened = row.status === "rejected";
      const updated = await model.updateMany({
        where: { id: row.id, status: row.status },
        data: { ...data, ...(reopened ? { status: "draft", decision_reason: null, retain_until: null, version: { increment: 1 } } : {}) },
      });
      if (!updated.count) return c.json({ error: "Your application changed. Reload and try again." }, 409);
      if (reopened) await event(db, kind, row.id, user.id, "reopened", { from: "rejected", to: "draft" });
    }
    const fresh = await model.findUnique({ where: { user_id: user.id }, include: { documents: { orderBy: { id: "asc" } } } });
    return c.json({ application: publicApplication(kind, fresh, fresh.documents) });
  });

  // One evidence file per kind. Replacing a file deletes the old one.
  app.post("/api/onboarding/:kind/documents", deps.requireAuth, blockedOff, applicantOnly, async (c: Ctx) => {
    if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
    const kind = parseKind(c.req.param("kind")!);
    if (!kind) return c.json({ error: "Not found." }, 404);
    const declared = Number(c.req.header("content-length") || 0);
    if (declared > MAX_DOC_BYTES + 64 * 1024) return c.json({ error: "That file is too large. Please choose one under 8 MB." }, 413);
    const user = c.get("user")!, db = c.get("db"), model = delegate(db, kind);
    const body = await c.req.parseBody().catch(() => null) as Record<string, string | File> | null;
    const docKind = body && typeof body.kind === "string" ? body.kind : "";
    const file = body?.file;
    if (!(DOC_KINDS[kind] as readonly string[]).includes(docKind)) return c.json({ error: "That document type is not needed here." }, 400);
    if (!(file instanceof File)) return c.json({ error: "Choose a file to upload." }, 400);
    if (file.size === 0) return c.json({ error: "That file is empty. Please choose another." }, 400);
    if (file.size > MAX_DOC_BYTES) return c.json({ error: "That file is too large. Please choose one under 8 MB." }, 413);
    const extension = DOC_TYPES[file.type];
    if (!extension) return c.json({ error: "Upload a PDF, JPG or PNG file." }, 400);
    if (!signatureMatches(file.type, new Uint8Array(await file.slice(0, 16).arrayBuffer())))
      return c.json({ error: "That file is damaged or is not what it says it is." }, 400);

    let row = await model.findUnique({ where: { user_id: user.id } });
    if (row && !(APPLICANT_EDITABLE as readonly string[]).includes(row.status))
      return c.json({ error: row.status === "approved" ? "You already have this access." : "Your application is being reviewed and cannot be edited right now." }, 409);
    if (row && ["suspended", "revoked"].includes(row.status)) return c.json({ error: "Contact support about your application." }, 403);

    // Private prefix, separate from the publicly served photos. The key is never returned by any API.
    const key = `private/onboarding/${kind}/${crypto.randomUUID()}${extension}`;
    await c.env.UPLOADS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
    let oldKey: string | null = null;
    try {
      if (!row) row = await model.create({ data: { user_id: user.id } }).catch(async (error: any) => {
        if (error?.code === "P2002") return model.findUnique({ where: { user_id: user.id } });
        throw error;
      });
      const stored = await db.$transaction(async (tx) => {
        const current = await (kind === "seller" ? tx.sellerApplication : tx.surveyorApplication as any).findUnique({ where: { id: row.id } });
        if (!current || !(APPLICANT_EDITABLE as readonly string[]).includes(current.status)) return null;
        const existing = await tx.applicationDocument.findFirst({ where: { [fk(kind)]: row.id, kind: docKind } });
        if (existing) { oldKey = existing.object_key; await tx.applicationDocument.delete({ where: { id: existing.id } }); }
        if (current.status === "rejected")
          await (kind === "seller" ? tx.sellerApplication : tx.surveyorApplication as any).update({ where: { id: row.id }, data: { status: "draft", decision_reason: null, retain_until: null, version: { increment: 1 } } });
        const created = await tx.applicationDocument.create({ data: {
          [fk(kind)]: row.id, kind: docKind, object_key: key, original_name: clean(file.name, 120) || null,
          content_type: file.type, size_bytes: file.size,
        } });
        await tx.applicationEvent.create({ data: { [fk(kind)]: row.id, actor_id: user.id, action: "document_added", reason: docKind } });
        return created;
      });
      if (!stored) { await c.env.UPLOADS.delete(key); return c.json({ error: "Your application changed. Reload and try again." }, 409); }
      if (oldKey) await c.env.UPLOADS.delete(oldKey).catch(() => {});
      return c.json({ document: publicDocument(stored) }, 201);
    } catch (error) {
      await c.env.UPLOADS.delete(key).catch(() => {});
      throw error;
    }
  });

  app.delete("/api/onboarding/:kind/documents/:id", deps.requireAuth, blockedOff, applicantOnly, async (c: Ctx) => {
    if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
    const kind = parseKind(c.req.param("kind")!), id = parseId(c.req.param("id")!);
    if (!kind || !id) return c.json({ error: "Not found." }, 404);
    const user = c.get("user")!, db = c.get("db");
    const row = await delegate(db, kind).findUnique({ where: { user_id: user.id } });
    if (!row) return c.json({ error: "Not found." }, 404);
    if (!(APPLICANT_EDITABLE as readonly string[]).includes(row.status)) return c.json({ error: "Your application is being reviewed and cannot be edited right now." }, 409);
    const doc = await db.applicationDocument.findFirst({ where: { id, [fk(kind)]: row.id } });
    if (!doc) return c.json({ error: "Not found." }, 404);
    await db.$transaction([
      db.applicationDocument.delete({ where: { id: doc.id } }),
      db.applicationEvent.create({ data: { [fk(kind)]: row.id, actor_id: user.id, action: "document_removed", reason: doc.kind } }),
    ]);
    await c.env.UPLOADS.delete(doc.object_key).catch(() => {});
    return c.json({ ok: true });
  });

  app.post("/api/onboarding/:kind/submit", deps.requireAuth, blockedOff, applicantOnly, async (c: Ctx) => {
    if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
    const kind = parseKind(c.req.param("kind")!);
    if (!kind) return c.json({ error: "Not found." }, 404);
    const user = c.get("user")!, db = c.get("db"), model = delegate(db, kind);
    const row = await model.findUnique({ where: { user_id: user.id }, include: { documents: true } });
    if (!row) return c.json({ error: "Start your application first." }, 404);
    if (!canTransition("submit", row.status))
      return c.json({ error: row.status === "approved" ? "You already have this access." : ["submitted", "under_review"].includes(row.status) ? "Your application is already with our team." : "This application cannot be submitted right now." }, 409);
    const missing = missingForSubmit(kind, row, row.documents.map((d: any) => d.kind));
    if (missing.length) return c.json({ error: "Some details are still missing.", fields: Object.fromEntries(missing.map((m) => [m.field, m.message])) }, 422);
    const moved = await db.$transaction(async (tx) => {
      const result = await (kind === "seller" ? tx.sellerApplication : tx.surveyorApplication as any).updateMany({
        where: { id: row.id, status: row.status, version: row.version },
        data: { status: "submitted", submitted_at: new Date(), decision_reason: null, version: { increment: 1 } },
      });
      if (!result.count) return false;
      await tx.applicationEvent.create({ data: { [fk(kind)]: row.id, actor_id: user.id, action: "submitted", from_status: row.status, to_status: "submitted" } });
      return true;
    });
    if (!moved) return c.json({ error: "Your application is already with our team." }, 409);
    return c.json({ ok: true, status: "submitted" });
  });

  // ---- Reviewers (admin only; /api/admin/* is already behind requireRole("admin")) -----------------
  app.get("/api/admin/applications", async (c: Ctx) => {
    const db = c.get("db");
    const kindParam = c.req.query("kind") || "", status = clean(c.req.query("status"), 20);
    const kinds = kindParam ? [parseKind(kindParam)].filter(Boolean) as Kind[] : [...KINDS];
    const statuses = status === "all" ? undefined : status ? [status] : ["submitted", "under_review"];
    const lists = await Promise.all(kinds.map(async (kind) => {
      const rows = await delegate(db, kind).findMany({
        where: statuses ? { status: { in: statuses } } : {},
        include: { user: { select: { name: true, email: true } }, _count: { select: { documents: true } } },
        orderBy: [{ submitted_at: "asc" }, { id: "asc" }], take: 200,
      });
      return rows.map((r: any) => ({
        kind, id: r.id, user_id: r.user_id, name: r.user.name, email: r.user.email, legal_name: r.legal_name,
        status: r.status, version: r.version, submitted_at: r.submitted_at, documents: r._count.documents,
        ...(kind === "surveyor" ? { license_no: r.license_no } : {}),
      }));
    }));
    return c.json({ applications: lists.flat().sort((a, b) => String(a.submitted_at ?? "9").localeCompare(String(b.submitted_at ?? "9"))) });
  });

  app.post("/api/admin/applications/purge-expired", async (c: Ctx) => {
    if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
    const db = c.get("db"), actor = c.get("user")!, dry = c.req.query("dry") === "1", now = new Date();
    let applications = 0, documents = 0;
    for (const kind of KINDS) {
      const rows = await delegate(db, kind).findMany({
        where: { retain_until: { lte: now }, status: { in: ["rejected", "revoked"] }, documents: { some: {} } },
        include: { documents: true },
      });
      for (const row of rows) {
        applications++; documents += row.documents.length;
        if (dry) continue;
        await db.applicationDocument.deleteMany({ where: { [fk(kind)]: row.id } });
        await event(db, kind, row.id, actor.id, "documents_purged", { reason: `${row.documents.length} file(s) past retention` });
        await Promise.all(row.documents.map((d: any) => c.env.UPLOADS.delete(d.object_key).catch(() => {})));
      }
    }
    await deps.addAudit(c, actor.id, dry ? "application.purge_dry_run" : "application.purge", `${applications} applications, ${documents} files`);
    return c.json({ dryRun: dry, applications, documents });
  });

  const loadFull = async (c: Ctx, kind: Kind, id: number) => delegate(c.get("db"), kind).findUnique({
    where: { id }, include: {
      user: { select: { id: true, name: true, email: true, phone: true, role: true, status: true, created_at: true } },
      documents: { orderBy: { id: "asc" } }, events: { orderBy: { id: "asc" } },
    },
  });

  app.get("/api/admin/applications/:kind/:id", async (c: Ctx) => {
    const kind = parseKind(c.req.param("kind")!), id = parseId(c.req.param("id")!);
    if (!kind || !id) return c.json({ error: "Not found." }, 404);
    const db = c.get("db"), actor = c.get("user")!;
    const row = await loadFull(c, kind, id);
    if (!row) return c.json({ error: "Not found." }, 404);
    await Promise.all([
      event(db, kind, id, actor.id, "viewed"),
      deps.addAudit(c, actor.id, "application.view", `${kind} application ${id}`),
    ]);
    const { user, documents, events, ...fields } = row;
    const related = kind === "seller"
      ? { listings: await db.listing.count({ where: { seller_id: user.id } }), live_listings: await db.listing.count({ where: { seller_id: user.id, status: "live" } }) }
      : { profile: await db.surveyor.findUnique({ where: { user_id: user.id }, select: { verified: true, sub_until: true, license_no: true } }) };
    const policy = policyOf(c.env);
    return c.json({
      kind, application: { ...fields, documents: documents.map(publicDocument) },
      applicant: { id: user.id, name: user.name, email: user.email, phone: user.phone, status: user.status, created_at: user.created_at, legacy: user.role === kind },
      access: computeAccess(kind, user.role, row.status, policy),
      events: events.map((e: any) => ({ id: e.id, actor_id: e.actor_id, action: e.action, from_status: e.from_status, to_status: e.to_status, reason: e.reason, created_at: e.created_at })),
      related,
      actions: REVIEWER_ACTIONS.filter((a) => canTransition(a, row.status) && row.user_id !== actor.id),
    });
  });

  // Sensitive file read: reviewers only, audited, never cached.
  app.get("/api/admin/applications/:kind/:id/documents/:docId", async (c: Ctx) => {
    const kind = parseKind(c.req.param("kind")!), id = parseId(c.req.param("id")!), docId = parseId(c.req.param("docId")!);
    if (!kind || !id || !docId) return c.json({ error: "Not found." }, 404);
    const db = c.get("db"), actor = c.get("user")!;
    const doc = await db.applicationDocument.findFirst({ where: { id: docId, [fk(kind)]: id } });
    if (!doc) return c.json({ error: "Not found." }, 404);
    await Promise.all([
      event(db, kind, id, actor.id, "document_viewed", { reason: doc.kind }),
      deps.addAudit(c, actor.id, "application.document_view", `${kind} application ${id} (${doc.kind})`),
    ]);
    const object = await c.env.UPLOADS.get(doc.object_key);
    if (!object) return c.json({ error: "Not found." }, 404);
    const extension = DOC_TYPES[doc.content_type] || "";
    return new Response(object.body, { headers: {
      "Content-Type": doc.content_type,
      "Content-Disposition": `inline; filename="${doc.kind}-${id}${extension}"`,
      "Cache-Control": "no-store, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    } });
  });

  app.post("/api/admin/applications/:kind/:id/decision", async (c: Ctx) => {
    if (!checkRequestHeader(c)) return c.json({ error: "Request blocked." }, 403);
    const kind = parseKind(c.req.param("kind")!), id = parseId(c.req.param("id")!);
    if (!kind || !id) return c.json({ error: "Not found." }, 404);
    const db = c.get("db"), actor = c.get("user")!;
    const b = await c.req.json().catch(() => ({})) as Record<string, any>;
    const action = String(b.action || "") as Action;
    if (!REVIEWER_ACTIONS.includes(action)) return c.json({ error: "Choose a valid decision." }, 400);
    const transition = TRANSITIONS[action], reason = clean(b.reason, 500);
    if (transition.needsReason && reason.length < 10) return c.json({ error: "Write a reason of at least 10 characters. The applicant may see it." }, 400);
    const row = await delegate(db, kind).findUnique({ where: { id }, include: { documents: true } });
    if (!row) return c.json({ error: "Not found." }, 404);
    if (row.user_id === actor.id) return c.json({ error: "You cannot review your own application." }, 403);
    if (!canTransition(action, row.status))
      return c.json({ error: `This application is ${row.status.replace("_", " ")}, so it cannot be ${transition.to.replace("_", " ")}.`, status: row.status, version: row.version }, 409);
    if (b.version !== undefined && Number(b.version) !== row.version)
      return c.json({ error: "Another reviewer changed this application. Reload it and review again.", status: row.status, version: row.version }, 409);
    if (action === "approve") {
      const missing = missingForSubmit(kind, row, row.documents.map((d: any) => d.kind));
      if (missing.length) return c.json({ error: "This application is missing details or evidence, so it cannot be approved." }, 422);
    }
    const now = new Date();
    const outcome = await db.$transaction(async (tx) => {
      const model = (kind === "seller" ? tx.sellerApplication : tx.surveyorApplication) as any;
      // Compare-and-set on status and version: two reviewers cannot both win.
      const result = await model.updateMany({
        where: { id, status: row.status, version: row.version },
        data: {
          status: transition.to, version: { increment: 1 }, reviewer_id: actor.id, reviewed_at: now,
          decision_reason: transition.needsReason ? reason : null,
          retain_until: RETENTION_DAYS[action] ? new Date(now.getTime() + RETENTION_DAYS[action] * DAY) : null,
        },
      });
      if (!result.count) return false;
      await tx.applicationEvent.create({ data: {
        [fk(kind)]: id, actor_id: actor.id, action, from_status: row.status, to_status: transition.to, reason: reason || null,
      } });
      if (kind === "surveyor") {
        if (transition.to === "approved") {
          await tx.surveyor.upsert({
            where: { user_id: row.user_id }, create: { user_id: row.user_id, license_no: row.license_no, verified: true },
            update: { license_no: row.license_no, verified: true },
          });
        } else if (["suspended", "revoked"].includes(transition.to)) {
          await tx.surveyor.updateMany({ where: { user_id: row.user_id }, data: { verified: false } });
        }
      }
      return true;
    });
    if (!outcome) return c.json({ error: "Another reviewer changed this application. Reload it and review again." }, 409);
    await deps.addAudit(c, actor.id, `application.${action}`, `${kind} application ${id}${reason ? `: ${reason}` : ""}`);
    const live = kind === "seller" && ["suspend", "revoke"].includes(action)
      ? await db.listing.count({ where: { seller_id: row.user_id, status: { in: ["live", "pending"] } } }) : undefined;
    return c.json({ ok: true, status: transition.to, version: row.version + 1, ...(live !== undefined ? { listingsToReview: live } : {}) });
  });
}
