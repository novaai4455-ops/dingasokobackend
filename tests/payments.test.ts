import assert from "node:assert/strict";
import { test } from "node:test";
import { settleKcbPayment } from "../src/payments";
import type { KcbCallback } from "../src/kcb";

const success: KcbCallback = { checkoutId: "checkout-1", merchantId: "merchant-1", success: true,
  amount: 400, phone: "254712345678", receipt: "TEST123456" };

function database(overrides: Record<string, unknown> = {}) {
  const payment = { id: 1, provider: "kcb", status: "pending", amount: 400, phone: "254712345678",
    checkout_id: "checkout-1", merchant_id: "merchant-1", kind: "listing", ref_id: 2, ...overrides };
  let credits = 0, locks = 0;
  const tx = {
    $queryRaw: async () => { locks++; },
    payment: { findUnique: async () => ({ ...payment }), update: async ({ data }: any) => Object.assign(payment, data) },
    $executeRaw: async () => { credits++; },
  };
  return { db: { $transaction: async (fn: any) => fn(tx) } as any, payment, credits: () => credits, locks: () => locks };
}

test("replayed success and late failure callbacks never credit twice or reverse success", async () => {
  const state = database();
  assert.equal(await settleKcbPayment(state.db, 1, success), "settled");
  assert.equal(await settleKcbPayment(state.db, 1, success), "duplicate");
  assert.equal(await settleKcbPayment(state.db, 1, { ...success, success: false }), "duplicate");
  assert.equal(state.payment.status, "success"); assert.equal(state.credits(), 1); assert.equal(state.locks(), 3);
});

test("wrong amount, phone, checkout, merchant and legacy payments cannot be credited", async () => {
  for (const overrides of [{ amount: 700 }, { phone: "254711111111" }, { checkout_id: "other" },
    { merchant_id: "other" }, { provider: "legacy" }, { provider: "mock" }]) {
    const state = database(overrides);
    assert.equal(await settleKcbPayment(state.db, 1, success), "invalid");
    assert.equal(state.payment.status, "pending"); assert.equal(state.credits(), 0);
  }
});

test("authenticated early callback can settle before STK acknowledgment is stored", async () => {
  const state = database({ checkout_id: null, merchant_id: null });
  assert.equal(await settleKcbPayment(state.db, 1, success), "settled");
  assert.equal(state.payment.checkout_id, "checkout-1"); assert.equal(state.credits(), 1);
});

test("cancellation records failure without granting listing or subscription access", async () => {
  const state = database({ kind: "surveyor" });
  assert.equal(await settleKcbPayment(state.db, 1, { checkoutId: "checkout-1", merchantId: "merchant-1", success: false }), "settled");
  assert.equal(state.payment.status, "failed"); assert.equal(state.credits(), 0);
});

test("successful surveyor payment credits the subscription once", async () => {
  const state = database({ kind: "surveyor" });
  await settleKcbPayment(state.db, 1, success); await settleKcbPayment(state.db, 1, success);
  assert.equal(state.payment.status, "success"); assert.equal(state.credits(), 1);
});
