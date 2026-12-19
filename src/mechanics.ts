// Mechanic profiles: validation and the public/private shape of a profile. Pure functions so they can be tested without a database.
export const MECHANIC_FEE_DEFAULT = 700;
export const MECHANIC_DAYS = 365;
export const COUNTIES = ['Baringo','Bomet','Bungoma','Busia','Elgeyo-Marakwet','Embu','Garissa','Homa Bay','Isiolo','Kajiado','Kakamega','Kericho','Kiambu','Kilifi','Kirinyaga','Kisii','Kisumu','Kitui','Kwale','Laikipia','Lamu','Machakos','Makueni','Mandera','Marsabit','Meru','Migori','Mombasa','Murang\'a','Nairobi','Nakuru','Nandi','Narok','Nyamira','Nyandarua','Nyeri','Samburu','Siaya','Taita-Taveta','Tana River','Tharaka-Nithi','Trans Nzoia','Turkana','Uasin Gishu','Vihiga','Wajir','West Pokot'];
export const VEHICLE_KINDS = ["Cars", "Motorbikes", "Electric bikes"] as const;

const clean = (value: unknown, max: number) =>
  String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
/** Kenyan mobile number as 2547XXXXXXXX / 2541XXXXXXXX, or null. */
export const normalizePhone = (value: unknown): string | null => {
  let phone = String(value || "").replace(/[\s\-+]/g, "");
  if (/^0[17]\d{8}$/.test(phone)) phone = `254${phone.slice(1)}`;
  return /^254[17]\d{8}$/.test(phone) ? phone : null;
};
export const displayPhone = (phone: string): string => `0${phone.slice(3)}`;

export type MechanicFields = {
  business_name: string; phone: string; whatsapp: boolean; county: string; town: string; landmark: string | null;
  services: string; vehicle_types: string; hours: string | null; bio: string | null;
};
export type MechanicParse = { ok: true; data: MechanicFields } | { ok: false; error: string; field: string };

export function parseMechanic(body: Record<string, unknown>): MechanicParse {
  const fail = (field: string, error: string): MechanicParse => ({ ok: false, field, error });
  const business_name = clean(body.business_name, 80);
  if (business_name.length < 2) return fail("business_name", "Enter your garage or business name, or your own name.");
  const phone = normalizePhone(body.phone);
  if (!phone) return fail("phone", "Enter a Kenyan mobile number customers can call, like 0712 345 678.");
  const county = COUNTIES.find((x) => x.toLowerCase() === clean(body.county, 40).toLowerCase());
  if (!county) return fail("county", "Choose the county where you work.");
  const town = clean(body.town, 60);
  if (town.length < 2) return fail("town", "Enter your town or area, like Mlolongo or Naivasha.");
  const services = clean(body.services, 300);
  if (services.length < 3) return fail("services", "Say what you fix, like engine repair, tyres, towing or electrical.");
  const rawKinds = Array.isArray(body.vehicle_types) ? body.vehicle_types : String(body.vehicle_types ?? "").split(",");
  const kinds = VEHICLE_KINDS.filter((k) => rawKinds.map((x) => String(x).trim().toLowerCase()).includes(k.toLowerCase()));
  if (!kinds.length) return fail("vehicle_types", "Choose at least one kind of vehicle you work on.");
  return { ok: true, data: {
    business_name, phone, whatsapp: body.whatsapp === true || body.whatsapp === "true" || body.whatsapp === "on", county, town,
    landmark: clean(body.landmark, 120) || null, services, vehicle_types: kinds.join(", "),
    hours: clean(body.hours, 80) || null, bio: clean(body.bio, 500) || null,
  } };
}

/** What anyone may see in the directory. No account email, no internal ids beyond the profile id. */
export const publicMechanic = (m: { user_id: number } & MechanicFields) => ({
  id: m.user_id, business_name: m.business_name, phone: displayPhone(m.phone), whatsapp: m.whatsapp, county: m.county, town: m.town,
  landmark: m.landmark, services: m.services, vehicle_types: m.vehicle_types, hours: m.hours, bio: m.bio,
});

/** A profile is shown in the directory only while it is paid for, not hidden by an administrator, and the account is active. */
export const isListed = (m: { hidden: boolean; sub_until: Date | null }, now = new Date()) => !m.hidden && !!m.sub_until && m.sub_until > now;
export const extendSubscription = (current: Date | null, now = new Date()) =>
  new Date(Math.max(current?.getTime() || 0, now.getTime()) + MECHANIC_DAYS * 86_400_000);
