/**
 * Our own addition to the Open Factory Spec, not part of it: a small model invents packages (an
 * Express-style `app.post(...)` in a project that uses plain `node:http`). The prompt of a stage
 * that writes files lists the packages in package.json, read in code, and says to use only those.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** One prompt line naming the installed packages, or "" when package.json cannot be read. */
export function installedPackagesLine(cwd: string): string {
  const file = join(cwd, "package.json");
  if (!existsSync(file)) return "";
  try {
    const json = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const names = ["dependencies", "devDependencies"].flatMap((key) => {
      const group = json[key];
      return typeof group === "object" && group !== null ? Object.keys(group) : [];
    });
    if (names.length === 0) return "";
    return `- Installed packages: ${names.sort().join(", ")}. Use only these packages and Node built-ins (node:...); do not import anything else.`;
  } catch {
    return "";
  }
}
