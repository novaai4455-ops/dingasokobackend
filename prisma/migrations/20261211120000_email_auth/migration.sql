ALTER TABLE "users" ALTER COLUMN "phone" DROP NOT NULL;
ALTER TABLE "tickets" ALTER COLUMN "phone" DROP NOT NULL;

CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

CREATE TABLE "email_verifications" (
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "license_no" TEXT,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "resend_after" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("email")
);
