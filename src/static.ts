import { readFile } from "node:fs/promises";
import path from "node:path";
import type { StaticProvider } from "./site";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".json": "application/json", ".webmanifest": "application/manifest+json",
};

/** Read-only file provider rooted at one directory. Only listed extensions are served and paths cannot leave the root. */
export function staticFrom(root: string): StaticProvider {
  const base = path.resolve(root);
  return async (relative) => {
    const type = TYPES[path.extname(relative).toLowerCase()];
    if (!type || relative.includes("\0")) return null;
    const full = path.resolve(base, relative);
    if (!full.startsWith(base + path.sep)) return null;
    try { return { body: new Uint8Array(await readFile(full)), type }; }
    catch { return null; }
  };
}
