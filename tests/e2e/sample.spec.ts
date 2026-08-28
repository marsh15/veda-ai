import { expect, test } from "@playwright/test";

test("opens the local sample and maps its labelled answers", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Explore precomputed sample" }).click();
  await expect(page.getByText("Precomputed sample")).toBeVisible();
  await expect(page.getByRole("button", { name: /Q\.12 Define acceleration/ })).toContainText("Unanswered");

  await page.getByRole("button", { name: /Q\.13 Draw a labelled ray diagram/ }).click();
  if (testInfo.project.name === "mobile") {
    await expect(page.getByRole("tab", { name: "Answer sheet" })).toHaveAttribute("aria-selected", "true");
  }
  await expect(page.getByRole("region", { name: "Answer page viewer" })).toContainText("Page 2 of 3");
});
