// Real routes + real Prisma queries + real SQL (PGlite). R2 is an in-memory fake; email/Turnstile/KCB are mocked.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  KCB_ENV, decide, jpg, listingForm, makeApp, makeListing, makeUser, mockOutbound, pdf, png, startDatabase, submitApplication, upload, SECRET,
} from "./support/harness";

let db: Awaited<ReturnType<typeof startDatabase>>, ctx: ReturnType<typeof makeApp>, admin: { id: number };
const json = async (response: Response) => response.json() as Promise<any>;
before(async () => {
  db = await startDatabase();
  ctx = makeApp(db.prisma);
  admin = await makeUser(db.prisma, "admin");
});
after(async () => { await db.close(); });

const applicationId = async (kind: "seller" | "surveyor", userId: number) =>
  (await (kind === "seller" ? db.prisma.sellerApplication : db.prisma.surveyorApplication as any).findUnique({ where: { user_id: userId } })).id as number;

async function approvedSeller() {
  const user = await makeUser(db.prisma);
  assert.equal((await submitApplication(ctx, user.id, "seller")).status, 200);
  assert.equal((await decide(ctx, admin.id, "seller", await applicationId("seller", user.id), "approve")).status, 200);
  return user;
}
async function approvedSurveyor() {
  const user = await makeUser(db.prisma);
  assert.equal((await submitApplication(ctx, user.id, "surveyor")).status, 200);
  assert.equal((await decide(ctx, admin.id, "surveyor", await applicationId("surveyor", user.id), "approve")).status, 200);
  return user;
}

// ---------------------------------------------------------------------------------------------
test("signup creates one ordinary account immediately, sends no email, and ignores any role in the payload", async () => {
  const outbound = mockOutbound();
  const noEmail = makeApp(db.prisma, { RESEND_API_KEY: undefined, EMAIL_FROM: undefined, EMAIL_FROM_NAME: undefined });
  try {
    for (const claim of [{ role: "seller" }, { role: "surveyor", license_no: "LSK/999" }, { role: "admin" }, {}]) {
      const email = `signup-${Math.random().toString(36).slice(2)}@example.test`;
      // A deployment with no email settings at all must still sign people up.
      const registered = await noEmail.as(null, "/api/auth/register", { method: "POST", json: { name: "Alex Example", email, password: "example-password", "cf-turnstile-response": "ok", ...claim } });
      assert.equal(registered.status, 201, await registered.clone().text());
      assert.match(registered.headers.get("set-cookie") || "", /ss_token=/, "signed in straight away");
      assert.equal(await db.prisma.emailVerification.count({ where: { email } }), 0, "no pending verification row");
      assert.equal(outbound.codes.filter((entry) => entry.to === email).length, 0, "no email was sent");
      const created = await db.prisma.user.findUniqueOrThrow({ where: { email } });
      assert.equal(created.role, "buyer", `payload ${JSON.stringify(claim)} must not change the role`);
      assert.equal(await db.prisma.surveyor.count({ where: { user_id: created.id } }), 0);
      assert.equal(await db.prisma.sellerApplication.count({ where: { user_id: created.id } }), 0);
      const me = await json(await ctx.as(created.id, "/api/auth/me"));
      assert.equal(me.user.role, "buyer");
      assert.deepEqual([me.user.capabilities.seller.canOperate, me.user.capabilities.surveyor.canOperate], [false, false]);
      const again = await ctx.as(null, "/api/auth/register", { method: "POST", json: { name: "Alex Example", email: email.toUpperCase(), password: "example-password", "cf-turnstile-response": "ok" } });
      assert.equal(again.status, 409, "the same email cannot register twice");
    }
    assert.equal(outbound.calls.filter((call) => call.url.includes("api.resend.com")).length, 0);
    const weak = await ctx.as(null, "/api/auth/register", { method: "POST", json: { name: "Alex Example", email: "weak@example.test", password: "short", "cf-turnstile-response": "ok" } });
    assert.equal(weak.status, 400);
  } finally { outbound.restore(); }
});

test("a verification row written before this change that still says seller cannot create a seller", async () => {
  const email = "stale-row@example.test", code = "123456";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${email}:${code}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await db.prisma.emailVerification.create({ data: { email, name: "Stale Row", password_hash: "x", role: "seller", license_no: "OLD/1", code_hash: digest, expires_at: new Date(Date.now() + 600_000), resend_after: new Date() } });
  assert.equal((await ctx.as(null, "/api/auth/verify-email", { method: "POST", json: { email, code } })).status, 201);
  const created = await db.prisma.user.findUniqueOrThrow({ where: { email }, include: { surveyor: true } });
  assert.equal(created.role, "buyer"); assert.equal(created.surveyor, null);
});

test("client-supplied workspace hints, roles or query strings never change what the server allows", async () => {
  const user = await makeUser(db.prisma);
  for (const init of [{ headers: { "X-Workspace": "seller" } as Record<string, string> }, { headers: { Cookie: "workspace=admin" } as Record<string, string> }]) {
    const response = await ctx.as(user.id, "/api/admin/applications?workspace=admin&role=admin", init);
    assert.equal(response.status, 403);
    assert.equal((await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm(), headers: { "X-Workspace": "seller" } })).status, 403);
  }
  const me = await json(await ctx.as(user.id, "/api/auth/me?role=seller"));
  assert.equal(me.user.role, "buyer");
});

