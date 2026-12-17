// Vehicle listings: the allowed values, the checks a submission must pass, and the search filters.
// Plain functions with no framework or database imports, so the rules can be tested on their own and the
// route handlers in worker.ts stay thin. Listings from before DingaSoko have listing_type "land" and never use any of this.

export const LISTING_TYPE_VEHICLE = "vehicle";
export const LISTING_TYPE_LAND = "land";

/** What is being sold. Existing vehicle rows (written before bikes were added) are cars. */
export const VEHICLE_CLASSES = ["car", "motorbike", "electric_bike"] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];
export const CLASS_LABEL: Record<VehicleClass, string> = { car: "car", motorbike: "motorbike", electric_bike: "electric bike" };
export const classOf = (raw: unknown): VehicleClass => VEHICLE_CLASSES.find((c) => c === String(raw ?? "").trim().toLowerCase()) ?? "car";

export const BODY_TYPES = ["SUV", "Hatchback", "Saloon", "Station wagon", "Pickup", "Van", "Coupe", "Convertible", "Minibus"] as const;
export const MOTORBIKE_TYPES = ["Standard", "Scooter", "Sport", "Cruiser", "Off-road", "Boda boda"] as const;
export const EBIKE_TYPES = ["Commuter", "Scooter", "Boda boda", "Cargo", "Mountain"] as const;
export const TYPES_BY_CLASS: Record<VehicleClass, readonly string[]> = { car: BODY_TYPES, motorbike: MOTORBIKE_TYPES, electric_bike: EBIKE_TYPES };
export const ALL_TYPES: readonly string[] = [...new Set([...BODY_TYPES, ...MOTORBIKE_TYPES, ...EBIKE_TYPES])];
export const FUELS = ["Petrol", "Diesel", "Hybrid", "Electric"] as const;
export const TRANSMISSIONS = ["Automatic", "Manual"] as const;
export const CONDITIONS = ["Foreign used", "Kenyan used", "New"] as const;

export const VEHICLE_MIN_PRICE = 50_000;
export const BIKE_MIN_PRICE = 15_000;
export const minPrice = (cls: VehicleClass) => (cls === "car" ? VEHICLE_MIN_PRICE : BIKE_MIN_PRICE);
/** Cars and motorbikes are registered and have a logbook. An electric bike may have neither, so it only needs the seller ID. */
export const needsLogbook = (cls: VehicleClass) => cls !== "electric_bike";
export const VEHICLE_MAX_PRICE = 500_000_000;
export const MAX_MILEAGE_KM = 1_500_000;
export const FIRST_YEAR = 1970;

/** Collapse stray whitespace and control characters, then trim and cap the length. */
export const tidy = (value: unknown, max = 500) =>
  String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

const oneOf = <T extends string>(list: readonly T[], value: string): T | null =>
  list.find((item) => item.toLowerCase() === value.trim().toLowerCase()) ?? null;

/** Kenyan registrations look like "KDA 123A"; older and special plates differ, so only the shape is checked. */
export function normaliseRegistration(value: unknown): string {
  return tidy(value, 20).toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ");
}
const REGISTRATION = /^[A-Z0-9][A-Z0-9 ]{3,11}[A-Z0-9]$/;

export const composeTitle = (year: number, make: string, model: string) => [year, make, model].filter(Boolean).join(" ");

export type VehicleFields = {
  vehicle_class: VehicleClass; battery_range_km: number | null;
  title: string; description: string; price: number; negotiable: boolean;
  county: string; subcounty: string; ward: string | null; landmark: string | null;
  make: string; model: string; year: number; body_type: string; mileage_km: number;
  fuel: string; transmission: string; vehicle_condition: string; engine_cc: number | null;
  registration_no: string | null;
};
export type Parsed = { ok: true; data: VehicleFields } | { ok: false; error: string };

