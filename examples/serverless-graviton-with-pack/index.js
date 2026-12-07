import assert from "node:assert/strict";
import chromium from "@sparticuz/chromium-min";
import { chromium as playwright } from "playwright-core";

export const handler = async () => {
  const browser = await playwright.launch({
    args: chromium.args,
    env: chromium.launchEnv?.(),
    executablePath: await chromium.executablePath(
      "https://github.com/Sparticuz/chromium/releases/download/v158.0.0/chromium-v158.0.0-pack.arm64.tar",
    ),
  });

  try {
    const page = await browser.newPage();
    await page.setContent("<title>ARM64</title>");
    const title = await page.title();
    assert.equal(title, "ARM64");
    return {
      title,
      browserVersion: browser.version(),
      architecture: process.arch,
    };
  } finally {
    await browser.close();
  }
};
