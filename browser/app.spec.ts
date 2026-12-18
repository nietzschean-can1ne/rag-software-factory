import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type FakeGemini, startFakeGemini } from "../test/helpers/fakeGemini.ts";
import { appEnv, freePort, startApp } from "../test/helpers/run.ts";
import { osName, screenshotDir } from "./paths.ts";

// Real Gemini when GEMINI_API_KEY is set (CI with the repository secret, or a student's .env-less shell);
// otherwise the fake Gemini from the Vitest suite. The key is only ever passed to the app process.
const realKey = process.env.GEMINI_API_KEY?.trim() || undefined;
const mode = realKey ? "real Gemini" : "fake Gemini";

/** Shows which Gemini produced the page, so nobody mistakes a fake run for a real one. */
async function stamp(page: Page, file: string): Promise<void> {
  await page.locator("body").evaluate((body, label) => {
    body.ownerDocument.getElementById("mode-banner")?.remove();
    const banner = body.ownerDocument.createElement("div");
    banner.id = "mode-banner";
    banner.textContent = label;
    banner.style.cssText =
      "position:fixed;top:0;right:0;padding:.3rem .6rem;font:bold 12px system-ui;background:#222;color:#fff";
    body.appendChild(banner);
  }, `${mode} | ${osName}`);
  await page.screenshot({ path: file });
}

test("a customer asks the bakery assistant a question", async ({ page }) => {
  const dir = screenshotDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mode.txt"), `${mode}\n`);

  const tmp = mkdtempSync(join(tmpdir(), "bakery-browser-"));
  let fake: FakeGemini | undefined;
  let child: Awaited<ReturnType<typeof startApp>>["child"] | undefined;
  try {
    const env = appEnv({
      LLM_PROVIDER: "gemini",
      DB_PATH: join(tmp, "db"),
      PORT: String(await freePort()),
      NO_OPEN: "1",
    });
    if (realKey) {
      env.GEMINI_API_KEY = realKey;
    } else {
      fake = await startFakeGemini();
      env.GEMINI_API_KEY = "fake-key-for-tests";
      env.GEMINI_BASE_URL = fake.url;
    }
    // start.ts ingests the bakery documents first (real or fake embeddings), then serves the page.
    const app = await startApp(env);
    child = app.child;

    await page.goto(app.url);
    await expect(page.getByRole("heading", { name: /Moonbeam Bakery Assistant/ })).toBeVisible();
    await stamp(page, join(dir, "01-page-loaded.png"));

    await page.getByLabel("Your question").fill("How much is a Comet Croissant?");
    await stamp(page, join(dir, "02-question-typed.png"));

    await page.getByRole("button", { name: "Ask" }).click();
    const answer = page.locator(".msg.bot:not(.error)").filter({ hasNotText: "Thinking" });
    await expect(answer).toBeVisible({ timeout: 90_000 });
    const text = await answer.innerText();
    expect(text.trim().length).toBeGreaterThan(0);
    // Loose checks only: retrieval cites the menu with clickable passage links, and (real Gemini) states the price.
    expect(text).toContain("menu.md");
    const sourceLinks = answer.locator('.sources a[href^="/api/passage?id="][target="_blank"]');
    expect(await sourceLinks.count()).toBeGreaterThan(0);
    await expect(sourceLinks.first()).toHaveAttribute("rel", "noopener noreferrer");
    if (realKey) expect(text).toMatch(/4\.50/);
    await stamp(page, join(dir, "03-answer-shown.png"));
  } finally {
    child?.kill();
    await fake?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