/** Whole numbers only: "12.5", "1e3" and "12 000" are refused rather than guessed at. */
const wholeNumber = (raw: string): number | null => (/^\d{1,10}$/.test(raw.replace(/[,\s]/g, "")) ? Number(raw.replace(/[,\s]/g, "")) : null);

export function parseVehicle(get: (name: string) => string, now = new Date()): Parsed {
  const fail = (error: string): Parsed => ({ ok: false, error });
  const cls = classOf(get("vehicle_class")), noun = CLASS_LABEL[cls];
  const make = tidy(get("make"), 40), model = tidy(get("model"), 60);
  if (make.length < 2) return fail(cls === "car" ? "Choose or enter the make, for example Toyota." : "Choose or enter the make, for example Honda.");
  if (model.length < 1) return fail(cls === "car" ? "Enter the model, for example Axio." : "Enter the model, for example CB 125.");
  const year = wholeNumber(get("year"));
  if (year === null || year < FIRST_YEAR || year > now.getFullYear() + 1) return fail(`Enter the year of manufacture, between ${FIRST_YEAR} and ${now.getFullYear() + 1}.`);
  const body_type = oneOf(TYPES_BY_CLASS[cls], get("body_type"));
  if (!body_type) return fail(cls === "car" ? "Choose the body type." : "Choose the type.");
  const mileage_km = wholeNumber(get("mileage_km"));
  if (mileage_km === null || mileage_km > MAX_MILEAGE_KM) return fail("Enter the mileage in kilometres as a whole number.");
  // An electric bike is always electric; a motorbike is petrol or electric. Cars choose from the full list.
  const fuel = cls === "electric_bike" ? "Electric" : oneOf((cls === "motorbike" ? ["Petrol", "Electric"] : FUELS) as readonly string[], get("fuel"));
  if (!fuel) return fail("Choose the fuel type.");
  const transmission = cls === "electric_bike" && !get("transmission").trim() ? "Automatic" : oneOf(TRANSMISSIONS, get("transmission"));
  if (!transmission) return fail("Choose the transmission.");
  const vehicle_condition = oneOf(CONDITIONS, get("vehicle_condition"));
  if (!vehicle_condition) return fail("Choose the condition.");
  let engine_cc: number | null = null;
  if (cls !== "electric_bike" && get("engine_cc").trim()) {
    engine_cc = wholeNumber(get("engine_cc"));
    if (engine_cc === null || engine_cc < 50 || engine_cc > 10_000) return fail("Engine size is optional. If you add it, enter it in cc, between 50 and 10,000.");
  }
  let battery_range_km: number | null = null;
  if (cls === "electric_bike" && get("battery_range_km").trim()) {
    battery_range_km = wholeNumber(get("battery_range_km"));
    if (battery_range_km === null || battery_range_km < 5 || battery_range_km > 600) return fail("Battery range is optional. If you add it, enter the range of one full charge in km, between 5 and 600.");
  }
  const plate = normaliseRegistration(get("registration_no"));
  const registration_no: string | null = plate || null;
  if (!(registration_no === null && !needsLogbook(cls)) && !REGISTRATION.test(plate)) return fail(needsLogbook(cls) ? "Enter the registration number as shown on the logbook, for example KDA 123A." : "If the bike has a registration number, enter it as shown on its plate. Otherwise leave it empty.");
  if (vehicle_condition === "New" && mileage_km > 500) return fail(`${cls === "electric_bike" ? "An" : "A"} ${noun} marked New should have a mileage of 500 km or less.`);
  const price = wholeNumber(get("price"));
  if (price === null || price < minPrice(cls) || price > VEHICLE_MAX_PRICE) return fail(`Enter the asking price in KES, at least ${minPrice(cls).toLocaleString("en-KE")}.`);
  const county = tidy(get("county"), 40), subcounty = tidy(get("subcounty"), 60);
  if (!county || !subcounty) return fail(`Choose the county and enter the town or area where the ${noun} is.`);
  const description = tidy(get("description"), 3000);
  if (description.length < 30) return fail(`Describe the ${noun} in a few sentences, at least 30 letters.`);
  // Sellers can leave the title blank: it is built from the year, make and model.
  const title = tidy(get("title"), 120) || composeTitle(year, make, model);
  if (title.length < 8) return fail("Give the listing a clear title (at least 8 letters).");
  return {
    ok: true,
    data: {
      title, description, price, negotiable: !!get("negotiable"), county, subcounty,
      ward: tidy(get("ward"), 60) || null, landmark: tidy(get("landmark"), 120) || null,
      vehicle_class: cls, battery_range_km, make, model, year, body_type, mileage_km, fuel, transmission, vehicle_condition, engine_cc, registration_no,
    },
  };
}