// ---------------------------------------------------------------------------------------------
test("an ordinary verified account can browse, save favourites and send enquiries", async () => {
  const owner = await approvedSeller(), buyer = await makeUser(db.prisma), listing = await makeListing(db.prisma, owner.id);
  const guest = await json(await ctx.as(null, `/api/listings/${listing.id}`));
  assert.equal(guest.listing.seller_phone, null); assert.equal(guest.listing.seller_email, null);
  const member = await json(await ctx.as(buyer.id, `/api/listings/${listing.id}`));
  assert.equal(member.listing.seller_email, owner.email);
  assert.equal((await json(await ctx.as(buyer.id, `/api/listings/${listing.id}/favourite`, { method: "POST" }))).favourite, true);
  assert.equal((await json(await ctx.as(buyer.id, "/api/listings/favourites/mine"))).listings.length, 1);
  assert.equal((await ctx.as(buyer.id, "/api/enquiries", { method: "POST", json: { listing_id: listing.id, message: "Can we visit on Saturday?" } })).status, 201);
  assert.equal((await ctx.as(buyer.id, "/api/enquiries", { method: "POST", json: { listing_id: listing.id, message: "Following up" } })).status, 409);
  assert.equal((await json(await ctx.as(buyer.id, "/api/enquiries/sent"))).enquiries.length, 1);
});

test("approved sellers and surveyors can still browse, favourite and enquire as ordinary members, but not on their own listing", async () => {
  const seller = await approvedSeller(), surveyor = await approvedSurveyor(), other = await approvedSeller();
  const listing = await makeListing(db.prisma, other.id), own = await makeListing(db.prisma, seller.id);
  for (const person of [seller, surveyor]) {
    assert.equal((await json(await ctx.as(person.id, `/api/listings/${listing.id}`))).listing.seller_email, other.email);
    assert.equal((await ctx.as(person.id, `/api/listings/${listing.id}/favourite`, { method: "POST" })).status, 200);
    assert.equal((await ctx.as(person.id, "/api/enquiries", { method: "POST", json: { listing_id: listing.id, message: "Is it still available?" } })).status, 201);
  }
  assert.equal((await ctx.as(seller.id, "/api/enquiries", { method: "POST", json: { listing_id: own.id, message: "Talking to myself" } })).status, 400);
  // The owner sees the received enquiry; the admin account cannot enquire at all.
  assert.equal((await json(await ctx.as(other.id, "/api/enquiries/received"))).enquiries.length, 2);
  assert.equal((await ctx.as(admin.id, "/api/enquiries", { method: "POST", json: { listing_id: listing.id, message: "Hello there" } })).status, 403);
});

// ---------------------------------------------------------------------------------------------
test("seller restricted tools are denied by the API until approval, and the deny reason follows the application", async () => {
  const user = await makeUser(db.prisma);
  const restricted = async () => {
    const results: Record<string, number> = {};
    results.create = (await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm() })).status;
    results.received = (await ctx.as(user.id, "/api/enquiries/received")).status;
    results.contact = (await ctx.as(user.id, "/api/auth/contact", { method: "PUT", json: { phone: "0712345678" } })).status;
    results.sold = (await ctx.as(user.id, "/api/listings/1/sold", { method: "POST" })).status;
    results.pay = (await ctx.as(user.id, "/api/payments/initiate", { method: "POST", json: { kind: "listing", ref_id: 1, phone: "0712345678" } })).status;
    return results;
  };
  const expectDenied = async (label: string) => {
    for (const [name, status] of Object.entries(await restricted())) {
      // payments are refused earlier (503) when no provider is configured in this fixture, which is also a refusal
      assert.ok([403, 503].includes(status), `${label}: ${name} returned ${status}`);
    }
    const denied = await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm() });
    assert.equal((await json(denied)).code, "application_required");
  };
  await expectDenied("no application");
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Wanjiru Example Kamau" } })).status, 200);
  await expectDenied("draft");
  // Evidence upload is the only thing available while applying.
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller/documents", upload("gov_id", pdf()))).status, 201);
  await expectDenied("draft with evidence");
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller", { method: "PUT", json: { contact_phone: "0712 345 678", id_type: "national_id", consent: true } })).status, 200);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller/submit", { method: "POST" })).status, 200);
  await expectDenied("submitted");
  const message = (await json(await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm() }))).error;
  assert.match(message, /being reviewed/);
  assert.equal(await db.prisma.listing.count({ where: { seller_id: user.id } }), 0, "no listing may be created");
  assert.equal(await db.prisma.listingFile.count({ where: { listing: { seller_id: user.id } } }), 0);
  assert.equal(ctx.r2.objects.size > 0, true); // the onboarding evidence only
  for (const key of ctx.r2.objects.keys()) assert.ok(key.startsWith("private/onboarding/"), key);
  // Browsing remains available to a pending applicant.
  assert.equal((await ctx.as(user.id, "/api/listings")).status, 200);
  assert.equal((await ctx.as(user.id, "/api/listings/mine")).status, 200);
});

