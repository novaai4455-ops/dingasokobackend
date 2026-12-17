// Pure rules for vehicle listings. No database, framework or network: these run anywhere Node does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BODY_TYPES, CONDITIONS, FUELS, TRANSMISSIONS, classOf, composeTitle, needsLogbook, normaliseRegistration, parseVehicle, vehicleOrder, vehicleWhere } from "../src/vehicles";
import { sampleListings, samplePhotoUrl } from "../src/samples";

const base: Record<string, string> = {
  make: "Toyota", model: "Axio", year: "2016", body_type: "Saloon", mileage_km: "84,000", fuel: "petrol", transmission: "automatic",
  vehicle_condition: "foreign used", registration_no: " kda  123a ", price: "1250000", county: "Nairobi", subcounty: "Westlands",
  description: "Clean car, single owner, full service history and new tyres.",
};
const parse = (o: Record<string, string> = {}) => parseVehicle((n) => ({ ...base, ...o })[n] ?? "", new Date("2026-12-15"));

test("a complete submission is accepted and normalised; the title is built from year, make and model", () => {
  const r = parse();
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.data.title, "2016 Toyota Axio"); assert.equal(composeTitle(2016, "Toyota", "Axio"), "2016 Toyota Axio");
  assert.equal(r.data.mileage_km, 84000); assert.equal(r.data.fuel, "Petrol"); assert.equal(r.data.transmission, "Automatic");
  assert.equal(r.data.vehicle_condition, "Foreign used"); assert.equal(r.data.registration_no, "KDA 123A"); assert.equal(r.data.engine_cc, null);
  assert.equal("size_acres" in r.data || "parcel_no" in r.data, false, "no land fields are ever produced for a car");
});
test("every rule refuses bad input with a message the seller can act on", () => {
  const bad: [Record<string, string>, RegExp][] = [
    [{ make: "" }, /make/], [{ model: "" }, /model/], [{ year: "1960" }, /year/], [{ year: "2028" }, /year/], [{ year: "20.5" }, /year/],
    [{ body_type: "Tank" }, /body type/], [{ mileage_km: "-5" }, /mileage/], [{ mileage_km: "2000000" }, /mileage/], [{ mileage_km: "1e3" }, /mileage/],
    [{ fuel: "Water" }, /fuel/], [{ transmission: "CVT" }, /transmission/], [{ vehicle_condition: "Antique" }, /condition/],
    [{ engine_cc: "20" }, /Engine size/], [{ engine_cc: "abc" }, /Engine size/], [{ registration_no: "A" }, /registration/], [{ registration_no: "" }, /registration/],
    [{ price: "49999" }, /asking price/], [{ price: "12.5" }, /asking price/], [{ county: "" }, /county/], [{ subcounty: "" }, /county/],
    [{ description: "too short" }, /at least 30/], [{ vehicle_condition: "New", mileage_km: "5000" }, /marked New/], [{ title: "Car" }, /clear title/],
  ];
  for (const [override, message] of bad) { const r = parse(override); assert.equal(r.ok, false, JSON.stringify(override)); if (!r.ok) assert.match(r.error, message, JSON.stringify(override)); }
});
test("engine size is optional but validated when given; next year's models are allowed", () => {
  const r = parse({ engine_cc: "1500", year: "2027" });
  assert.equal(r.ok, true); if (r.ok) assert.equal(r.data.engine_cc, 1500);
  assert.equal(parse({ engine_cc: "  " }).ok, true);
});
test("registration numbers are upper-cased, cleaned and shape-checked", () => {
  assert.equal(normaliseRegistration(" kcb 001z "), "KCB 001Z");
  assert.equal(normaliseRegistration("K<D>A-123"), "KDA123");
});
test("filters become a where clause; unknown values are ignored instead of failing", () => {
  const w = vehicleWhere({ make: "toyota", body_type: "suv", fuel: "DIESEL", transmission: "manual", condition: "new", county: "Mombasa", min_price: "500000", max_price: "2000000", min_year: "2012", max_year: "2020", max_mileage: "90000", q: "axio" });
  assert.deepEqual(w.make, { equals: "toyota", mode: "insensitive" });
  assert.equal(w.body_type, "SUV"); assert.equal(w.fuel, "Diesel"); assert.equal(w.transmission, "Manual"); assert.equal(w.vehicle_condition, "New"); assert.equal(w.county, "Mombasa");
  assert.deepEqual(w.price, { gte: 500000, lte: 2000000 }); assert.deepEqual(w.year, { gte: 2012, lte: 2020 }); assert.deepEqual(w.mileage_km, { lte: 90000 });
  assert.equal(w.OR.length, 7);
  assert.deepEqual(vehicleWhere({ body_type: "Tank", fuel: "x", min_price: "abc", max_price: "-4", min_year: "20.5", sort: "bogus", land_use: "Crops", min_size: "3" }), {}, "garbage and old land filters change nothing");
  assert.deepEqual(vehicleWhere({}), {});
});
test("sorting is limited to known orders and defaults to newest", () => {
  assert.deepEqual(vehicleOrder("price_asc"), { price: "asc" }); assert.deepEqual(vehicleOrder("price_desc"), { price: "desc" });
  assert.deepEqual(vehicleOrder("year_desc"), { year: "desc" }); assert.deepEqual(vehicleOrder("mileage_asc"), { mileage_km: "asc" });
  for (const x of [undefined, "", "size_desc", "__proto__", "constructor"]) assert.deepEqual(vehicleOrder(x), { created_at: "desc" }, String(x));
});
test("the allowed lists are the ones the filter and the wizard show", () => {
  assert.ok(BODY_TYPES.includes("SUV") && BODY_TYPES.includes("Hatchback") && BODY_TYPES.includes("Saloon"));
  assert.deepEqual([...FUELS], ["Petrol", "Diesel", "Hybrid", "Electric"]); assert.deepEqual([...TRANSMISSIONS], ["Automatic", "Manual"]); assert.deepEqual([...CONDITIONS], ["Foreign used", "Kenyan used", "New"]);
});

