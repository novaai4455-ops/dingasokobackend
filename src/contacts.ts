// Seller contact details a buyer sees on a listing. Pure, so it can be tested without a database.
import { displayPhone, normalizePhone } from "./mechanics";

export type ListingContacts = { contact_phone: string | null; contact_whatsapp: string | null; contact_other: string | null };
export type ContactParse = { ok: true; data: ListingContacts } | { ok: false; error: string };

const tidy = (value: unknown, max: number) =>
  String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

/** All three fields are optional. A number that is given must be a valid Kenyan mobile number. */
export function parseContacts(get: (name: string) => string): ContactParse {
  const rawPhone = tidy(get("contact_phone"), 20), rawWa = tidy(get("contact_whatsapp"), 20);
  const contact_phone = rawPhone ? normalizePhone(rawPhone) : null;
  if (rawPhone && !contact_phone) return { ok: false, error: "Enter the phone number as 07XX XXX XXX or +254 7XX XXX XXX." };
  const contact_whatsapp = rawWa ? normalizePhone(rawWa) : null;
  if (rawWa && !contact_whatsapp) return { ok: false, error: "Enter the WhatsApp number as 07XX XXX XXX or +254 7XX XXX XXX." };
  return { ok: true, data: { contact_phone, contact_whatsapp, contact_other: tidy(get("contact_other"), 160) || null } };
}

/** What a signed-in buyer is shown. Falls back to the number on the seller's account. */
export function publicContacts(l: Partial<ListingContacts>, accountPhone: string | null, accountEmail: string | null) {
  const phone = l.contact_phone || accountPhone || null;
  return {
    seller_phone: phone, seller_whatsapp: l.contact_whatsapp || null, seller_other: l.contact_other || null, seller_email: accountEmail || null,
    seller_phone_display: phone ? displayPhone(phone) : null,
  };
}