test("pending, rejected and non-reviewer accounts cannot reach the review queue, evidence or decisions", async () => {
  const applicant = await makeUser(db.prisma), outsider = await makeUser(db.prisma), seller = await approvedSeller(), surveyor = await approvedSurveyor();
  await submitApplication(ctx, applicant.id, "seller");
  const id = await applicationId("seller", applicant.id);
  const doc = await db.prisma.applicationDocument.findFirstOrThrow({ where: { seller_application_id: id } });
  const routes: [string, string][] = [
    ["GET", "/api/admin/applications"], ["GET", `/api/admin/applications/seller/${id}`],
    ["GET", `/api/admin/applications/seller/${id}/documents/${doc.id}`], ["POST", `/api/admin/applications/seller/${id}/decision`],
    ["POST", "/api/admin/applications/purge-expired"],
  ];
  for (const person of [applicant, outsider, seller, surveyor]) {
    for (const [method, path] of routes) assert.equal((await ctx.as(person.id, path, method === "GET" ? { method } : { method, json: { action: "approve" } })).status, 403, `${method} ${path}`);
  }
  for (const [method, path] of routes) assert.equal((await ctx.as(null, path, method === "GET" ? { method } : { method, json: { action: "approve" } })).status, 401, `guest ${method} ${path}`);
  assert.equal((await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id } })).status, "submitted");
});