test("motorbikes and electric bikes use their own types, price floor and document rules", () => {
  const bike = { ...base, vehicle_class: "motorbike", make: "Honda", model: "CB 125F", body_type: "Standard", mileage_km: "18000", price: "165000", registration_no: "KMGA 123B" };
  const ok = parse(bike);
  assert.equal(ok.ok, true); if (!ok.ok) return;
  assert.equal(ok.data.vehicle_class, "motorbike"); assert.equal(ok.data.title, "2016 Honda CB 125F");
  assert.equal(needsLogbook("motorbike"), true); assert.equal(needsLogbook("electric_bike"), false);
  assert.equal(parse({ ...bike, body_type: "SUV" }).ok, false, "a car body type is not a bike type");
  assert.equal(parse({ ...bike, fuel: "Diesel" }).ok, false, "a motorbike is petrol or electric");
  assert.equal(parse({ ...bike, price: "14000" }).ok, false); assert.equal(parse({ ...bike, price: "15000" }).ok, true);
  assert.equal(parse({ ...base, price: "40000" }).ok, false, "cars keep the 50,000 floor");
  const e = { ...base, vehicle_class: "electric_bike", make: "Spiro", model: "Ekon", body_type: "Commuter", mileage_km: "6000", price: "215000", fuel: "", transmission: "", registration_no: "", engine_cc: "" };
  const eb = parse(e);
  assert.equal(eb.ok, true); if (!eb.ok) return;
  assert.equal(eb.data.fuel, "Electric"); assert.equal(eb.data.transmission, "Automatic"); assert.equal(eb.data.registration_no, null);
  assert.equal(parse({ ...e, battery_range_km: "80" }).ok, true); assert.equal(parse({ ...e, battery_range_km: "2" }).ok, false);
  assert.equal(parse({ ...e, registration_no: "A" }).ok, false, "a plate, if given, must look like one");
  assert.equal(parse({ ...bike, registration_no: "" }).ok, false, "a motorbike needs its registration");
  assert.equal(classOf("nonsense"), "car"); assert.equal(classOf("ELECTRIC_BIKE"), "electric_bike");
});
test("the class filter selects bikes and ignores unknown values", () => {
  assert.equal(vehicleWhere({ vehicle_class: "motorbike" }).vehicle_class, "motorbike");
  assert.equal("vehicle_class" in vehicleWhere({ vehicle_class: "spaceship" }), false);
  assert.equal(vehicleWhere({ body_type: "Scooter" }).body_type, "Scooter");
});
test("the sample set is 30 cars and 30 bikes with no contact details, photos or private documents", () => {
  const rows = sampleListings(new Date("2026-12-17")) as any[];
  assert.equal(rows.filter((r) => r.vehicle_class === "car").length, 30);
  assert.equal(rows.filter((r) => r.vehicle_class !== "car").length, 30);
  assert.ok(rows.filter((r) => r.vehicle_class === "electric_bike").length >= 10);
  for (const r of rows) {
    assert.equal(r.is_sample, true); assert.equal(r.listing_type, "vehicle"); assert.equal(r.registration_no, null);
    assert.match(r.description, /^Sample listing\./); assert.ok(!/\b(?:\+?254|07\d{2}|01\d{2})\d{6}\b|@/.test(r.description), "no phone or email in the text");
    const again = parseVehicle((n) => ({ ...r, vehicle_class: r.vehicle_class, registration_no: "KAA 111A", mileage_km: String(r.mileage_km), year: String(r.year), price: String(r.price), engine_cc: r.engine_cc ? String(r.engine_cc) : "", battery_range_km: r.battery_range_km ? String(r.battery_range_km) : "" } as any)[n] ?? "", new Date("2026-12-17"));
    assert.equal(again.ok, true, `${r.title} passes the same rules real listings do: ${(again as any).error ?? ""}`);
  }
  assert.equal(new Set(rows.map((r) => r.title + r.county)).size, rows.length, "no duplicate samples");
});

test("sample photo links are fixed per listing and stay on the approved photo host", () => {
  assert.equal(samplePhotoUrl("car", 1), "https://loremflickr.com/1000/667/car?lock=102");
  assert.equal(samplePhotoUrl("car", 51), samplePhotoUrl("car", 1));
  assert.match(samplePhotoUrl("motorbike", 9), /^https:\/\/loremflickr\.com\/1000\/667\/motorcycle,bicycle\?lock=2\d\d$/);
  assert.match(samplePhotoUrl("electric_bike", 12), /\/ebike,electric-bike\?lock=3\d\d$/);
  assert.equal(samplePhotoUrl("unknown", 3), samplePhotoUrl("car", 3));
});
