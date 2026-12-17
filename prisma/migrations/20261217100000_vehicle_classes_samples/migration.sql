-- Additive: bikes and electric bikes, and a marker for removable sample listings.
-- Existing rows keep their values: vehicles written before this change become class 'car', nothing is sample.
ALTER TABLE "listings"
    ADD COLUMN "vehicle_class" TEXT NOT NULL DEFAULT 'car',
    ADD COLUMN "battery_range_km" INTEGER,
    ADD COLUMN "is_sample" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "listings_listing_type_vehicle_class_status_idx" ON "listings"("listing_type", "vehicle_class", "status");