test("applicants cannot read, replace or delete anyone else's documents or application", async () => {
  const owner = await makeUser(db.prisma), intruder = await makeUser(db.prisma);
  await submitApplication(ctx, owner.id, "seller");
  const id = await applicationId("seller", owner.id);
  const doc = await db.prisma.applicationDocument.findFirstOrThrow({ where: { seller_application_id: id } });
  // The intruder has no application: a delete is simply "not found", and creates nothing.
  assert.equal((await ctx.as(intruder.id, `/api/onboarding/seller/documents/${doc.id}`, { method: "DELETE" })).status, 404);
  // With their own application, the same id still resolves to nothing, because lookups are scoped to the caller's application.
  await ctx.as(intruder.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Another Person Name" } });
  assert.equal((await ctx.as(intruder.id, `/api/onboarding/seller/documents/${doc.id}`, { method: "DELETE" })).status, 404);
  assert.equal(await db.prisma.applicationDocument.count({ where: { id: doc.id } }), 1);
  // Applicant endpoints only ever return the caller's own application.
  const mine = await json(await ctx.as(intruder.id, "/api/onboarding/seller"));
  assert.equal(mine.application.legal_name, "Another Person Name"); assert.deepEqual(mine.application.documents, []);
  assert.equal((await ctx.as(owner.id, `/api/admin/applications/seller/${id}/documents/${doc.id}`)).status, 403);
});

test("evidence uploads validate type, contents and size, and replace rather than accumulate", async () => {
  const user = await makeUser(db.prisma);
  const send = (kind: string, file: File) => ctx.as(user.id, "/api/onboarding/seller/documents", upload(kind, file));
  assert.equal((await send("gov_id", new File(["hello"], "id.txt", { type: "text/plain" }))).status, 400);
  assert.equal((await send("gov_id", new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "id.pdf", { type: "application/pdf" }))).status, 400, "png bytes declared as pdf");
  assert.equal((await send("gov_id", new File(["<html>%PDF-1"], "id.pdf", { type: "application/pdf" }))).status, 400);
  assert.equal((await send("gov_id", new File([], "empty.pdf", { type: "application/pdf" }))).status, 400);
  assert.equal((await send("licence_evidence", pdf())).status, 400, "a seller does not need licence evidence");
  assert.equal((await send("anything", pdf())).status, 400);
  assert.equal((await send("gov_id", new File([new Uint8Array(8 * 1024 * 1024 + 1).fill(0x25)], "big.pdf", { type: "application/pdf" }))).status, 413);
  assert.equal(ctx.r2.objects.size === 0 || [...ctx.r2.objects.keys()].every((key) => key.startsWith("private/onboarding/")), true);
  const before = ctx.r2.objects.size;
  const first = await send("gov_id", pdf("front.pdf")), second = await send("gov_id", png("front.png"));
  assert.equal(first.status, 201); assert.equal(second.status, 201);
  assert.equal(ctx.r2.objects.size, before + 1, "replacing a document deletes the previous object");
  const mine = await json(await ctx.as(user.id, "/api/onboarding/seller"));
  assert.equal(mine.application.documents.length, 1); assert.equal(mine.application.documents[0].original_name, "front.png");
  // No API response may carry storage keys or paths.
  for (const body of [JSON.stringify(mine), JSON.stringify(await json(second))]) assert.doesNotMatch(body, /private\/|object_key|onboarding\//);
  // jpg declared as pdf, and a real jpg, are checked by their bytes too
  assert.equal((await send("gov_id", new File([new Uint8Array([255, 216, 255, 224])], "id.pdf", { type: "application/pdf" }))).status, 400);
  assert.equal((await send("gov_id", jpg("id.jpg"))).status, 201);
});

test("submission is refused until everything needed is present, and duplicate submissions are refused", async () => {
  const user = await makeUser(db.prisma);
  assert.equal((await ctx.as(user.id, "/api/onboarding/surveyor/submit", { method: "POST" })).status, 404);
  await ctx.as(user.id, "/api/onboarding/surveyor", { method: "PUT", json: { legal_name: "Wanjiru Example Kamau" } });
  const incomplete = await ctx.as(user.id, "/api/onboarding/surveyor/submit", { method: "POST" });
  assert.equal(incomplete.status, 422);
  assert.deepEqual(Object.keys((await json(incomplete)).fields).sort(), ["consent", "contact_phone", "gov_id", "id_type", "licence_evidence", "license_no"]);
  const bad = await ctx.as(user.id, "/api/onboarding/surveyor", { method: "PUT", json: { contact_phone: "12345", id_type: "library_card" } });
  assert.equal(bad.status, 400); assert.deepEqual(Object.keys((await json(bad)).fields).sort(), ["contact_phone", "id_type"]);
  await ctx.as(user.id, "/api/onboarding/surveyor", { method: "PUT", json: { contact_phone: "0712345678", id_type: "passport", license_no: "LSK/77", consent: true } });
  await ctx.as(user.id, "/api/onboarding/surveyor/documents", upload("gov_id", pdf()));
  await ctx.as(user.id, "/api/onboarding/surveyor/documents", upload("licence_evidence", pdf()));
  const [a, b] = await Promise.all([1, 2].map(() => ctx.as(user.id, "/api/onboarding/surveyor/submit", { method: "POST" })));
  assert.deepEqual([a.status, b.status].sort(), [200, 409], "exactly one concurrent submission wins");
  assert.equal((await ctx.as(user.id, "/api/onboarding/surveyor/submit", { method: "POST" })).status, 409);
  assert.equal((await ctx.as(user.id, "/api/onboarding/surveyor", { method: "PUT", json: { legal_name: "Changed While Reviewing" } })).status, 409);
  assert.equal((await ctx.as(user.id, "/api/onboarding/surveyor/documents", upload("gov_id", pdf()))).status, 409);
  assert.equal(await db.prisma.surveyorApplication.count({ where: { user_id: user.id } }), 1, "never more than one active application");
  assert.equal(await db.prisma.applicationEvent.count({ where: { surveyor_application: { user_id: user.id }, action: "submitted" } }), 1);
});

test("admins and accounts without an email cannot apply", async () => {
  assert.equal((await ctx.as(admin.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Admin Person" } })).status, 403);
  const noEmail = await db.prisma.user.create({ data: { name: "Phone Only", phone: "254799000111", password_hash: "x", role: "buyer" } });
  assert.equal((await ctx.as(noEmail.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Phone Only Person" } })).status, 403);
});

// ---------------------------------------------------------------------------------------------
test("seller review: changes requested, correction, approval, then the existing listing flow works unchanged", async () => {
  const user = await makeUser(db.prisma);
  await submitApplication(ctx, user.id, "seller");
  const id = await applicationId("seller", user.id);
  const list = await json(await ctx.as(admin.id, "/api/admin/applications"));
  const row = list.applications.find((a: any) => a.id === id && a.kind === "seller");
  assert.equal(row.status, "submitted"); assert.equal(row.documents, 1);
  const detail = await json(await ctx.as(admin.id, `/api/admin/applications/seller/${id}`));
  assert.deepEqual(detail.actions.sort(), ["approve", "reject", "request_changes", "start_review"]);
  assert.doesNotMatch(JSON.stringify(detail), /private\/|object_key/);
  assert.equal((await decide(ctx, admin.id, "seller", id, "start_review")).status, 200);
  assert.equal((await decide(ctx, admin.id, "seller", id, "request_changes", "short")).status, 400, "a reason of at least 10 characters is required");
  assert.equal((await decide(ctx, admin.id, "seller", id, "request_changes", "The ID photo is blurry. Please upload it again.")).status, 200);
  const status = await json(await ctx.as(user.id, "/api/onboarding/seller"));
  assert.equal(status.application.status, "changes_requested"); assert.match(status.application.decision_reason, /blurry/);
  assert.equal(status.access.canOperate, false);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller/documents", upload("gov_id", png("clear.png")))).status, 201);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller/submit", { method: "POST" })).status, 200);
  assert.equal((await json(await ctx.as(user.id, "/api/onboarding/seller"))).application.decision_reason, null);
  assert.equal((await decide(ctx, admin.id, "seller", id, "approve")).status, 200);
  assert.equal((await json(await ctx.as(user.id, "/api/auth/me"))).user.capabilities.seller.level, "approved");
  // Existing listing validation, photo minimum, and fee are unchanged.
  const bad = await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm(3, { title: "Short" }) });
  assert.equal(bad.status, 400); assert.match((await json(bad)).error, /clear title/);
  assert.equal((await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm(2) })).status, 400);
  const created = await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm(3) });
  assert.equal(created.status, 201); const made = await json(created); assert.equal(made.fee, 400);
  assert.equal((await db.prisma.listing.findUniqueOrThrow({ where: { id: made.id } })).status, "unpaid");
  assert.equal((await db.prisma.listing.findUniqueOrThrow({ where: { id: made.id } })).seller_id, user.id);
  const trail = (await db.prisma.applicationEvent.findMany({ where: { seller_application_id: id }, orderBy: { id: "asc" } })).map((e) => e.action);
  for (const step of ["draft_created", "submitted", "start_review", "request_changes", "document_added", "approve", "viewed"]) assert.ok(trail.includes(step), `audit trail has ${step}`);
  assert.ok(await db.prisma.auditLog.findFirst({ where: { action: "application.approve" } }));
});

