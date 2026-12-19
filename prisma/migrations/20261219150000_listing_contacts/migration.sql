-- Seller contact details per listing, plus indexes for the newest-first feed and the seller's own list. Additive only.
ALTER TABLE "listings" ADD COLUMN "contact_phone" TEXT;
ALTER TABLE "listings" ADD COLUMN "contact_whatsapp" TEXT;
ALTER TABLE "listings" ADD COLUMN "contact_other" TEXT;
CREATE INDEX "listings_status_created_at_idx" ON "listings"("status", "created_at");
CREATE INDEX "listings_seller_id_created_at_idx" ON "listings"("seller_id", "created_at");
