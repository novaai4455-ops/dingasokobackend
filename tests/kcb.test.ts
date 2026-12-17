import assert from "node:assert/strict";
import { test } from "node:test";
import { callbackToken, getKcbToken, initiateKcb, KcbError, kcbConfig, parseKcbCallback, verifyCallbackToken, type KcbBindings } from "../src/kcb";

const env: KcbBindings = {
  KCB_CONSUMER_KEY: "test-key", KCB_CONSUMER_SECRET: "test-secret", KCB_SHORTCODE: "522522", KCB_TILL: "1234567",
  KCB_CALLBACK_SECRET: "test-callback-secret-with-at-least-32-characters", KCB_CALLBACK_URL: "https://example.com//api/payments/callback",
};
const payment = { id: 123, phone: "254712345678", amount: 400 };
function accepted() {
  return { header: { statusCode: "0" }, response: { ResponseCode: "0", CheckoutRequestID: "ws_CO_test", MerchantRequestID: "merchant-test" } };
}
function callback() {
  return { Body: { stkCallback: { CheckoutRequestID: "ws_CO_test", MerchantRequestID: "merchant-test", ResultCode: 0,
    CallbackMetadata: { Item: [{ Name: "Amount", Value: 400 }, { Name: "PhoneNumber", Value: 254712345678 },
      { Name: "MpesaReceiptNumber", Value: "TEST123456" }] } } } };
}
function mockFetch(response: () => Response | Promise<Response>) {
  return (async (url: any) => String(url).endsWith("/token")
    ? Response.json({ access_token: "fake-access-token", expires_in: 3600 }) : response()) as typeof fetch;
}

test("live STK payload carries amount, till reference and a payment-bound callback", async () => {
  const result = await initiateKcb(env, payment, (async (url: any, init: any) => {
    assert.equal(init.redirect, "manual");
    if (String(url).endsWith("/token")) return Response.json({ access_token: "fake-access-token", expires_in: 3600 });
    assert.equal(String(url), "https://api.buni.kcbgroup.com/mm/api/request/1.0.0/stkpush");
    const body = JSON.parse(init.body);
    assert.equal(body.amount, "400"); assert.equal(body.phoneNumber, payment.phone);
    assert.equal(body.invoiceNumber, "1234567-SS123"); assert.equal(body.sharedShortCode, true);
    assert.equal(body.orgShortCode, "522522"); assert.equal(body.transactionDescription, "Shamba Soko");
    const callbackUrl = new URL(body.callbackUrl);
    assert.equal(callbackUrl.pathname, "/api/payments/callback");
    assert.equal(callbackUrl.searchParams.get("payment"), "123");
    assert.equal(await verifyCallbackToken(env.KCB_CALLBACK_SECRET, 123, callbackUrl.searchParams.get("token")!), true);
    return Response.json(accepted());
  }) as typeof fetch);
  assert.deepEqual(result, { checkoutId: "ws_CO_test", merchantId: "merchant-test" });
});

test("callback authentication rejects missing, forged, cross-payment and rotated secrets", async () => {
  const token = await callbackToken(env.KCB_CALLBACK_SECRET!, 123);
  assert.equal(await verifyCallbackToken(env.KCB_CALLBACK_SECRET, 123, token), true);
  assert.equal(await verifyCallbackToken(env.KCB_CALLBACK_SECRET, 124, token), false);
  assert.equal(await verifyCallbackToken("different-secret-with-at-least-32-characters", 123, token), false);
  assert.equal(await verifyCallbackToken(env.KCB_CALLBACK_SECRET, 123, "0".repeat(64)), false);
  assert.equal(await verifyCallbackToken(undefined, 123, token), false);
});

test("both KCB gateway and M-PESA acceptance codes must succeed", async () => {
  for (const body of [
    { header: { statusCode: "1" }, response: { ResponseCode: "0" } },
    { header: { statusCode: "0" }, response: { ResponseCode: "1" } },
  ]) await assert.rejects(initiateKcb(env, payment, mockFetch(() => Response.json(body))),
    (e: any) => e instanceof KcbError && !e.uncertain);
});

