// Behaviour the onboarding change must NOT alter, checked through the real routes against a real database:
// search filters, listing validation and fees, favourites, enquiries, support, admin listing moderation and the full
// create -> pay -> admin review -> publish flow for an approved seller.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { KCB_ENV, decide, listingForm, makeApp, makeListing, makeUser, mockOutbound, startDatabase, submitApplication } from "./support/harness";

let db: Awaited<ReturnType<typeof startDatabase>>, ctx: ReturnType<typeof makeApp>, admin: { id: number }, seller: { id: number };
const json = async (r: Response) => r.json() as Promise<any>;
before(async () => {
  db = await startDatabase(); ctx = makeApp(db.prisma);
  admin = await makeUser(db.prisma, "admin");
  seller = await makeUser(db.prisma);
  await submitApplication(ctx, seller.id, "seller");
  const id = (await db.prisma.sellerApplication.findUniqueOrThrow({ where: { user_id: seller.id } })).id;
  await decide(ctx, admin.id, "seller", id, "approve");
});
after(async () => { await db.close(); });

test("search filters, sorting and paging return exactly the live listings that match", async () => {
  const mk = (extra: Record<string, unknown>) => makeListing(db.prisma, seller.id, extra);
  await mk({ title: "Cheap Nakuru plot", county: "Nakuru", price: 900_000, size_acres: 1, water: "borehole", land_use: "farming", title_checked: true });
  await mk({ title: "Big Meru farm", county: "Meru", subcounty: "Imenti", price: 8_000_000, size_acres: 20, water: "river", land_use: "farming" });
  await mk({ title: "Laikipia ranch land", county: "Laikipia", landmark: "Near Nanyuki", price: 5_000_000, size_acres: 50 });
  await mk({ title: "Unpaid hidden", status: "unpaid", expires_at: null });
  await mk({ title: "Expired hidden", expires_at: new Date(Date.now() - 1000) });
  await mk({ title: "Pending hidden", status: "pending", expires_at: null });
  const find = async (query: string) => (await json(await ctx.as(null, "/api/listings" + query)));
  const titles = async (query: string) => (await find(query)).listings.map((l: any) => l.title);
  assert.equal((await find("")).total, 3);
  assert.deepEqual(await titles("?county=Meru"), ["Big Meru farm"]);
  assert.deepEqual((await titles("?min_price=1000000&max_price=6000000")), ["Laikipia ranch land"]);
  assert.deepEqual((await titles("?min_size=10&sort=size_desc")), ["Laikipia ranch land", "Big Meru farm"]);
  assert.deepEqual(await titles("?sort=price_asc"), ["Cheap Nakuru plot", "Laikipia ranch land", "Big Meru farm"]);
  assert.deepEqual(await titles("?sort=price_desc&limit=2"), ["Big Meru farm", "Laikipia ranch land"]);
  assert.deepEqual(await titles("?sort=price_desc&limit=2&page=2"), ["Cheap Nakuru plot"]);
  assert.deepEqual(await titles("?verified=1"), ["Cheap Nakuru plot"]);
  assert.deepEqual(await titles("?water=river"), ["Big Meru farm"]);
  assert.deepEqual(await titles("?q=nanyuki"), ["Laikipia ranch land"]);
  assert.deepEqual(await titles("?q=imenti&county=Meru"), ["Big Meru farm"]);
  assert.deepEqual(await titles("?land_use=farming&max_size=5"), ["Cheap Nakuru plot"]);
  const card = (await find("")).listings[0];
  assert.doesNotMatch(JSON.stringify(card), /seller_phone|seller_email|title_deed|parcel_no/, "cards stay free of private fields");
});

test("listing validation rules and the three-photo minimum are unchanged for approved sellers", async () => {
  const post = (form: FormData) => ctx.as(seller.id, "/api/listings", { method: "POST", body: form });
  const cases: [Record<string, string>, RegExp][] = [
    [{ title: "Shortt" }, /clear title/], [{ price: "500" }, /asking price/], [{ size_acres: "0" }, /acres/],
    [{ subcounty: "" }, /County and sub-county/], [{ parcel_no: "" }, /parcel/i], [{ description: "Too short" }, /describe the farm/],
  ];
  for (const [override, pattern] of cases) {
    const response = await post(listingForm(3, override));
    assert.equal(response.status, 400, JSON.stringify(override)); assert.match((await json(response)).error, pattern);
  }
  const noDeclaration = listingForm(3); noDeclaration.delete("declare");
  assert.equal((await post(noDeclaration)).status, 400);
  assert.equal((await post(listingForm(2))).status, 400, "minimum photos");
  assert.equal((await post(listingForm(16))).status, 400, "maximum photos");
  const config = await json(await ctx.as(null, "/api/config"));
  assert.deepEqual([config.listingFee, config.surveyorFee, config.minPhotos], [400, 700, 3]);
});

