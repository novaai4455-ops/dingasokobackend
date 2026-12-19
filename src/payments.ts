import type { PrismaClient } from "./generated/prisma-node/client";
import type { KcbCallback } from "./kcb";

export async function settleKcbPayment(db: PrismaClient, id: number, callback: KcbCallback) {
  return db.$transaction(async (tx) => {
    // Serialize callbacks for this payment; credit and status changes commit together.
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${id} FOR UPDATE`;
    const payment = await tx.payment.findUnique({ where: { id } });
    if (!payment || payment.provider !== "kcb") return "invalid" as const;
    if ((payment.checkout_id && payment.checkout_id !== callback.checkoutId)
      || (payment.merchant_id && payment.merchant_id !== callback.merchantId)) return "invalid" as const;
    if (callback.success && (callback.amount !== payment.amount || callback.phone !== payment.phone)) return "invalid" as const;
    if (payment.status !== "pending") return "duplicate" as const;
    await tx.payment.update({ where: { id }, data: {
      status: callback.success ? "success" : "failed", checkout_id: callback.checkoutId, merchant_id: callback.merchantId,
      receipt: callback.receipt || null, provider_ref: callback.receipt || payment.provider_ref, completed_at: new Date(),
    } });
    if (!callback.success) return "settled" as const;
    if (payment.kind === "listing") {
      // SQL updates also serialize distinct payments extending the same listing.
      await tx.$executeRaw`UPDATE listings SET
        expires_at = CASE WHEN status = 'live' THEN GREATEST(COALESCE(expires_at, NOW()), NOW()) + INTERVAL '30 days' ELSE expires_at END,
        status = CASE WHEN status = 'unpaid' THEN 'pending' ELSE status END
        WHERE id = ${payment.ref_id}`;
    } else if (payment.kind === "mechanic") {
      await tx.$executeRaw`UPDATE mechanics SET sub_until = GREATEST(COALESCE(sub_until, NOW()), NOW()) + INTERVAL '365 days'
        WHERE user_id = ${payment.ref_id}`;
    } else if (payment.kind === "surveyor") {
      await tx.$executeRaw`UPDATE surveyors SET sub_until = GREATEST(COALESCE(sub_until, NOW()), NOW()) + INTERVAL '30 days'
        WHERE user_id = ${payment.ref_id}`;
    }
    return "settled" as const;
  });
}
