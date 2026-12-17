// Copies the few files the admin workspace shares with the public site, so there is one source of truth.
// Run `npm run sync:shared` after changing frontend/css/style.css or frontend/js/api.js. A test fails if they drift.
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export const PAIRS = [
  ["../../frontend/css/style.css", "../public/shared/css/style.css"],
  ["../../frontend/js/api.js", "../public/shared/js/api.js"],
  ["../../frontend/assets/dingasoko-icon.svg", "../public/shared/assets/dingasoko-icon.svg"],
  ["../../frontend/assets/dingasoko-icon-180.png", "../public/shared/assets/dingasoko-icon-180.png"],
  ["../../frontend/assets/dingasoko-logo-dark.svg", "../public/shared/assets/dingasoko-logo-dark.svg"],
];
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  let drift = 0;
  for (const [from, to] of PAIRS) {
    const a = path.resolve(here, from), b = path.resolve(here, to);
    if (check) { if (!readFileSync(a).equals(readFileSync(b))) { console.error("out of date:", to); drift++; } }
    else copyFileSync(a, b);
  }
  if (check && drift) process.exit(1);
}
