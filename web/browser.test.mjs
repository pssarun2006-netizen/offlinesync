import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

test("replay, compare, download and re-import a fixture", async () => {
  const browser = await chromium.launch({
    channel: "chrome",
    executablePath: process.env.BROWSER_EXECUTABLE,
    headless: true,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.env.LAB_URL || "http://127.0.0.1:8080");
    await page.getByText("Single-admission rule broken").waitFor();
    await page.getByRole("button", { name: "Next event" }).click();
    await page.getByRole("button", { name: "Jump to event" }).click();
    assert.equal(await page.getByRole("slider").inputValue(), "3");
    await page.locator("button.play").click();
    await page.waitForFunction(
      () => Number(document.querySelector("input[type=range]").value) > 3,
    );
    await page.getByRole("button", { name: /Pause/ }).click();

    await page.getByRole("button", { name: "Compare", exact: true }).click();
    await page.locator(".comparison tbody tr").nth(2).waitFor();
    assert.deepEqual(
      await page.locator(".comparison tbody th").allTextContents(),
      ["Local approval", "Online approval", "Fixed ownership"],
    );
    await page.getByRole("button", { name: "Replay", exact: true }).click();
    const [fixture] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: /Fixture/ }).click(),
    ]);
    await page.locator("input[type=file]").setInputFiles(await fixture.path());
    await page.getByRole("button", { name: /Imported fixture/ }).waitFor();
    await page.getByText("Single-admission rule broken").waitFor();
    await page.getByRole("button", { name: /Lost acknowledgement/ }).click();
    await page.locator(".status.pass").waitFor();
    await page.getByLabel("Admission policy").selectOption("online");
    await page.locator(".status.pass").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
