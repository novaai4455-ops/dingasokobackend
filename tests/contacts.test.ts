import test from "node:test";
import assert from "node:assert/strict";
import { parseContacts, publicContacts } from "../src/contacts";

const from = (o: Record<string, string>) => (k: string) => o[k] ?? "";
test("contacts are optional", () => {
  const r = parseContacts(from({})); assert.ok(r.ok && r.data.contact_phone === null && r.data.contact_whatsapp === null);
});
test("numbers are normalised and bad ones refused", () => {
  const r = parseContacts(from({ contact_phone: "0712 345 678", contact_whatsapp: "+254 733 111 222", contact_other: "Instagram @cars_ke" }));
  assert.ok(r.ok); if (r.ok) { assert.equal(r.data.contact_phone, "254712345678"); assert.equal(r.data.contact_whatsapp, "254733111222"); assert.equal(r.data.contact_other, "Instagram @cars_ke"); }
  assert.equal(parseContacts(from({ contact_phone: "12345" })).ok, false);
  assert.equal(parseContacts(from({ contact_whatsapp: "abc" })).ok, false);
});
test("other contact strips angle brackets and is capped", () => {
  const r = parseContacts(from({ contact_other: "<b>hi</b>" + "x".repeat(300) })); assert.ok(r.ok); if (r.ok) { assert.ok(!r.data.contact_other!.includes("<")); assert.ok(r.data.contact_other!.length <= 160); }
});
test("public contacts fall back to the account phone", () => {
  assert.equal(publicContacts({}, "254700000001", "a@b.co").seller_phone, "254700000001");
  assert.equal(publicContacts({ contact_phone: "254712345678" }, "254700000001", null).seller_phone, "254712345678");
});
