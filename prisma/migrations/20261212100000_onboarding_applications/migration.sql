-- Additive only: new tables, no changes to existing columns or rows.
-- No application rows are created for existing accounts. Legacy sellers and surveyors keep working
-- through the LEGACY_ACCESS policy in src/access.ts until each account applies and is approved.

CREATE TABLE "seller_applications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "legal_name" TEXT,
    "contact_phone" TEXT,
    "id_type" TEXT,
    "consent_version" TEXT,
    "consented_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "reviewed_at" TIMESTAMP(3),
    "reviewer_id" INTEGER,
    "decision_reason" TEXT,
    "retain_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "seller_applications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_applications_status_check" CHECK ("status" IN ('draft','submitted','under_review','changes_requested','approved','rejected','suspended','revoked'))
);

CREATE TABLE "surveyor_applications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "legal_name" TEXT,
    "contact_phone" TEXT,
    "id_type" TEXT,
    "license_no" TEXT,
    "consent_version" TEXT,
    "consented_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "reviewed_at" TIMESTAMP(3),
    "reviewer_id" INTEGER,
    "decision_reason" TEXT,
    "retain_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "surveyor_applications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "surveyor_applications_status_check" CHECK ("status" IN ('draft','submitted','under_review','changes_requested','approved','rejected','suspended','revoked'))
);

CREATE TABLE "application_documents" (
    "id" SERIAL NOT NULL,
    "seller_application_id" INTEGER,
    "surveyor_application_id" INTEGER,
    "kind" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "original_name" TEXT,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "application_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "application_documents_one_owner_check" CHECK (("seller_application_id" IS NULL) <> ("surveyor_application_id" IS NULL))
);

CREATE TABLE "application_events" (
    "id" SERIAL NOT NULL,
    "seller_application_id" INTEGER,
    "surveyor_application_id" INTEGER,
    "actor_id" INTEGER,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "application_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "application_events_one_owner_check" CHECK (("seller_application_id" IS NULL) <> ("surveyor_application_id" IS NULL))
);

CREATE UNIQUE INDEX "seller_applications_user_id_key" ON "seller_applications"("user_id");
CREATE INDEX "seller_applications_status_submitted_at_idx" ON "seller_applications"("status", "submitted_at");
CREATE UNIQUE INDEX "surveyor_applications_user_id_key" ON "surveyor_applications"("user_id");
CREATE INDEX "surveyor_applications_status_submitted_at_idx" ON "surveyor_applications"("status", "submitted_at");
CREATE UNIQUE INDEX "application_documents_object_key_key" ON "application_documents"("object_key");
CREATE UNIQUE INDEX "application_documents_seller_application_id_kind_key" ON "application_documents"("seller_application_id", "kind");
CREATE UNIQUE INDEX "application_documents_surveyor_application_id_kind_key" ON "application_documents"("surveyor_application_id", "kind");
CREATE INDEX "application_events_seller_application_id_created_at_idx" ON "application_events"("seller_application_id", "created_at");
CREATE INDEX "application_events_surveyor_application_id_created_at_idx" ON "application_events"("surveyor_application_id", "created_at");

ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "surveyor_applications" ADD CONSTRAINT "surveyor_applications_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_seller_application_id_fkey"
    FOREIGN KEY ("seller_application_id") REFERENCES "seller_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_surveyor_application_id_fkey"
    FOREIGN KEY ("surveyor_application_id") REFERENCES "surveyor_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_seller_application_id_fkey"
    FOREIGN KEY ("seller_application_id") REFERENCES "seller_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_surveyor_application_id_fkey"
    FOREIGN KEY ("surveyor_application_id") REFERENCES "surveyor_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