test("rejection shows the reason, can be corrected and resubmitted, and sets a retention date", async () => {
  const user = await makeUser(db.prisma);
  await submitApplication(ctx, user.id, "seller");
  const id = await applicationId("seller", user.id);
  assert.equal((await decide(ctx, admin.id, "seller", id, "reject", "The name does not match the ID document.")).status, 200);
  const row = await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id } });
  assert.equal(row.status, "rejected");
  assert.ok(row.retain_until && Math.abs(row.retain_until.getTime() - (Date.now() + 90 * 86_400_000)) < 60_000);
  assert.match((await json(await ctx.as(user.id, "/api/onboarding"))).seller.decision_reason, /does not match/);
  assert.equal((await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm() })).status, 403);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Wanjiru Example Kamau" } })).status, 200);
  const reopened = await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id } });
  assert.equal(reopened.status, "draft"); assert.equal(reopened.retain_until, null); assert.equal(reopened.decision_reason, null);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller/submit", { method: "POST" })).status, 200);
  assert.equal((await decide(ctx, admin.id, "seller", id, "approve")).status, 200);
});

test("revocation and suspension remove access immediately, with a reason, and approval is not automatic again", async () => {
  const user = await approvedSeller();
  const id = await applicationId("seller", user.id);
  const listing = await makeListing(db.prisma, user.id);
  assert.equal((await decide(ctx, admin.id, "seller", id, "revoke", "short")).status, 400);
  const suspended = await decide(ctx, admin.id, "seller", id, "suspend", "Under investigation after a buyer complaint.");
  assert.equal(suspended.status, 200); assert.equal((await json(suspended)).listingsToReview, 1);
  assert.equal((await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm() })).status, 403);
  assert.equal((await ctx.as(user.id, "/api/enquiries/received")).status, 403);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Trying To Edit Now" } })).status, 403);
  assert.equal((await decide(ctx, admin.id, "seller", id, "reinstate", "Investigation closed with no findings.")).status, 200);
  assert.equal((await ctx.as(user.id, "/api/enquiries/received")).status, 200);
  assert.equal((await decide(ctx, admin.id, "seller", id, "revoke", "Confirmed use of another person's documents.")).status, 200);
  assert.equal((await json(await ctx.as(user.id, "/api/auth/me"))).user.capabilities.seller.level, "blocked");
  assert.equal((await ctx.as(user.id, "/api/listings", { method: "POST", body: listingForm() })).status, 403);
  assert.equal((await ctx.as(user.id, "/api/onboarding/seller/submit", { method: "POST" })).status, 409);
  assert.equal((await decide(ctx, admin.id, "seller", id, "approve")).status, 409, "revoked is final");
  // Records are untouched: the listing still exists and the account can still browse.
  assert.equal(await db.prisma.listing.count({ where: { id: listing.id, seller_id: user.id } }), 1);
  assert.equal((await ctx.as(user.id, "/api/listings")).status, 200);
  assert.ok((await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id } })).retain_until);
});

test("two reviewers cannot both decide, stale versions are refused, and reviewers cannot approve themselves", async () => {
  const user = await makeUser(db.prisma), second = await makeUser(db.prisma, "admin");
  await submitApplication(ctx, user.id, "seller");
  const id = await applicationId("seller", user.id), row = await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id } });
  const results = await Promise.all([
    decide(ctx, admin.id, "seller", id, "approve", "", row.version), decide(ctx, second.id, "seller", id, "reject", "Documents were not readable at all.", row.version),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const final = await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id } });
  assert.ok(["approved", "rejected"].includes(final.status));
  assert.equal(final.version, row.version + 1, "exactly one decision applied");
  assert.equal(await db.prisma.applicationEvent.count({ where: { seller_application_id: id, action: { in: ["approve", "reject"] } } }), 1);
  // Stale version
  const other = await makeUser(db.prisma);
  await submitApplication(ctx, other.id, "seller");
  const otherId = await applicationId("seller", other.id);
  assert.equal((await decide(ctx, admin.id, "seller", otherId, "approve", "", 999)).status, 409);
  assert.equal((await decide(ctx, admin.id, "seller", otherId, "approve")).status, 200);
  // Self review: an application row that belongs to the reviewer
  const self = await db.prisma.sellerApplication.create({ data: { user_id: second.id, status: "submitted", legal_name: "Second Admin Person", contact_phone: "254712345678", id_type: "national_id", consented_at: new Date() } });
  assert.equal((await decide(ctx, second.id, "seller", self.id, "approve")).status, 403);
  assert.equal((await decide(ctx, admin.id, "seller", 99999, "approve")).status, 404);
  assert.equal((await decide(ctx, admin.id, "seller", id, "make_admin")).status, 400);
});

test("approval requires the evidence to be present", async () => {
  const user = await makeUser(db.prisma);
  const bare = await db.prisma.sellerApplication.create({ data: { user_id: user.id, status: "submitted", legal_name: "No Evidence Person", contact_phone: "254712345678", id_type: "national_id", consented_at: new Date() } });
  assert.equal((await decide(ctx, admin.id, "seller", bare.id, "approve")).status, 422);
  assert.equal((await db.prisma.sellerApplication.findUniqueOrThrow({ where: { id: bare.id } })).status, "submitted");
});

