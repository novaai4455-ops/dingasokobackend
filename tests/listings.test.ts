import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { SignJWT } from "jose";
import worker from "../src/worker";

const secret = "test-only-secret-at-least-thirty-two-bytes";
const seller = { id: 2, name: "Seller", role: "seller", status: "active", phone: "254712345678", email: "seller@example.test", created_at: new Date() };
const listing = { id: 1, seller_id: 2, seller, title: "2016 Toyota Axio", listing_type: "vehicle", registration_no: "KDA 123A", status: "live", expires_at: new Date(Date.now() + 86400000), parcel_no: "TEST/123" };

// Exercise the actual route and auth handlers with isolated database/storage fixtures.
// Infrastructure middleware (Prisma connections, rate limits, assets) is excluded.
async function fixture(role: string | null = "buyer") {
  const current = role ? { ...seller, id: role === "seller" ? 2 : 3, role } : null;
  const saved: any[] = [], uploads: string[] = [], queries: any[] = [];
  const db = {
    user: {
      findUnique: async () => current,
      update: async ({ where, data }: any) => { assert.equal(where.id, current?.id); return Object.assign(current!, data); },
    },
    listing: {
      findUnique: async () => listing, findFirst: async () => listing,
      update: async () => listing,
      count: async (args: any) => { queries.push(args); return 0; },
      findMany: async (args: any) => { queries.push(args); return []; },
      create: async ({ data }: any) => { saved.push(data); return { id: 1 }; },
    },
    // No onboarding application rows: this fixture's seller is a legacy account, covered by the default grace policy.
    sellerApplication: { findUnique: async () => null },
    surveyorApplication: { findUnique: async () => null },
    listingFile: { findMany: async () => [] },
    favourite: { findUnique: async () => null },
    enquiry: {
      findFirst: async () => null,
      create: async ({ data }: any) => { saved.push(data); return { id: 1 }; },
      findMany: async () => [{ id: 1, status: "pending", message: "Can we visit?", listing }],
    },
  };
  const app = new Hono<any>();
  app.use("*", async (c, next) => { c.set("db", db); c.set("user", null); await next(); });
  for (const route of worker.routes) {
    if (["/api/config", "/api/listings", "/api/listings/:id", "/api/enquiries", "/api/enquiries/sent", "/api/auth/contact"].includes(route.path))
      app.on(route.method, route.path, route.handler as any);
  }
  const token = current ? await new SignJWT({ uid: current.id }).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(secret)) : null;
  const request = (path: string, init: RequestInit = {}) => app.request("/api" + path, {
    ...init, headers: { ...(token ? { Cookie: `ss_token=${token}` } : {}), "X-Requested-With": "shamba", ...init.headers },
  }, { JWT_SECRET: secret, UPLOADS: { put: async (key: string) => uploads.push(key), delete: async () => {} } });
  return { request, saved, uploads, db, queries, listing };
}
function listingForm(count: number) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ title: "Farm near Njoro", description: "A spacious farm with water and road access.", price: "2500000", size_acres: "5", county: "Nakuru", subcounty: "Njoro", parcel_no: "TEST/123", declare: "on" })) form.set(key, value);
  for (const name of ["title_deed", "search_doc", "seller_id"]) form.set(name, new File(["%PDF-1.4 test"], "document.pdf", { type: "application/pdf" }));
  for (let i = 0; i < count; i++) form.append("photos", new File([new Uint8Array([255, 216, 255, 224])], `photo-${i}.jpg`, { type: "image/jpeg" }));
  return form;
}
test("config and upload endpoint enforce three photos and retain the fifteen-photo maximum", async () => {
  const config = await fixture();
  assert.equal((await (await config.request("/config")).json() as any).minPhotos, 3);
  for (const count of [0, 1, 2, 3, 15, 16]) {
    const f = await fixture("seller");
    const response = await f.request("/listings", { method: "POST", body: listingForm(count) });
    assert.equal(response.status, count >= 3 && count <= 15 ? 201 : 400, `${count} photos`);
    if (count < 3) assert.match((await response.json() as any).error, /at least 3 photos/);
    assert.equal(f.saved.length, count >= 3 && count <= 15 ? 1 : 0);
    if (count < 3 || count > 15) assert.equal(f.uploads.length, 0);
  }
});
test("signed-in accounts of any kind can see both seller contact details; guests cannot", async () => {
  for (const role of [null, "buyer", "surveyor"]) {
    const f = await fixture(role);
    const response = await f.request("/listings/1");
    assert.equal(response.status, 200);
    const data: any = await response.json();
    assert.equal(data.listing.seller_phone, role ? seller.phone : null);
    assert.equal(data.listing.seller_email, role ? seller.email : null);
    assert.equal(data.listing.seller, undefined);
  }
});
test("pending enquiries include direct contact details and a buyer can send an enquiry", async () => {
  const f = await fixture();
  const sent: any = await (await f.request("/enquiries/sent")).json();
  assert.equal(sent.enquiries[0].seller_phone, seller.phone);
  assert.equal(sent.enquiries[0].seller_email, seller.email);
  const response = await f.request("/enquiries", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listing_id: 1, message: "Can we arrange a visit?" }) });
  assert.equal(response.status, 201);
  assert.deepEqual(f.saved[0], { listing_id: 1, buyer_id: 3, message: "Can we arrange a visit?" });
});
test("sellers can save or remove their phone; invalid numbers and unauthorized updates are rejected", async () => {
  for (const [role, phone, status] of [["seller", "0712345678", 200], ["seller", "", 200], ["seller", "123", 400], ["buyer", "0712345678", 403], [null, "0712345678", 401]] as const) {
    const f = await fixture(role);
    const response = await f.request("/auth/contact", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, id: 999 }) });
    assert.equal(response.status, status);
    if (status === 200) assert.equal((await response.json() as any).user.phone, phone ? "254712345678" : null);
  }
  const f = await fixture("seller");
  f.db.user.update = async () => { throw { code: "P2002" }; };
  const duplicate = await f.request("/auth/contact", { method: "PUT", body: JSON.stringify({ phone: "0712345678" }) });
  assert.equal(duplicate.status, 409);
});

