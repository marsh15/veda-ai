import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const onePixelPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6AAAAAElFTkSuQmCC",
  "base64",
);

const pageImage = { name: "page.png", mimeType: "image/png", buffer: onePixelPng };

function onePagePdf() {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) { offsets.push(Buffer.byteLength(pdf)); pdf += object; }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

const pagePdf = { name: "assessment.pdf", mimeType: "application/pdf", buffer: onePagePdf() };

async function uploadBothDocuments(page: Page) {
  const inputs = page.locator("input[type=file]");
  await inputs.nth(0).setInputFiles(pageImage);
  await inputs.nth(1).setInputFiles(pageImage);
}

async function uploadBothPdfs(page: Page) {
  const inputs = page.locator("input[type=file]");
  await inputs.nth(0).setInputFiles(pagePdf);
  await inputs.nth(1).setInputFiles(pagePdf);
}

test("prepares PDF uploads with the bundled PDF worker", async ({ page }) => {
  await page.goto("/");
  await uploadBothPdfs(page);
  await page.getByRole("button", { name: "Prepare & map documents" }).click();

  await expect(page.getByRole("button", { name: /Q\.1 State Newton's second law of motion/ })).toBeVisible({ timeout: 15_000 });
});

test("keeps the mapping workspace usable when grading is unavailable", async ({ page }) => {
  await page.route("**/api/grade", (route) => route.abort());
  await page.goto("/");
  await uploadBothDocuments(page);
  await page.getByRole("button", { name: "Prepare & map documents" }).click();

  await expect(page.getByRole("button", { name: /Q\.1 State Newton's second law of motion/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("status").filter({ hasText: "Mapping is ready, but AI-estimated feedback is temporarily unavailable." })).toBeVisible({ timeout: 15_000 });
});

test("preserves a failed question page for retry", async ({ page }) => {
  let analyzeCalls = 0;
  await page.route("**/api/analyze-page", async (route) => {
    analyzeCalls += 1;
    if (analyzeCalls === 1) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto("/");
  await uploadBothDocuments(page);
  await page.getByRole("button", { name: "Prepare & map documents" }).click();

  const retry = page.getByRole("button", { name: "Retry question page 1" });
  await expect(retry).toBeVisible({ timeout: 15_000 });
  await retry.click();
  await expect(page.getByRole("button", { name: /Q\.1 State Newton's second law of motion/ })).toBeVisible({ timeout: 15_000 });
});

test("cancels an in-progress upload without leaving stale results", async ({ page }) => {
  await page.route("**/api/analyze-page", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await page.goto("/");
  await uploadBothDocuments(page);
  await page.getByRole("button", { name: "Prepare & map documents" }).click();

  await expect(page.getByRole("button", { name: "Cancel processing" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Cancel processing" }).click();
  await expect(page.getByRole("heading", { name: "Turn a stack of answers into a reviewable conversation." })).toBeVisible();
  await page.waitForTimeout(1_200);
  await expect(page.getByRole("heading", { name: "Turn a stack of answers into a reviewable conversation." })).toBeVisible();
});
