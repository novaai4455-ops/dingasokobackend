import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APPLICANT_EDITABLE, REVIEWER_ACTIONS, STATUSES, TRANSITIONS, canTransition, computeAccess, deniedMessage, legacyPolicy,
  missingForSubmit, signatureMatches, type Action,
} from "../src/access";

test("only an approved application grants seller or surveyor access to an ordinary account", () => {
  for (const status of [null, ...STATUSES]) {
    for (const kind of ["seller", "surveyor"] as const) {
      const access = computeAccess(kind, "buyer", status, "grace");
      assert.equal(access.canOperate, status === "approved", `${kind}/${status} operate`);
      assert.equal(access.canManage, status === "approved", `${kind}/${status} manage`);
    }
  }
});
test("administrators never hold seller or surveyor access", () => {
  for (const kind of ["seller", "surveyor"] as const)
    assert.deepEqual(computeAccess(kind, "admin", "approved", "grace"), { status: "approved", level: "none", canOperate: false, canManage: false });
});
test("legacy accounts keep every tool in grace, and only existing records in enforce; revocation always blocks", () => {
  for (const kind of ["seller", "surveyor"] as const) {
    assert.deepEqual(computeAccess(kind, kind, null, "grace"), { status: "not_started", level: "legacy", canOperate: true, canManage: true });
    assert.deepEqual(computeAccess(kind, kind, "submitted", "enforce"), { status: "submitted", level: "legacy", canOperate: false, canManage: true });
    assert.equal(computeAccess(kind, kind, "rejected", "grace").level, "legacy");
    for (const status of ["suspended", "revoked"]) {
      const blocked = computeAccess(kind, kind, status, "grace");
      assert.equal(blocked.level, "blocked"); assert.equal(blocked.canManage, false); assert.equal(blocked.canOperate, false);
    }
    assert.equal(computeAccess(kind, kind, "approved", "enforce").canOperate, true);
  }
  // A legacy seller is not treated as a surveyor, and vice versa.
  assert.equal(computeAccess("surveyor", "seller", null, "grace").level, "none");
});
test("unknown policy values fail closed to the default grace policy only for legacy accounts", () => {
  assert.equal(legacyPolicy(undefined), "grace"); assert.equal(legacyPolicy("enforce"), "enforce"); assert.equal(legacyPolicy("anything"), "grace");
});
test("state machine allows exactly the documented transitions", () => {
  const allowed: Record<Action, string[]> = {
    submit: ["draft", "changes_requested"], start_review: ["submitted"], request_changes: ["submitted", "under_review"],
    approve: ["submitted", "under_review"], reject: ["submitted", "under_review"], suspend: ["approved"], reinstate: ["suspended"], revoke: ["approved", "suspended"],
  };
  for (const action of Object.keys(TRANSITIONS) as Action[])
    for (const status of STATUSES) assert.equal(canTransition(action, status), allowed[action].includes(status), `${action} from ${status}`);
  assert.ok(!REVIEWER_ACTIONS.includes("submit" as Action));
  for (const action of ["request_changes", "reject", "suspend", "reinstate", "revoke"] as Action[]) assert.equal(TRANSITIONS[action].needsReason, true, action);
  assert.deepEqual([...APPLICANT_EDITABLE], ["draft", "changes_requested", "rejected"]);
});
test("denial messages tell people what to do next", () => {
  assert.match(deniedMessage("seller", computeAccess("seller", "buyer", null, "grace")), /Apply to become a seller/);
  assert.match(deniedMessage("seller", computeAccess("seller", "buyer", "submitted", "grace")), /being reviewed/);
  assert.match(deniedMessage("surveyor", computeAccess("surveyor", "buyer", "rejected", "grace")), /not approved/);
});
test("file signatures must match the declared type", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 rest"), png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]), jpg = new Uint8Array([255, 216, 255, 224]);
  assert.ok(signatureMatches("application/pdf", pdf)); assert.ok(signatureMatches("image/png", png)); assert.ok(signatureMatches("image/jpeg", jpg));
  assert.ok(!signatureMatches("application/pdf", png)); assert.ok(!signatureMatches("image/jpeg", pdf)); assert.ok(!signatureMatches("text/html", pdf));
  assert.ok(!signatureMatches("application/pdf", new TextEncoder().encode("<html>%PDF")));
});
test("submission needs identity answers, evidence and consent", () => {
  const full = { legal_name: "Wanjiru Example Kamau", contact_phone: "254712345678", id_type: "national_id", license_no: "LSK/1", consented_at: new Date() };
  assert.deepEqual(missingForSubmit("seller", full, ["gov_id"]), []);
  assert.deepEqual(missingForSubmit("surveyor", full, ["gov_id", "licence_evidence"]), []);
  assert.deepEqual(missingForSubmit("surveyor", full, ["gov_id"]).map((m) => m.field), ["licence_evidence"]);
  assert.deepEqual(missingForSubmit("surveyor", { ...full, license_no: "" }, ["gov_id", "licence_evidence"]).map((m) => m.field), ["license_no"]);
  assert.deepEqual(missingForSubmit("seller", {}, []).map((m) => m.field), ["legal_name", "contact_phone", "id_type", "gov_id", "consent"]);
});
