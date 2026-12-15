import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { projectRoot } from "../test/helpers/run.ts";

const osNames: Record<string, string> = { win32: "windows", darwin: "macos", linux: "ubuntu" };
export const osName = osNames[process.platform] ?? process.platform;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: projectRoot, encoding: "utf8" }).trim();
}

/** screenshots/<branch>-<short commit>: one folder per run, with one sub-folder per operating system. */
export function runFolder(): string {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD").replace(/[^A-Za-z0-9._-]+/g, "-");
  return join(projectRoot, "screenshots", `${branch}-${git("rev-parse", "--short", "HEAD")}`);
}

/** Where the step images go: SCREENSHOT_DIR (CI sets it), else <run folder>/<os>/. */
export function screenshotDir(): string {
  return process.env.SCREENSHOT_DIR ?? join(runFolder(), osName);
}
