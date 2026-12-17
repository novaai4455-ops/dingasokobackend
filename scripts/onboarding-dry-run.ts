// Read-only migration dry run for the seller/surveyor onboarding change.
// Run it BEFORE applying the migration, against a backup or the production database:
//   DATABASE_URL=... npm run onboarding:dry-run            (human readable)
//   DATABASE_URL=... npm run onboarding:dry-run -- --json  (machine readable)
// It issues SELECT statements only, never prints names, emails or phone numbers (ids only), and
// references only tables that exist before the migration.
export type Query = (sql: string) => Promise<Record<string, unknown>[]>;

const n = (value: unknown) => Number(value ?? 0);
const ids = (rows: Record<string, unknown>[]) => rows.map((r) => n(r.id));

export async function dryRun(query: Query) {
  const one = async (sql: string) => n((await query(sql))[0]?.n);
  const idsOf = async (sql: string) => ids(await query(sql + " ORDER BY id LIMIT 200"));
  const live = `status = 'live' AND expires_at > now()`;
  const result = {
    generatedAt: new Date().toISOString(),
    accounts: {
      total: await one(`SELECT count(*) n FROM users`),
      byRole: Object.fromEntries((await query(`SELECT role, count(*) n FROM users GROUP BY role ORDER BY role`)).map((r) => [String(r.role), n(r.n)])),
      suspended: await one(`SELECT count(*) n FROM users WHERE status <> 'active'`),
    },
    legacySellers: {
      total: await one(`SELECT count(*) n FROM users WHERE role = 'seller'`),
      withLiveListings: await one(`SELECT count(DISTINCT u.id) n FROM users u JOIN listings l ON l.seller_id = u.id WHERE u.role = 'seller' AND l.${live}`),
      withOpenListings: await one(`SELECT count(DISTINCT u.id) n FROM users u JOIN listings l ON l.seller_id = u.id WHERE u.role = 'seller' AND l.status IN ('unpaid','pending')`),
      withNoListings: await one(`SELECT count(*) n FROM users u WHERE u.role = 'seller' AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.seller_id = u.id)`),
      withPendingPayment: await one(`SELECT count(DISTINCT user_id) n FROM payments WHERE kind = 'listing' AND status = 'pending' AND user_id IN (SELECT id FROM users WHERE role = 'seller')`),
    },
    legacySurveyors: {
      total: await one(`SELECT count(*) n FROM users WHERE role = 'surveyor'`),
      withProfile: await one(`SELECT count(*) n FROM users u JOIN surveyors s ON s.user_id = u.id WHERE u.role = 'surveyor'`),
      verifiedByOldCheck: await one(`SELECT count(*) n FROM surveyors s JOIN users u ON u.id = s.user_id WHERE u.role = 'surveyor' AND s.verified`),
      verifiedAndSubscribed: await one(`SELECT count(*) n FROM surveyors s JOIN users u ON u.id = s.user_id WHERE u.role = 'surveyor' AND s.verified AND s.sub_until > now()`),
      verifiedSubscriptionExpired: await one(`SELECT count(*) n FROM surveyors s JOIN users u ON u.id = s.user_id WHERE u.role = 'surveyor' AND s.verified AND (s.sub_until IS NULL OR s.sub_until <= now())`),
      notVerified: await one(`SELECT count(*) n FROM surveyors s JOIN users u ON u.id = s.user_id WHERE u.role = 'surveyor' AND NOT s.verified`),
      openJobRequests: await one(`SELECT count(*) n FROM survey_requests WHERE status IN ('pending','accepted')`),
    },
    pendingSignups: {
      verificationRowsAskingForPrivilegedRole: await one(`SELECT count(*) n FROM email_verifications WHERE role <> 'buyer'`),
    },
    // What each LEGACY_ACCESS policy would do to existing accounts. No application rows are created by the migration.
    policyImpact: {
      grace: { accountsThatLoseAnyTool: 0, note: "Legacy sellers and surveyors keep every tool until they apply and are decided on." },
      enforce: {
        sellersLosingNewListings: await one(`SELECT count(*) n FROM users WHERE role = 'seller'`),
        surveyorsLeavingDirectory: await one(`SELECT count(*) n FROM surveyors s JOIN users u ON u.id = s.user_id WHERE u.role = 'surveyor' AND s.verified AND s.sub_until > now()`),
        surveyorsLosingProfileEdits: await one(`SELECT count(*) n FROM users WHERE role = 'surveyor'`),
      },
    },
    // Accounts that need a human decision. Ids only.
    exceptions: {
      cannotApplyNoEmail: await idsOf(`SELECT id FROM users WHERE role IN ('seller','surveyor') AND email IS NULL`),
      surveyorRoleWithoutProfile: await idsOf(`SELECT u.id FROM users u WHERE u.role = 'surveyor' AND NOT EXISTS (SELECT 1 FROM surveyors s WHERE s.user_id = u.id)`),
      profileOnNonSurveyorAccount: await idsOf(`SELECT s.user_id id FROM surveyors s JOIN users u ON u.id = s.user_id WHERE u.role <> 'surveyor'`),
      duplicateLicenceNumbers: await idsOf(`SELECT s.user_id id FROM surveyors s WHERE lower(trim(s.license_no)) IN (SELECT lower(trim(license_no)) FROM surveyors GROUP BY 1 HAVING count(*) > 1)`),
      verifiedWithShortLicence: await idsOf(`SELECT user_id id FROM surveyors WHERE verified AND length(trim(license_no)) < 3`),
      inactiveAccountsWithLiveListings: await idsOf(`SELECT DISTINCT u.id FROM users u JOIN listings l ON l.seller_id = u.id WHERE u.status <> 'active' AND l.${live}`),
      unknownRoles: await idsOf(`SELECT id FROM users WHERE role NOT IN ('buyer','seller','surveyor','admin')`),
    },
  };
  return result;
}

export function format(report: Awaited<ReturnType<typeof dryRun>>) {
  const lines: string[] = [`Onboarding migration dry run (${report.generatedAt})`, ""];
  const section = (title: string, obj: Record<string, unknown>) => {
    lines.push(title);
    for (const [key, value] of Object.entries(obj)) lines.push(`  ${key.padEnd(42)} ${typeof value === "object" ? JSON.stringify(value) : value}`);
    lines.push("");
  };
  section("Accounts", report.accounts as any); section("Legacy sellers", report.legacySellers); section("Legacy surveyors", report.legacySurveyors);
  section("Pending signups", report.pendingSignups); section("Impact if LEGACY_ACCESS=enforce", report.policyImpact.enforce);
  lines.push("Exceptions (account ids needing a decision)");
  for (const [key, value] of Object.entries(report.exceptions)) lines.push(`  ${key.padEnd(42)} ${value.length}${value.length ? "  ids: " + value.join(", ") : ""}`);
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { config } = await import("dotenv");
  config({ override: true });
  const { createDb } = await import("../src/runtime");
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL (use a backup or read-only credential where possible).");
  const prisma = createDb(process.env.DATABASE_URL!, { max: 2 }).prisma;
  try {
    const report = await dryRun((sql) => prisma.$queryRawUnsafe(sql) as Promise<Record<string, unknown>[]>);
    console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : format(report));
  } finally { await prisma.$disconnect(); }
}