test("document reads are reviewer-only, audited, uncached and safe to render", async () => {
  const user = await makeUser(db.prisma);
  await submitApplication(ctx, user.id, "seller");
  const id = await applicationId("seller", user.id), doc = await db.prisma.applicationDocument.findFirstOrThrow({ where: { seller_application_id: id } });
  const response = await ctx.as(admin.id, `/api/admin/applications/seller/${id}/documents/${doc.id}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store, private");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.match(response.headers.get("content-disposition")!, /^inline; filename="gov_id-\d+\.pdf"$/, "the original file name is not echoed back");
  assert.match(await response.text(), /^%PDF-/);
  assert.ok(await db.prisma.applicationEvent.findFirst({ where: { seller_application_id: id, action: "document_viewed", actor_id: admin.id } }));
  const audit = await db.prisma.auditLog.findFirstOrThrow({ where: { action: "application.document_view" }, orderBy: { id: "desc" } });
  assert.doesNotMatch(audit.detail || "", /private\/|\.pdf/);
  assert.equal((await ctx.as(admin.id, `/api/admin/applications/seller/${id}/documents/999999`)).status, 404);
  const other = await makeUser(db.prisma); await submitApplication(ctx, other.id, "seller");
  assert.equal((await ctx.as(admin.id, `/api/admin/applications/seller/${await applicationId("seller", other.id)}/documents/${doc.id}`)).status, 404, "a document id only resolves inside its own application");
});

test("the existing public photo route never serves onboarding evidence", async () => {
  const user = await makeUser(db.prisma);
  await submitApplication(ctx, user.id, "seller");
  const key = [...ctx.r2.objects.keys()].find((k) => k.startsWith("private/onboarding/"))!;
  const publicRoute = (await import("../src/worker")).default.routes.find((r) => r.path === "/uploads/*")!;
  const probe = (await import("hono")).Hono, app = new probe<any>();
  app.get("/uploads/*", publicRoute.handler as any);
  const response = await app.request("/uploads/" + key, {}, { UPLOADS: ctx.r2 });
  assert.equal(response.status, 404);
});

// ---------------------------------------------------------------------------------------------
test("surveyor: nothing is visible or usable before approval; approval creates the profile; revocation hides it", async () => {
  const user = await makeUser(db.prisma);
  await submitApplication(ctx, user.id, "surveyor");
  const id = await applicationId("surveyor", user.id);
  for (const [method, path, body] of [["GET", "/api/surveyors/me"], ["PUT", "/api/surveyors/me", { counties: "Meru" }], ["GET", "/api/surveyors/requests/received"], ["POST", "/api/surveyors/requests/1/respond", { status: "accepted" }]] as const)
    assert.equal((await ctx.as(user.id, path, { method, json: body })).status, 403, `${method} ${path}`);
  assert.equal(await db.prisma.surveyor.count({ where: { user_id: user.id } }), 0, "no surveyor profile before approval");
  assert.equal((await decide(ctx, admin.id, "surveyor", id, "approve")).status, 200);
  const profile = await db.prisma.surveyor.findUniqueOrThrow({ where: { user_id: user.id } });
  assert.equal(profile.verified, true); assert.equal(profile.license_no, "LSK/1234"); assert.equal(profile.sub_until, null);
  assert.equal((await ctx.as(user.id, "/api/surveyors/me")).status, 200);
  // Existing directory rule still applies: verified AND subscribed.
  const listed = async () => (await json(await ctx.as(null, "/api/surveyors"))).surveyors.some((s: any) => s.id === user.id);
  assert.equal(await listed(), false, "approved but not subscribed");
  await db.prisma.surveyor.update({ where: { user_id: user.id }, data: { sub_until: new Date(Date.now() + 86_400_000), counties: "Meru" } });
  assert.equal(await listed(), true);
  assert.equal((await json(await ctx.as(null, "/api/surveyors?county=Meru"))).surveyors.some((s: any) => s.id === user.id), true);
  const listing = (await json(await ctx.as(null, "/api/surveyors"))).surveyors.find((s: any) => s.id === user.id);
  assert.doesNotMatch(JSON.stringify(listing), /gov_id|id_type|legal_name|private/, "no identity data in the public directory");
  assert.equal((await decide(ctx, admin.id, "surveyor", id, "revoke", "Licence was not valid at the time of review.")).status, 200);
  assert.equal(await listed(), false);
  assert.equal((await db.prisma.surveyor.findUniqueOrThrow({ where: { user_id: user.id } })).verified, false);
  assert.equal((await ctx.as(user.id, "/api/surveyors/requests/received")).status, 403);
});

test("surveyor requests, enquiries and subscription payment follow approval; sellers can still request surveys", async () => {
  const outbound = mockOutbound(), kcb = makeApp(db.prisma, KCB_ENV);
  try {
    const applicant = await makeUser(db.prisma), surveyor = await approvedSurveyor(), seller = await approvedSeller();
    await submitApplication(ctx, applicant.id, "surveyor");
    const pay = (uid: number, body: object) => kcb.as(uid, "/api/payments/initiate", { method: "POST", json: { phone: "0712345678", ...body } });
    const denied = await pay(applicant.id, { kind: "surveyor" });
    assert.equal(denied.status, 403); assert.equal((await json(denied)).code, "application_required");
    assert.equal(await db.prisma.payment.count({ where: { user_id: applicant.id } }), 0);
    assert.equal((await pay(applicant.id, { kind: "listing", ref_id: 1 })).status, 403);
    const ok = await pay(surveyor.id, { kind: "surveyor" });
    assert.equal(ok.status, 201, await ok.clone().text());
    assert.equal((await json(ok)).amount, 700);
    const payment = await db.prisma.payment.findFirstOrThrow({ where: { user_id: surveyor.id } });
    assert.deepEqual([payment.kind, payment.ref_id, payment.amount, payment.status], ["surveyor", surveyor.id, 700, "pending"]);
    // Sellers keep the ordinary right to ask a surveyor for a survey; the request can't target someone not in the directory.
    await db.prisma.surveyor.update({ where: { user_id: surveyor.id }, data: { sub_until: new Date(Date.now() + 86_400_000) } });
    const request = await ctx.as(seller.id, "/api/surveyors/requests", { method: "POST", json: { surveyor_id: surveyor.id, note: "Boundary check please", service: "Boundary survey", county: "Nakuru", parcel_no: "T/1" } });
    assert.equal(request.status, 201);
    assert.equal((await ctx.as(surveyor.id, "/api/surveyors/requests", { method: "POST", json: { surveyor_id: surveyor.id, note: "Myself" } })).status, 400);
    assert.equal((await ctx.as(seller.id, "/api/surveyors/requests", { method: "POST", json: { surveyor_id: applicant.id, note: "Not approved yet" } })).status, 404);
    const received = await json(await ctx.as(surveyor.id, "/api/surveyors/requests/received"));
    assert.equal(received.requests.length, 1);
    assert.equal((await ctx.as(surveyor.id, `/api/surveyors/requests/${received.requests[0].id}/respond`, { method: "POST", json: { status: "accepted" } })).status, 200);
    // Another approved surveyor cannot answer this surveyor's job.
    const stranger = await approvedSurveyor();
    assert.equal((await ctx.as(stranger.id, `/api/surveyors/requests/${received.requests[0].id}/respond`, { method: "POST", json: { status: "declined" } })).status, 404);
  } finally { outbound.restore(); }
});

test("listing fee payment is limited to the owner of an unpaid or live listing who is approved", async () => {
  const outbound = mockOutbound(), kcb = makeApp(db.prisma, KCB_ENV);
  try {
    const owner = await approvedSeller(), other = await approvedSeller(), plain = await makeUser(db.prisma);
    const listing = await makeListing(db.prisma, owner.id, { status: "unpaid", expires_at: null });
    const pay = (uid: number) => kcb.as(uid, "/api/payments/initiate", { method: "POST", json: { kind: "listing", ref_id: listing.id, phone: "0712345678" } });
    assert.equal((await pay(plain.id)).status, 403);
    assert.equal((await pay(other.id)).status, 400, "someone else's listing");
    const ok = await pay(owner.id);
    assert.equal(ok.status, 201); assert.equal((await json(ok)).amount, 400);
    assert.equal((await pay(owner.id)).status, 409, "pending payments still block a duplicate");
  } finally { outbound.restore(); }
});

// ---------------------------------------------------------------------------------------------
test("legacy sellers and surveyors: grace keeps every tool, enforce keeps existing records only, approval restores everything", async () => {
  const grace = makeApp(db.prisma, { LEGACY_ACCESS: "grace" }), enforce = makeApp(db.prisma, { LEGACY_ACCESS: "enforce" });
  const outbound = mockOutbound(), kcbEnforce = makeApp(db.prisma, { LEGACY_ACCESS: "enforce", ...KCB_ENV });
  try {
    const legacy = await makeUser(db.prisma, "seller"), surveyor = await makeUser(db.prisma, "surveyor");
    await db.prisma.surveyor.create({ data: { user_id: surveyor.id, license_no: "OLD/1", verified: true, sub_until: new Date(Date.now() + 86_400_000), counties: "Meru" } });
    const existing = await makeListing(db.prisma, legacy.id, { status: "unpaid", expires_at: null });
    const live = (app: typeof grace) => app.as(null, "/api/surveyors").then(json).then((d) => d.surveyors.some((s: any) => s.id === surveyor.id));
    // grace
    assert.equal((await json(await grace.as(legacy.id, "/api/auth/me"))).user.capabilities.seller.canOperate, true);
    assert.equal((await grace.as(legacy.id, "/api/listings", { method: "POST", body: listingForm() })).status, 201);
    assert.equal(await live(grace), true);
    assert.equal((await grace.as(surveyor.id, "/api/surveyors/me", { method: "PUT", json: { counties: "Meru, Embu" } })).status, 200);
    // enforce
    const caps = (await json(await enforce.as(legacy.id, "/api/auth/me"))).user.capabilities;
    assert.deepEqual([caps.seller.level, caps.seller.canOperate, caps.seller.canManage], ["legacy", false, true]);
    assert.equal((await enforce.as(legacy.id, "/api/listings", { method: "POST", body: listingForm() })).status, 403);
    assert.equal((await enforce.as(legacy.id, "/api/listings/mine")).status, 200);
    assert.equal((await enforce.as(legacy.id, "/api/enquiries/received")).status, 200);
    assert.equal((await kcbEnforce.as(legacy.id, "/api/payments/initiate", { method: "POST", json: { kind: "listing", ref_id: existing.id, phone: "0712345678" } })).status, 201, "an existing fee can still be paid");
    assert.equal(await live(enforce), false, "legacy surveyors leave the directory under enforce until approved");
    assert.equal((await enforce.as(surveyor.id, "/api/surveyors/me")).status, 200, "but can still see their profile and jobs");
    assert.equal((await enforce.as(surveyor.id, "/api/surveyors/me", { method: "PUT", json: { counties: "Meru" } })).status, 403);
    assert.equal((await kcbEnforce.as(surveyor.id, "/api/payments/initiate", { method: "POST", json: { kind: "surveyor", phone: "0712345678" } })).status, 403);
    // approval through the new process restores everything under enforce
    assert.equal((await submitApplication(enforce, legacy.id, "seller")).status, 200);
    assert.equal((await submitApplication(enforce, surveyor.id, "surveyor")).status, 200);
    assert.equal((await decide(enforce, admin.id, "seller", await applicationId("seller", legacy.id), "approve")).status, 200);
    assert.equal((await decide(enforce, admin.id, "surveyor", await applicationId("surveyor", surveyor.id), "approve")).status, 200);
    assert.equal((await enforce.as(legacy.id, "/api/listings", { method: "POST", body: listingForm() })).status, 201);
    assert.equal(await live(enforce), true);
    // the old one-click verify endpoint is retired for accounts that have an application
    assert.equal((await enforce.as(admin.id, `/api/admin/surveyors/${surveyor.id}/verify`, { method: "POST", json: { verified: false } })).status, 409);
  } finally { outbound.restore(); }
});

test("a legacy surveyor whose application is revoked leaves the directory even under grace", async () => {
  const surveyor = await makeUser(db.prisma, "surveyor");
  await db.prisma.surveyor.create({ data: { user_id: surveyor.id, license_no: "OLD/2", verified: true, sub_until: new Date(Date.now() + 86_400_000) } });
  await submitApplication(ctx, surveyor.id, "surveyor");
  const id = await applicationId("surveyor", surveyor.id);
  const listed = async () => (await json(await ctx.as(null, "/api/surveyors"))).surveyors.some((s: any) => s.id === surveyor.id);
  assert.equal(await listed(), true, "still listed while the application is pending under grace");
  await decide(ctx, admin.id, "surveyor", id, "approve");
  await decide(ctx, admin.id, "surveyor", id, "revoke", "Licence found to be expired on review.");
  assert.equal(await listed(), false);
});

test("the old admin stats keep their meaning and add the review queue", async () => {
  const stats = await json(await ctx.as(admin.id, "/api/admin/stats"));
  for (const key of ["pendingListings", "liveListings", "users", "sellers", "buyers", "surveyorsToVerify", "openTickets", "revenueMonth", "revenueTotal"]) assert.ok(key in stats, key);
  assert.ok(stats.pendingApplications.total >= 1);
  const users = await json(await ctx.as(admin.id, "/api/admin/users"));
  assert.ok(users.users.some((u: any) => u.seller_status === "approved"));
  assert.doesNotMatch(JSON.stringify(users), /password|object_key/);
});

test("retention: expired rejected/revoked evidence is deleted by an admin purge, with a dry run first", async () => {
  const user = await makeUser(db.prisma);
  await submitApplication(ctx, user.id, "seller");
  const id = await applicationId("seller", user.id);
  await decide(ctx, admin.id, "seller", id, "reject", "Documents did not meet requirements here.");
  const keys = (await db.prisma.applicationDocument.findMany({ where: { seller_application_id: id } })).map((d) => d.object_key);
  assert.ok(keys.length && keys.every((k) => ctx.r2.objects.has(k)));
  const early = await json(await ctx.as(admin.id, "/api/admin/applications/purge-expired?dry=1", { method: "POST" }));
  assert.equal(early.applications, 0, "not yet expired");
  await db.prisma.sellerApplication.update({ where: { id }, data: { retain_until: new Date(Date.now() - 1000) } });
  const dry = await json(await ctx.as(admin.id, "/api/admin/applications/purge-expired?dry=1", { method: "POST" }));
  assert.equal(dry.dryRun, true); assert.ok(dry.documents >= 1);
  assert.ok(keys.every((k) => ctx.r2.objects.has(k)), "a dry run deletes nothing");
  const done = await json(await ctx.as(admin.id, "/api/admin/applications/purge-expired", { method: "POST" }));
  assert.ok(done.documents >= 1);
  assert.ok(keys.every((k) => !ctx.r2.objects.has(k)));
  assert.equal(await db.prisma.applicationDocument.count({ where: { seller_application_id: id } }), 0);
  assert.ok(await db.prisma.applicationEvent.findFirst({ where: { seller_application_id: id, action: "documents_purged" } }));
});

test("the rollback switch closes new applications but leaves browsing and existing access alone", async () => {
  const off = makeApp(db.prisma, { ONBOARDING_APPLICATIONS: "off" });
  const user = await makeUser(db.prisma), seller = await approvedSeller();
  assert.equal((await off.as(user.id, "/api/onboarding/seller", { method: "PUT", json: { legal_name: "Closed Applications" } })).status, 503);
  assert.equal((await off.as(user.id, "/api/onboarding/seller/documents", upload("gov_id", pdf()))).status, 503);
  assert.equal((await json(await off.as(user.id, "/api/onboarding"))).enabled, false);
  assert.equal((await json(await off.as(null, "/api/config"))).onboardingEnabled, false);
  assert.equal((await off.as(seller.id, "/api/listings", { method: "POST", body: listingForm() })).status, 201);
  assert.equal((await off.as(user.id, "/api/listings")).status, 200);
});