test("timeouts, malformed responses and provider server errors stay uncertain without retrying", async () => {
  for (const response of [() => { throw Error("timeout"); }, () => Response.json({}), () => new Response("Unavailable", { status: 503 })]) {
    let pushes = 0;
    await assert.rejects(initiateKcb(env, payment, mockFetch(() => { pushes++; return response(); })),
      (e: any) => e instanceof KcbError && e.uncertain);
    assert.equal(pushes, 1);
  }
});

test("HTTP rejection and authentication errors are definite failures", async () => {
  await assert.rejects(initiateKcb(env, payment, mockFetch(() => Response.json({}, { status: 403 }))),
    (e: any) => e instanceof KcbError && !e.uncertain);
  await assert.rejects(initiateKcb({ ...env, KCB_CONSUMER_KEY: "invalid-key" }, payment,
    (async () => Response.json({}, { status: 401 })) as typeof fetch), (e: any) => e.code === "kcb_auth_rejected" && !e.uncertain);
});

test("token and STK redirects fail without following them or retrying", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    let tokenCalls = 0;
    await assert.rejects(getKcbToken({ ...env, KCB_CONSUMER_KEY: `redirect-${status}` },
      (async (_url: any, init: any) => {
        tokenCalls++;
        assert.equal(init.redirect, "manual");
        return new Response(null, { status, headers: { Location: "https://example.com/token" } });
      }) as typeof fetch), (e: any) => e.code === "kcb_auth_rejected" && !e.uncertain);
    assert.equal(tokenCalls, 1);

    let pushes = 0;
    await assert.rejects(initiateKcb(env, payment, (async (url: any, init: any) => {
      assert.equal(init.redirect, "manual");
      if (String(url).endsWith("/token")) return Response.json({ access_token: "fake-access-token", expires_in: 3600 });
      pushes++;
      return new Response(null, { status, headers: { Location: "https://example.com/stk" } });
    }) as typeof fetch), (e: any) => e.code === "kcb_stk_rejected" && !e.uncertain);
    assert.equal(pushes, 1);
  }
});

test("configuration fails closed for missing secrets and non-KCB credential destinations", () => {
  assert.throws(() => kcbConfig({ ...env, KCB_CALLBACK_SECRET: "" }));
  assert.throws(() => kcbConfig({ ...env, KCB_TOKEN_ENDPOINT: "https://example.com/token" }));
  assert.throws(() => kcbConfig({ ...env, KCB_CALLBACK_URL: "http://example.com/api/payments/callback" }));
});

test("success callback requires valid amount, receipt, phone and unique metadata", () => {
  assert.deepEqual(parseKcbCallback(callback()), { checkoutId: "ws_CO_test", merchantId: "merchant-test", success: true,
    amount: 400, phone: "254712345678", receipt: "TEST123456" });
  for (const value of [null, {}, { Body: { stkCallback: { ResultCode: 0 } } }]) assert.equal(parseKcbCallback(value), null);
  const missing = callback(); missing.Body.stkCallback.CallbackMetadata.Item.pop(); assert.equal(parseKcbCallback(missing), null);
  const duplicate = callback(); duplicate.Body.stkCallback.CallbackMetadata.Item.push({ Name: "Amount", Value: 1 });
  assert.equal(parseKcbCallback(duplicate), null);
  const malformed: any = callback(); malformed.Body.stkCallback.ResultCode = null; assert.equal(parseKcbCallback(malformed), null);
});

test("cancelled STK callback does not require success metadata", () => {
  assert.deepEqual(parseKcbCallback({ Body: { stkCallback: {
    CheckoutRequestID: "ws_CO_test", MerchantRequestID: "merchant-test", ResultCode: 1032,
  } } }), { checkoutId: "ws_CO_test", merchantId: "merchant-test", success: false });
});
