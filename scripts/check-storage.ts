// Proves image and document storage works end to end with the real settings:  npm run storage:check
// Uploads a tiny test picture (public) and a tiny test document (private), reads each back, then deletes both.
// Needs CLOUDINARY_URL in the environment or .env. Prints PASS/FAIL per step with the reason; never prints the secret.
import "dotenv/config";
import { CloudinaryObjectStore, cloudinaryConfigFrom, cloudinaryProblem } from "../src/cloudinary";

const env = process.env as Record<string, string | undefined>;
const problem = cloudinaryProblem(env), config = cloudinaryConfigFrom(env);
if (problem || !config) { console.error("FAIL  " + (problem || "CLOUDINARY_URL is not set")); process.exit(1); }
const store = new CloudinaryObjectStore(config);
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64"));
let failed = false;
const step = async (label: string, run: () => Promise<unknown>) => {
  try { await run(); console.log("PASS  " + label); } catch (error) { failed = true; console.error(`FAIL  ${label}: ${(error as Error).message}`); }
};
const stamp = Date.now();
const check = await store.verify();
console.log((check.ok ? "PASS  " : "FAIL  ") + "credentials: " + check.detail);
if (!check.ok) process.exit(1);
for (const [label, key] of [["public picture", `public/storage-check-${stamp}.png`], ["private document", `private/storage-check-${stamp}.png`]] as const) {
  await step(`${label}: upload`, () => store.put(key, PNG, { httpMetadata: { contentType: "image/png" } }));
  await step(`${label}: read back`, async () => {
    const got = await store.get(key);
    if (!got) throw new Error("uploaded file was not found");
    const bytes = new Uint8Array(await new Response(got.body).arrayBuffer());
    if (bytes.length !== PNG.length) throw new Error(`size mismatch (${bytes.length} vs ${PNG.length})`);
  });
  await step(`${label}: delete`, () => store.delete(key));
}
console.log(failed ? "\nStorage is NOT working. Fix the FAIL lines above." : "\nStorage works: pictures and documents are saved to Cloudinary.");
process.exit(failed ? 1 : 0);
