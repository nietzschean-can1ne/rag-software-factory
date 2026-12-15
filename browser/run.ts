// What `npm test` runs after the fast Vitest suite: the browser test, then a gallery page of its screenshots.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { openBrowser } from "../src/open-browser.ts";
import { projectRoot } from "../test/helpers/run.ts";
import { osName, runFolder } from "./paths.ts";

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** One row per step, one column per operating system that has screenshots in this run folder. */
function galleryHtml(folder: string): string {
  const systems = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const steps = [
    ...new Set(
      systems.flatMap((os) => readdirSync(join(folder, os)).filter((f) => f.endsWith(".png"))),
    ),
  ].sort();
  const mode = (os: string) => {
    const file = join(folder, os, "mode.txt");
    return existsSync(file) ? readFileSync(file, "utf8").trim() : "unknown";
  };
  const head = systems
    .map((os) => `<th>${escapeHtml(os)}<br>${escapeHtml(mode(os))}</th>`)
    .join("");
  const rows = steps
    .map((step) => {
      const cells = systems
        .map((os) => {
          const src = `${encodeURIComponent(os)}/${encodeURIComponent(step)}`;
          return existsSync(join(folder, os, step))
            ? `<td><a href="${src}"><img src="${src}" width="420"></a></td>`
            : "<td>not available</td>";
        })
        .join("");
      return `<tr><th>${escapeHtml(step.replace(/\.png$/, ""))}</th>${cells}</tr>`;
    })
    .join("\n");
  return `<!doctype html>
<meta charset="utf-8">
<title>Browser screenshots</title>
<style>body{font-family:system-ui,sans-serif;margin:1.5rem}td,th{padding:.5rem;vertical-align:top;text-align:left}img{border:1px solid #ccc}</style>
<h1>Browser screenshots</h1>
<p>${escapeHtml(folder.split(/[\\/]/).pop() ?? "")}</p>
<table><tr><th>Step</th>${head}</tr>
${rows}
</table>
`;
}

if (!existsSync(chromium.executablePath())) {
  console.error("Playwright's Chromium browser is not installed. Install it once with:");
  console.error("  npx playwright install chromium");
  process.exit(1);
}

const test = spawnSync("npx", ["playwright", "test"], {
  cwd: projectRoot,
  stdio: "inherit",
  shell: true,
});

const folder = runFolder();
if (existsSync(join(folder, osName)) && !process.env.SCREENSHOT_DIR) {
  const page = join(folder, "index.html");
  writeFileSync(page, galleryHtml(folder));
  const link = pathToFileURL(page).href;
  console.log(`\nScreenshot gallery: ${page}\n                    ${link}`);
  if (!process.env.CI && !process.env.NO_OPEN) openBrowser(link);
}
process.exit(test.status ?? 1);
