import { expect, test } from "@playwright/test";

test("links the upload screen to clear workflow and privacy information", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "The compact mobile header intentionally omits anchor navigation.");
  await page.goto("/");

  await page.getByRole("link", { name: "How it works" }).click();
  await expect(page).toHaveURL(/#how-it-works$/);
  await expect(page.getByRole("heading", { name: "From a stack of pages to a teacher’s decision." })).toBeVisible();

  await page.getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(/#privacy$/);
  await expect(page.getByRole("heading", { name: "Clear about what stays, what is processed, and what needs review." })).toBeVisible();
  await expect(page.getByText("Prepared, compressed page images are sent to the configured OpenAI service for extraction and provisional feedback.")).toBeVisible();
});
