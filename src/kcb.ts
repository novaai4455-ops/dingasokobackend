export type KcbBindings = {
  KCB_BASE_URL?: string;
  KCB_TOKEN_ENDPOINT?: string;
  KCB_STK_ENDPOINT?: string;
  KCB_CONSUMER_KEY?: string;
  KCB_CONSUMER_SECRET?: string;
  KCB_SHORTCODE?: string;
  KCB_TILL?: string;
  KCB_CALLBACK_URL?: string;
  KCB_CALLBACK_SECRET?: string;
  KCB_ROUTE_CODE?: string;
};

export class KcbError extends Error {
  constructor(public code: string, public uncertain = false) {
    super(code);
  }
}

function endpoint(value: string | undefined, fallback: string) {
  const url = new URL(value || fallback);
  if (url.protocol !== "https:" || !["api.buni.kcbgroup.com", "uat.buni.kcbgroup.com"].includes(url.hostname)
    || url.username || url.password || url.port || url.hash) throw new KcbError("invalid_kcb_endpoint");
  return url.toString();
}

export function kcbConfig(env: KcbBindings) {
  if (!env.KCB_CONSUMER_KEY || !env.KCB_CONSUMER_SECRET || !/^\d{1,15}$/.test(env.KCB_TILL || "")
    || !/^\d{1,15}$/.test(env.KCB_SHORTCODE || "") || (env.KCB_CALLBACK_SECRET?.length || 0) < 32)
    throw new KcbError("missing_kcb_configuration");
  const callback = new URL(env.KCB_CALLBACK_URL || "");
  callback.pathname = callback.pathname.replace(/\/{2,}/g, "/");
  if (callback.protocol !== "https:" || callback.pathname !== "/api/payments/callback"
    || callback.username || callback.password || callback.search || callback.hash)
    throw new KcbError("invalid_callback_url");
  const base = env.KCB_BASE_URL || "https://api.buni.kcbgroup.com";
  return {
    tokenUrl: endpoint(env.KCB_TOKEN_ENDPOINT, `${base}/token`),
    stkUrl: endpoint(env.KCB_STK_ENDPOINT, `${base}/mm/api/request/1.0.0/stkpush`),
    callback,
  };
}