function vehicleForm(photos = 3, overrides: Record<string, string | null> = {}) {
  const form = new FormData();
  const fields: Record<string, string> = {
    listing_type: "vehicle", make: "Toyota", model: "Axio", year: "2016", body_type: "Saloon", mileage_km: "84000", fuel: "Petrol",
    transmission: "Automatic", vehicle_condition: "Foreign used", engine_cc: "1500", registration_no: "kda 123a", price: "1250000",
    county: "Nairobi", subcounty: "Westlands", description: "Clean car, single owner, full service history and new tyres.", declare: "1",
  };
  for (const [key, value] of Object.entries({ ...fields, ...overrides })) if (value !== null) form.set(key, value);
  for (const name of ["logbook", "seller_id"]) form.set(name, new File(["%PDF-1.4 test"], "document.pdf", { type: "application/pdf" }));
  for (let i = 0; i < photos; i++) form.append("photos", new File([new Uint8Array([255, 216, 255, 224])], `photo-${i}.jpg`, { type: "image/jpeg" }));
  return form;
}
test("a vehicle is stored in vehicle columns, never as land, and its documents stay private", async () => {
  const f = await fixture("seller");
  const response = await f.request("/listings", { method: "POST", body: vehicleForm() });
  assert.equal(response.status, 201);
  const row = f.saved[0];
  assert.equal(row.listing_type, "vehicle");
  assert.deepEqual([row.make, row.model, row.year, row.body_type, row.mileage_km, row.fuel, row.transmission, row.vehicle_condition, row.engine_cc], ["Toyota", "Axio", 2016, "Saloon", 84000, "Petrol", "Automatic", "Foreign used", 1500]);
  assert.equal(row.registration_no, "KDA 123A");
  assert.equal(row.title, "2016 Toyota Axio", "the title is built from year, make and model when left blank");
  for (const landField of ["size_acres", "parcel_no", "land_use", "water", "soil", "road_access", "lcb_status"]) assert.equal(landField in row, false, `${landField} must not be written for a car`);
  const kinds = row.files.create.map((x: any) => [x.kind, x.filename.split("/")[0]]);
  assert.deepEqual(kinds.filter(([k]: any) => k !== "photo"), [["logbook", "private"], ["seller_id", "private"]]);
  assert.ok(kinds.filter(([k]: any) => k === "photo").every(([, where]: any) => where === "public"));
});
test("vehicle submissions are validated with vehicle rules and refuse land documents", async () => {
  const cases: [string, Record<string, string | null>, RegExp][] = [
    ["year in the future", { year: "2099" }, /year of manufacture/],
    ["mileage that is not a number", { mileage_km: "lots" }, /mileage/],
    ["unknown body type", { body_type: "Spaceship" }, /body type/],
    ["bad registration", { registration_no: "!!" }, /registration number/],
    ["missing registration", { registration_no: null }, /registration number/],
    ["price too low", { price: "900" }, /asking price/],
    ["new car with high mileage", { vehicle_condition: "New", mileage_km: "90000" }, /marked New/],
    ["engine size out of range", { engine_cc: "5" }, /Engine size is optional/],
  ];
  for (const [name, overrides, message] of cases) {
    const f = await fixture("seller");
    const response = await f.request("/listings", { method: "POST", body: vehicleForm(3, overrides) });
    assert.equal(response.status, 400, name);
    assert.match((await response.json() as any).error, message, name);
    assert.equal(f.saved.length + f.uploads.length, 0, `${name}: nothing is stored`);
  }
  const noLogbook = vehicleForm(); noLogbook.delete("logbook");
  assert.equal((await (await fixture("seller")).request("/listings", { method: "POST", body: noLogbook })).status, 400);
  const withDeed = vehicleForm(); withDeed.set("title_deed", new File(["%PDF-1.4"], "deed.pdf", { type: "application/pdf" }));
  const f = await fixture("seller");
  assert.equal((await f.request("/listings", { method: "POST", body: withDeed })).status, 400, "a title deed is not a vehicle document");
  assert.equal(f.saved.length, 0);
  assert.equal((await (await fixture("seller")).request("/listings", { method: "POST", body: vehicleForm(3, { listing_type: "boat" }) })).status, 400);
  assert.equal((await (await fixture("seller")).request("/listings", { method: "POST", body: vehicleForm(2) })).status, 400, "photo minimum still applies");
});
test("public inventory is cars only and filters, sorting and paging are applied on the server", async () => {
  const f = await fixture();
  const response = await f.request("/listings?make=toyota&body_type=SUV&fuel=Diesel&min_year=2015&max_mileage=100000&min_price=500000&max_price=3000000&county=Nairobi&q=axio&sort=price_asc&page=2&limit=6");
  assert.equal(response.status, 200);
  const [countWhere, find] = f.queries;
  assert.equal(countWhere.where.listing_type, "vehicle");
  assert.equal(countWhere.where.status, "live");
  assert.deepEqual(countWhere.where.make, { equals: "toyota", mode: "insensitive" });
  assert.equal(countWhere.where.body_type, "SUV"); assert.equal(countWhere.where.fuel, "Diesel"); assert.equal(countWhere.where.county, "Nairobi");
  assert.deepEqual(countWhere.where.year, { gte: 2015 }); assert.deepEqual(countWhere.where.mileage_km, { lte: 100000 });
  assert.deepEqual(countWhere.where.price, { gte: 500000, lte: 3000000 });
  assert.ok(countWhere.where.OR.some((x: any) => x.make));
  assert.deepEqual(find.orderBy[0], { price: "asc" }); assert.equal(find.skip, 6); assert.equal(find.take, 6);
  assert.equal(find.select.mileage_km, true); assert.equal(find.select.registration_no, undefined, "the registration number is never in a card");
});
test("a legacy land listing is not public, is not sold as a car, and stays visible to its owner", async () => {
  const f = await fixture();
  f.listing.listing_type = "land";
  try {
    assert.equal((await f.request("/listings/1")).status, 404, "guests");
    assert.equal((await (await fixture("buyer")).request("/listings/1")).status, 404, "buyers");
    assert.equal((await (await fixture("seller")).request("/listings/1")).status, 200, "the owner keeps access");
  } finally { f.listing.listing_type = "vehicle"; }
});
test("the registration number is never returned on a public listing page", async () => {
  const f = await fixture("buyer");
  const data: any = await (await f.request("/listings/1")).json();
  assert.equal(data.listing.registration_no, undefined);
  assert.equal(JSON.stringify(data).includes("KDA 123A"), false);
});

