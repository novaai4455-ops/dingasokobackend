-- Additive: vehicle listings for DingaSoko. Existing rows are not changed: they keep their land fields and get
-- listing_type = 'land' from the column default, so they never appear as cars. Nothing is dropped or rewritten.
-- size_acres and parcel_no only lose their NOT NULL rule (a vehicle has neither); existing values are untouched.
ALTER TABLE "listings"
    ADD COLUMN "listing_type" TEXT NOT NULL DEFAULT 'land',
    ADD COLUMN "make" TEXT,
    ADD COLUMN "model" TEXT,
    ADD COLUMN "year" INTEGER,
    ADD COLUMN "body_type" TEXT,
    ADD COLUMN "mileage_km" INTEGER,
    ADD COLUMN "fuel" TEXT,
    ADD COLUMN "transmission" TEXT,
    ADD COLUMN "vehicle_condition" TEXT,
    ADD COLUMN "engine_cc" INTEGER,
    ADD COLUMN "registration_no" TEXT;

ALTER TABLE "listings" ALTER COLUMN "size_acres" DROP NOT NULL;
ALTER TABLE "listings" ALTER COLUMN "parcel_no" DROP NOT NULL;

CREATE INDEX "listings_listing_type_status_make_idx" ON "listings"("listing_type", "status", "make");
