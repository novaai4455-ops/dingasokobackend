import "dotenv/config";
import { defineConfig } from "prisma/config";

// Migrations use Neon's DIRECT (non-pooled) connection: the pooled host runs PgBouncer, which does not support the
// session-level locks Prisma Migrate takes. `prisma generate` needs no connection, so a missing URL is tolerated here
// and reported by the commands that actually need it.
export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: { url: process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL || "postgresql://placeholder:placeholder@localhost:5432/placeholder" },
});