/** File fields a vehicle submission may carry. Land documents are refused so a logbook is never filed as a title deed. */
export const VEHICLE_FILE_FIELDS = ["photos", "video", "logbook", "seller_id"] as const;
export const LAND_FILE_FIELDS = ["photos", "video", "title_deed", "search_doc", "seller_id"] as const;
export const FILE_KIND: Record<string, string> = {
  photos: "photo", video: "video", title_deed: "title_deed", search_doc: "search", seller_id: "seller_id", logbook: "logbook",
};

export const VEHICLE_SORTS: Record<string, Record<string, "asc" | "desc">> = {
  price_asc: { price: "asc" }, price_desc: { price: "desc" },
  year_desc: { year: "desc" }, mileage_asc: { mileage_km: "asc" },
};
export const DEFAULT_SORT = { created_at: "desc" } as const;

const wholeOrNull = (value: string | undefined) => (value && /^\d{1,10}$/.test(value.trim()) ? Number(value) : null);
const equalsAny = (value: string) => ({ equals: value, mode: "insensitive" as const });

/**
 * Turn the query string of GET /api/listings into a Prisma where clause (vehicles only).
 * Unknown or malformed values are ignored rather than rejected, so an old bookmark still loads.
 */
export function vehicleWhere(q: Record<string, string | undefined>): Record<string, any> {
  const where: Record<string, any> = {};
  const make = tidy(q.make, 40); if (make) where.make = equalsAny(make);
  const model = tidy(q.model, 60); if (model) where.model = equalsAny(model);
  const body = oneOf(ALL_TYPES, tidy(q.body_type, 30)); if (body) where.body_type = body;
  const cls = oneOf(VEHICLE_CLASSES, tidy(q.vehicle_class, 20)); if (cls) where.vehicle_class = cls;
  const fuel = oneOf(FUELS, tidy(q.fuel, 20)); if (fuel) where.fuel = fuel;
  const transmission = oneOf(TRANSMISSIONS, tidy(q.transmission, 20)); if (transmission) where.transmission = transmission;
  const condition = oneOf(CONDITIONS, tidy(q.vehicle_condition ?? q.condition, 20)); if (condition) where.vehicle_condition = condition;
  const county = tidy(q.county, 40); if (county) where.county = county;
  const range = (field: string, min: number | null, max: number | null) => {
    const r: Record<string, number> = {};
    if (min !== null && min > 0) r.gte = min;
    if (max !== null && max > 0) r.lte = max;
    if (Object.keys(r).length) where[field] = { ...where[field], ...r };
  };
  range("price", wholeOrNull(q.min_price), wholeOrNull(q.max_price));
  range("year", wholeOrNull(q.min_year), wholeOrNull(q.max_year));
  const maxMileage = wholeOrNull(q.max_mileage);
  if (maxMileage !== null) where.mileage_km = { ...where.mileage_km, lte: maxMileage };
  const term = tidy(q.q, 60);
  if (term) where.OR = ["title", "make", "model", "subcounty", "county", "landmark", "ward"].map((field) => ({ [field]: { contains: term, mode: "insensitive" } }));
  return where;
}
export const vehicleOrder = (sort: string | undefined) => (sort && Object.hasOwn(VEHICLE_SORTS, sort) ? VEHICLE_SORTS[sort] : DEFAULT_SORT);
