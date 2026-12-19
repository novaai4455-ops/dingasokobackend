import test from "node:test";
import assert from "node:assert/strict";
import { COUNTIES, MECHANIC_DAYS, MECHANIC_FEE_DEFAULT, extendSubscription, isListed, normalizePhone, parseMechanic, publicMechanic } from "../src/mechanics";

const good = { business_name: "  Baraka Auto Garage ", phone: "0712 345 678", whatsapp: true, county: "nakuru", town: "Naivasha", landmark: "Opposite Total, Nairobi-Nakuru highway", services: "Engine repair, tyres, towing", vehicle_types: ["Cars", "motorbikes"], hours: "24 hours", bio: "Twenty years on the highway." };

test("a complete profile is accepted and tidied, with no verification step", () => {
  const r = parseMechanic(good);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.data.business_name, "Baraka Auto Garage");
  assert.equal(r.data.phone, "254712345678");
  assert.equal(r.data.county, "Nakuru");
  assert.equal(r.data.vehicle_types, "Cars, Motorbikes");
  assert.equal(r.data.whatsapp, true);
});

test("each missing piece gets a plain message and names its field", () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...good, business_name: "A" }, "business_name"], [{ ...good, phone: "12345" }, "phone"], [{ ...good, phone: "0612345678" }, "phone"],
    [{ ...good, county: "Atlantis" }, "county"], [{ ...good, town: "" }, "town"], [{ ...good, services: "ab" }, "services"],
    [{ ...good, vehicle_types: [] }, "vehicle_types"], [{ ...good, vehicle_types: ["Trucks"] }, "vehicle_types"],
  ];
  for (const [body, field] of cases) { const r = parseMechanic(body); assert.ok(!r.ok); if (!r.ok) { assert.equal(r.field, field); assert.ok(r.error.length > 10); } }
});

test("phone numbers accept 07, 01 and +254 forms only", () => {
  assert.equal(normalizePhone("0712345678"), "254712345678");
  assert.equal(normalizePhone("+254 112 345 678"), "254112345678");
  assert.equal(normalizePhone("254712345678"), "254712345678");
  assert.equal(normalizePhone("0212345678"), null);
});

test("the public view shows only what a traveller needs", () => {
  const r = parseMechanic(good); assert.ok(r.ok); if (!r.ok) return;
  const view = publicMechanic({ user_id: 7, ...r.data }) as Record<string, unknown>;
  assert.equal(view.phone, "0712345678"); assert.equal(view.id, 7);
  assert.deepEqual(Object.keys(view).sort(), ["bio", "business_name", "county", "hours", "id", "landmark", "phone", "services", "town", "vehicle_types", "whatsapp"]);
});

test("a profile is listed only while paid and not hidden; a year is added from the later of now and the current end", () => {
  const now = new Date("2026-12-19T10:00:00Z");
  assert.equal(isListed({ hidden: false, sub_until: null }, now), false);
  assert.equal(isListed({ hidden: false, sub_until: new Date("2026-12-18T10:00:00Z") }, now), false);
  assert.equal(isListed({ hidden: false, sub_until: new Date("2026-12-20T10:00:00Z") }, now), true);
  assert.equal(isListed({ hidden: true, sub_until: new Date("2027-12-20T10:00:00Z") }, now), false);
  assert.equal(extendSubscription(null, now).toISOString(), "2027-12-19T10:00:00.000Z");
  assert.equal(extendSubscription(new Date("2027-01-01T00:00:00Z"), now).getTime(), new Date("2027-01-01T00:00:00Z").getTime() + MECHANIC_DAYS * 86_400_000);
  assert.equal(MECHANIC_FEE_DEFAULT, 700); assert.equal(COUNTIES.length, 47);
});