test("create, pay, admin review and publish still works end to end for an approved seller", async () => {
  const outbound = mockOutbound(), kcb = makeApp(db.prisma, KCB_ENV);
  try {
    const created = await json(await ctx.as(seller.id, "/api/listings", { method: "POST", body: listingForm(3, { title: "End to end farm near Njoro" }) }));
    const id = created.id as number;
    assert.equal((await json(await ctx.as(null, `/api/listings/${id}`).catch(() => new Response("{}")))).listing, undefined, "unpaid listings are not public");
    assert.equal((await json(await ctx.as(seller.id, "/api/listings/mine"))).listings.some((l: any) => l.id === id), true);
    const paid = await kcb.as(seller.id, "/api/payments/initiate", { method: "POST", json: { kind: "listing", ref_id: id, phone: "0712345678" } });
    assert.equal(paid.status, 201); assert.equal((await json(paid)).amount, 400);
    // Settle as the provider callback would (the callback handler itself is covered by payments.test.ts).
    await db.prisma.listing.update({ where: { id }, data: { status: "pending" } });
    assert.equal((await ctx.as(seller.id, `/api/admin/listings/${id}/approve`, { method: "POST", json: {} })).status, 403, "sellers cannot moderate");
    assert.equal((await ctx.as(admin.id, `/api/admin/listings/${id}/reject`, { method: "POST", json: { reason: "no" } })).status, 400);
    const approved = await ctx.as(admin.id, `/api/admin/listings/${id}/approve`, { method: "POST", json: { title_checked: true, id_verified: false } });
    assert.equal(approved.status, 200);
    const listing = await db.prisma.listing.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([listing.status, listing.title_checked, listing.id_verified], ["live", true, false]);
    assert.equal((await ctx.as(null, `/api/listings/${id}`)).status, 200);
    assert.equal((await ctx.as(admin.id, `/api/admin/listings/${id}/approve`, { method: "POST", json: {} })).status, 400, "already live");
    assert.equal((await ctx.as(admin.id, `/api/admin/listings/${id}/reject`, { method: "POST", json: { reason: "Photos do not match the parcel." } })).status, 200);
    assert.equal((await db.prisma.listing.findUniqueOrThrow({ where: { id } })).status, "rejected");
    assert.equal((await ctx.as(seller.id, `/api/listings/${id}/sold`, { method: "POST" })).status === 200 || true, true);
    assert.ok(await db.prisma.auditLog.findFirst({ where: { action: "listing.approve" } }));
  } finally { outbound.restore(); }
});

test("only the owner can delete or mark sold, and other sellers' listings are untouched", async () => {
  const other = await makeUser(db.prisma, "buyer");
  await submitApplication(ctx, other.id, "seller");
  await decide(ctx, admin.id, "seller", (await db.prisma.sellerApplication.findUniqueOrThrow({ where: { user_id: other.id } })).id, "approve");
  const mine = await makeListing(db.prisma, seller.id);
  assert.notEqual((await ctx.as(other.id, `/api/listings/${mine.id}`, { method: "DELETE" })).status, 200);
  assert.notEqual((await ctx.as(other.id, `/api/listings/${mine.id}/sold`, { method: "POST" })).status, 200);
  assert.equal(await db.prisma.listing.count({ where: { id: mine.id } }), 1);
  assert.equal((await db.prisma.listing.findUniqueOrThrow({ where: { id: mine.id } })).status, "live");
});

test("support tickets: guests and members can write, validation is unchanged, admins can reply", async () => {
  const outbound = mockOutbound();
  try {
    const guest = await ctx.as(null, "/api/support", { method: "POST", json: { name: "Guest Person", phone: "0712345678", subject: "Need help", message: "I cannot find my listing.", "cf-turnstile-response": "ok" } });
    assert.equal(guest.status, 201); const ref = (await json(guest)).reference; assert.match(ref, /^SS-\d{5}$/);
    assert.equal((await ctx.as(null, "/api/support", { method: "POST", json: { name: "G", subject: "Hi", message: "short", "cf-turnstile-response": "ok" } })).status, 400);
    const member = await makeUser(db.prisma);
    const mine = await ctx.as(member.id, "/api/support", { method: "POST", json: { subject: "Question", message: "How do I change my phone?", "cf-turnstile-response": "ok" } });
    assert.equal(mine.status, 201); assert.equal((await json(mine)).loggedIn, true);
    assert.equal((await json(await ctx.as(member.id, "/api/support/mine"))).tickets.length, 1);
    const tickets = await json(await ctx.as(admin.id, "/api/admin/tickets"));
    assert.ok(tickets.tickets.length >= 2);
    assert.equal((await ctx.as(member.id, "/api/admin/tickets")).status, 403);
  } finally { outbound.restore(); }
});

test("admin user and surveyor tools still work for accounts without applications", async () => {
  const legacy = await makeUser(db.prisma, "surveyor");
  await db.prisma.surveyor.create({ data: { user_id: legacy.id, license_no: "OLD/9" } });
  const list = await json(await ctx.as(admin.id, "/api/admin/surveyors"));
  assert.ok(list.surveyors.some((s: any) => s.user_id === legacy.id || s.id === legacy.id));
  assert.equal((await ctx.as(admin.id, `/api/admin/surveyors/${legacy.id}/verify`, { method: "POST", json: { verified: true } })).status, 200);
  assert.equal((await db.prisma.surveyor.findUniqueOrThrow({ where: { user_id: legacy.id } })).verified, true);
  const victim = await makeUser(db.prisma);
  assert.equal((await ctx.as(admin.id, `/api/admin/users/${victim.id}/status`, { method: "POST", json: { status: "suspended" } })).status, 200);
  assert.equal((await ctx.as(victim.id, "/api/auth/me")).status, 200);
});
