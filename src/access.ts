// Seller and surveyor access rules. Pure functions only: no I/O, so they are easy to test.
//
// The one rule everything else follows: permission to act as a seller or surveyor comes from an
// application row with status "approved" (reviewed by an admin), never from a registration payload,
// a URL, a stored workspace preference or the legacy `users.role` value alone.

export type Kind = "seller" | "surveyor";
export const KINDS: readonly Kind[] = ["seller", "surveyor"];

export const STATUSES = [
  "draft", "submitted", "under_review", "changes_requested", "approved", "rejected", "suspended", "revoked",
] as const;
export type AppStatus = (typeof STATUSES)[number];

export type Action =
  | "submit" | "start_review" | "request_changes" | "approve" | "reject" | "suspend" | "reinstate" | "revoke";

type Transition = { from: readonly AppStatus[]; to: AppStatus; needsReason: boolean };

// Reviewer decisions. "submit" belongs to the applicant; everything else is admin-only.
export const TRANSITIONS: Record<Action, Transition> = {
  submit: { from: ["draft", "changes_requested"], to: "submitted", needsReason: false },
  start_review: { from: ["submitted"], to: "under_review", needsReason: false },
  request_changes: { from: ["submitted", "under_review"], to: "changes_requested", needsReason: true },
  approve: { from: ["submitted", "under_review"], to: "approved", needsReason: false },
  reject: { from: ["submitted", "under_review"], to: "rejected", needsReason: true },
  suspend: { from: ["approved"], to: "suspended", needsReason: true },
  reinstate: { from: ["suspended"], to: "approved", needsReason: true },
  revoke: { from: ["approved", "suspended"], to: "revoked", needsReason: true },
};
export const REVIEWER_ACTIONS = Object.keys(TRANSITIONS).filter((a) => a !== "submit") as Action[];

/** Statuses in which the applicant may change their own answers and evidence. */
export const APPLICANT_EDITABLE: readonly AppStatus[] = ["draft", "changes_requested", "rejected"];
/** Statuses that count as an open application waiting on the applicant or reviewer. */
export const OPEN_STATUSES: readonly AppStatus[] = ["draft", "submitted", "under_review", "changes_requested"];
export const QUEUE_STATUSES: readonly AppStatus[] = ["submitted", "under_review"];

export function canTransition(action: Action, from: string): boolean {
  return (TRANSITIONS[action].from as readonly string[]).includes(from);
}

/**
 * Policy for accounts that were sellers/surveyors before onboarding existed ("legacy").
 *   grace   - legacy accounts keep every tool they had, while they apply. Default for rollout.
 *   enforce - legacy accounts keep access to existing records and obligations only; creating listings,
 *             public surveyor profile/directory and new jobs need an approved application.
 */
export type LegacyPolicy = "grace" | "enforce";
export const legacyPolicy = (value: string | undefined): LegacyPolicy => (value === "enforce" ? "enforce" : "grace");

export type Access = {
  status: AppStatus | "not_started";
  /** How this account holds the capability. */
  level: "approved" | "legacy" | "blocked" | "none";
  /** Start new restricted work: create listings and upload listing evidence, edit a public surveyor profile, appear in the directory. */
  canOperate: boolean;
  /** Work with existing records and obligations: own listings, enquiries, existing jobs, existing fees. */
  canManage: boolean;
};

export function computeAccess(
  kind: Kind, role: string, status: string | null | undefined, policy: LegacyPolicy,
): Access {
  const st = (status && (STATUSES as readonly string[]).includes(status) ? status : "not_started") as Access["status"];
  if (role === "admin") return { status: st, level: "none", canOperate: false, canManage: false };
  if (st === "approved") return { status: st, level: "approved", canOperate: true, canManage: true };
  if (st === "suspended" || st === "revoked") return { status: st, level: "blocked", canOperate: false, canManage: false };
  // Accounts created before onboarding: role was set at signup, and was never identity-reviewed.
  if (role === kind) return { status: st, level: "legacy", canOperate: policy === "grace", canManage: true };
  return { status: st, level: "none", canOperate: false, canManage: false };
}

/** Message shown when a restricted API is refused, by application status. */
export function deniedMessage(kind: Kind, access: Access): string {
  const noun = kind === "seller" ? "seller" : "broker";
  switch (access.status) {
    case "draft": return `Finish and submit your ${noun} application to use this.`;
    case "submitted": case "under_review": return `Your ${noun} application is being reviewed. This unlocks when it is approved.`;
    case "changes_requested": return `Your ${noun} application needs changes before it can be approved.`;
    case "rejected": return `Your ${noun} application was not approved. Open it to see why and update it.`;
    case "suspended": return `Your ${noun} access is suspended. Contact support.`;
    case "revoked": return `Your ${noun} access was removed. Contact support.`;
    default:
      return access.level === "legacy"
        ? `Apply as a ${noun} to continue using this.`
        : `Apply to become a ${noun} to use this.`;
  }
}

// ---- Evidence files ---------------------------------------------------------------------------

export const DOC_KINDS: Record<Kind, readonly string[]> = {
  seller: ["gov_id"],
  surveyor: ["gov_id", "licence_evidence"],
};
export const DOC_TYPES: Record<string, string> = {
  "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png",
};
export const MAX_DOC_BYTES = 8 * 1024 * 1024;
export const ID_TYPES = ["national_id", "passport", "alien_id"] as const;
export const CONSENT_VERSION = "2026-12";

/** True when the first bytes match the declared type. Extension and Content-Type alone are never trusted. */
export function signatureMatches(type: string, bytes: Uint8Array): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (type === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === "image/png") return bytes.slice(0, 8).join(",") === "137,80,78,71,13,10,26,10";
  if (type === "application/pdf") return ascii(0, 5) === "%PDF-";
  return false;
}

// ---- Application answers ----------------------------------------------------------------------

export type Answers = { legal_name: string; contact_phone: string | null; id_type: string; license_no?: string };

/** Lists what is still missing before an application can be submitted. Empty means complete. */
export function missingForSubmit(
  kind: Kind,
  app: { legal_name?: string | null; contact_phone?: string | null; id_type?: string | null; license_no?: string | null; consented_at?: Date | null },
  docKinds: string[],
): { field: string; message: string }[] {
  const missing: { field: string; message: string }[] = [];
  if (!app.legal_name || app.legal_name.trim().length < 5) missing.push({ field: "legal_name", message: "Enter your full legal name as it appears on your ID." });
  if (!app.contact_phone) missing.push({ field: "contact_phone", message: "Enter a Kenyan phone number we can reach you on." });
  if (!app.id_type || !(ID_TYPES as readonly string[]).includes(app.id_type)) missing.push({ field: "id_type", message: "Choose the type of ID you are uploading." });
  if (kind === "surveyor" && (!app.license_no || app.license_no.trim().length < 3)) missing.push({ field: "license_no", message: "Enter your licence or registration number." });
  for (const needed of DOC_KINDS[kind]) {
    if (!docKinds.includes(needed))
      missing.push({ field: needed, message: needed === "gov_id" ? "Upload a clear photo or PDF of your ID." : "Upload evidence of your licence or business registration." });
  }
  if (!app.consented_at) missing.push({ field: "consent", message: "Please confirm that you have read how we use your documents." });
  return missing;
}
