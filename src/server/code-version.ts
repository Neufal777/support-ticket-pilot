import fs from "node:fs";
import path from "node:path";

/**
 * A fingerprint of the dashboard's source: the newest mtime under src/. It changes with every edit, so an open tab
 * can tell that it is running code older than the server (a hot update that never reached it) and reload.
 */
let cached: { at: number; value: string } | undefined;

export function codeVersion(): string {
  if (cached && Date.now() - cached.at < 10_000) return cached.value;
  let newest = 0;
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|css)$/.test(e.name)) newest = Math.max(newest, fs.statSync(p).mtimeMs);
    }
  };
  try {
    walk(path.join(process.cwd(), "src"));
  } catch {
    /* keep the last value */
  }
  cached = { at: Date.now(), value: String(Math.round(newest)) };
  return cached.value;
}
