ALTER TABLE "payments"
  ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN "checkout_id" TEXT,
  ADD COLUMN "merchant_id" TEXT,
  ADD COLUMN "receipt" TEXT;

CREATE UNIQUE INDEX "payments_checkout_id_key" ON "payments"("checkout_id");
CREATE UNIQUE INDEX "payments_receipt_key" ON "payments"("receipt");
CREATE INDEX "payments_user_id_kind_ref_id_status_created_at_idx"
  ON "payments"("user_id", "kind", "ref_id", "status", "created_at");
