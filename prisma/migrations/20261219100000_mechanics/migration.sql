-- Additive: a new table for self-service mechanic profiles. Nothing existing is changed.
CREATE TABLE "mechanics" (
    "user_id" INTEGER NOT NULL,
    "business_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "whatsapp" BOOLEAN NOT NULL DEFAULT false,
    "county" TEXT NOT NULL,
    "town" TEXT NOT NULL,
    "landmark" TEXT,
    "services" TEXT NOT NULL,
    "vehicle_types" TEXT NOT NULL,
    "hours" TEXT,
    "bio" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "sub_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mechanics_pkey" PRIMARY KEY ("user_id")
);

CREATE INDEX "mechanics_county_hidden_sub_until_idx" ON "mechanics"("county", "hidden", "sub_until");

ALTER TABLE "mechanics" ADD CONSTRAINT "mechanics_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