test("an electric bike needs no logbook or registration, and is stored with its class and battery range", async () => {
  const f = await fixture("seller");
  const form = vehicleForm(3, { vehicle_class: "electric_bike", make: "Spiro", model: "Ekon", body_type: "Commuter", fuel: null, transmission: null, engine_cc: null, registration_no: null, battery_range_km: "80", price: "215000" });
  form.delete("logbook");
  const response = await f.request("/listings", { method: "POST", body: form });
  assert.equal(response.status, 201);
  const row = f.saved[0];
  assert.deepEqual([row.vehicle_class, row.fuel, row.transmission, row.registration_no, row.battery_range_km, row.engine_cc], ["electric_bike", "Electric", "Automatic", null, 80, null]);
  assert.deepEqual(row.files.create.map((x: any) => x.kind).filter((k: string) => k !== "photo"), ["seller_id"]);
});
test("a motorbike still needs its logbook and ID, and bike prices use the lower floor", async () => {
  const f = await fixture("seller");
  const bike = { vehicle_class: "motorbike", make: "Honda", model: "CB 125F", body_type: "Standard", engine_cc: "125", price: "165000", registration_no: "KMGA 123B" };
  const noLogbook = vehicleForm(3, bike); noLogbook.delete("logbook");
  const refused = await f.request("/listings", { method: "POST", body: noLogbook });
  assert.equal(refused.status, 400); assert.match(((await refused.json()) as any).error, /logbook/);
  const ok = await f.request("/listings", { method: "POST", body: vehicleForm(3, bike) });
  assert.equal(ok.status, 201); assert.equal(f.saved.at(-1).vehicle_class, "motorbike");
  const cheapCar = await f.request("/listings", { method: "POST", body: vehicleForm(3, { price: "40000" }) });
  assert.equal(cheapCar.status, 400);
});
test("a sample listing never exposes seller contact details, even to signed-in accounts", async () => {
  const f = await fixture();
  const original = f.listing.is_sample;
  try {
    (f.listing as any).is_sample = true;
    const body: any = await (await f.request("/listings/1")).json();
    assert.equal(body.listing.seller_phone, null); assert.equal(body.listing.seller_email, null);
    assert.equal(body.listing.is_sample, true);
  } finally { (f.listing as any).is_sample = original; }
});

test("a video over 15 MB is refused with a clear message, and a smaller one is accepted", async () => {
  const mp4 = (bytes: number) => { const data = new Uint8Array(bytes); data.set([0, 0, 0, 24, 102, 116, 121, 112], 0); return new File([data], "clip.mp4", { type: "video/mp4" }); };
  const f = await fixture("seller");
  const big = vehicleForm(); big.set("video", mp4(16 * 1024 * 1024));
  const refused = await f.request("/listings", { method: "POST", body: big });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json() as any).error, "This video is larger than 15 MB. Please upload a video of 15 MB or less.");
  assert.equal(f.saved.length, 0, "nothing is saved for a refused upload");
  const small = vehicleForm(); small.set("video", mp4(2 * 1024 * 1024));
  assert.equal((await f.request("/listings", { method: "POST", body: small })).status, 201);
});