// KCB relays unsigned STK results. A payment-specific HMAC in the callback URL
// authenticates the callback without relying on a custom header KCB cannot send.
export async function callbackToken(secret: string, id: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`kcb-payment:${id}`));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyCallbackToken(secret: string | undefined, id: number, supplied: string) {
  if (!secret || secret.length < 32 || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  const expected = await callbackToken(secret, id);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return difference === 0;
}

let cachedToken: { key: string; token: string; until: number } | undefined;
export async function getKcbToken(env: KcbBindings, fetcher: typeof fetch = fetch) {
  const config = kcbConfig(env);
  const key = `${config.tokenUrl}:${env.KCB_CONSUMER_KEY}:${env.KCB_CONSUMER_SECRET}`;
  if (cachedToken?.key === key && cachedToken.until > Date.now()) return cachedToken.token;
  let response: Response;
  try {
    response = await fetcher(config.tokenUrl, {
      // Manual mode works with the deployed Workers compatibility date and never
      // forwards credentials to a redirect destination. Non-2xx responses fail below.
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Basic ${btoa(`${env.KCB_CONSUMER_KEY}:${env.KCB_CONSUMER_SECRET}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
  } catch { throw new KcbError("kcb_auth_unavailable"); }
  const body = await response.json().catch(() => null) as any;
  if (!response.ok || typeof body?.access_token !== "string" || !body.access_token)
    throw new KcbError("kcb_auth_rejected");
  cachedToken = { key, token: body.access_token, until: Date.now() + Math.max(0, (Number(body.expires_in) || 300) - 60) * 1000 };
  return cachedToken.token;
}

export async function initiateKcb(env: KcbBindings, payment: { id: number; phone: string; amount: number }, fetcher: typeof fetch = fetch) {
  const config = kcbConfig(env);
  if (!/^254[17]\d{8}$/.test(payment.phone) || !Number.isSafeInteger(payment.amount) || payment.amount < 1)
    throw new KcbError("invalid_payment");
  const token = await getKcbToken(env, fetcher);
  config.callback.searchParams.set("payment", String(payment.id));
  config.callback.searchParams.set("token", await callbackToken(env.KCB_CALLBACK_SECRET!, payment.id));
  let response: Response;
  try {
    response = await fetcher(config.stkUrl, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(25_000),
      headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json",
        messageId: `SS-${payment.id}-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
        ...(env.KCB_ROUTE_CODE ? { routeCode: env.KCB_ROUTE_CODE } : {}),
      },
      body: JSON.stringify({
        phoneNumber: payment.phone, amount: String(payment.amount),
        invoiceNumber: `${env.KCB_TILL}-SS${payment.id}`,
        sharedShortCode: true, orgShortCode: env.KCB_SHORTCODE, orgPassKey: "",
        callbackUrl: config.callback.toString(), transactionDescription: "Shamba Soko",
      }),
    });
  } catch { throw new KcbError("kcb_stk_timeout", true); }
  // Never retry a push automatically: the first request may already have reached M-PESA.
  if (response.status === 401) cachedToken = undefined;
  const body = await response.json().catch(() => null) as any;
  if (response.status >= 500 || response.status === 408) throw new KcbError("kcb_stk_unavailable", true);
  if (!response.ok) throw new KcbError("kcb_stk_rejected");
  if ((body?.header?.statusCode != null && String(body.header.statusCode) !== "0")
    || (body?.response?.ResponseCode != null && String(body.response.ResponseCode) !== "0"))
    throw new KcbError("kcb_stk_rejected");
  if (String(body?.header?.statusCode) !== "0" || String(body?.response?.ResponseCode) !== "0"
    || !validId(body?.response?.CheckoutRequestID) || !validId(body?.response?.MerchantRequestID))
    throw new KcbError("kcb_stk_invalid_response", true);
  return { checkoutId: body.response.CheckoutRequestID as string, merchantId: body.response.MerchantRequestID as string };
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 150 && /^[\w-]+$/.test(value);
}

export type KcbCallback = {
  checkoutId: string; merchantId: string; success: boolean;
  amount?: number; phone?: string; receipt?: string;
};

export function parseKcbCallback(body: any): KcbCallback | null {
  const result = body?.Body?.stkCallback;
  if (!validId(result?.CheckoutRequestID) || !validId(result?.MerchantRequestID)
    || !((typeof result.ResultCode === "number" && Number.isSafeInteger(result.ResultCode) && result.ResultCode >= 0)
      || (typeof result.ResultCode === "string" && /^\d+$/.test(result.ResultCode)))) return null;
  const parsed: KcbCallback = {
    checkoutId: result.CheckoutRequestID, merchantId: result.MerchantRequestID, success: Number(result.ResultCode) === 0,
  };
  if (!parsed.success) return parsed;
  const items = result.CallbackMetadata?.Item;
  if (!Array.isArray(items)) return null;
  const values = new Map<string, unknown>();
  for (const item of items) {
    if (typeof item?.Name !== "string" || values.has(item.Name)) return null;
    values.set(item.Name, item.Value);
  }
  const amount = values.get("Amount"), phone = String(values.get("PhoneNumber") ?? ""), receipt = values.get("MpesaReceiptNumber");
  if (!((typeof amount === "number" || (typeof amount === "string" && /^\d+(\.0+)?$/.test(amount)))
    && Number.isSafeInteger(Number(amount)) && Number(amount) > 0)
    || !/^254[17]\d{8}$/.test(phone) || typeof receipt !== "string" || !/^[A-Z0-9]{8,30}$/.test(receipt)) return null;
  return { ...parsed, amount: Number(amount), phone, receipt };
}
