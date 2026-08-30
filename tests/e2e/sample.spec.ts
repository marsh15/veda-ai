import { expect, test } from "@playwright/test";

test("maps, remaps, and clears answers in the local sample", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Explore precomputed sample" }).click();
  await expect(page.getByText("Precomputed sample")).toBeVisible();
  await expect(page.getByRole("button", { name: /Q\.12 Define acceleration/ })).toContainText("Unanswered");

  await page.getByRole("button", { name: /Q\.13 Draw a labelled ray diagram/ }).click();
  if (testInfo.project.name === "mobile") {
    await expect(page.getByRole("tab", { name: "Answer sheet" })).toHaveAttribute("aria-selected", "true");
  }
  await expect(page.getByRole("region", { name: "Answer page viewer" })).toContainText("Page 2 of 3");

  if (testInfo.project.name === "mobile") {
    await page.getByRole("tab", { name: "Questions" }).click();
    await expect(page.getByRole("tab", { name: "Questions" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: /Q\.13 Draw a labelled ray diagram/ })).toBeVisible();
    return;
  }

  const mappingSelect = page.getByRole("combobox", { name: "Assign an extracted answer" });
  await expect(mappingSelect).toHaveValue("00000000-0000-4000-8000-000000000104");
  await mappingSelect.selectOption({ label: "Q.99" });
  await expect(mappingSelect).toHaveValue("00000000-0000-4000-8000-000000000107");
  await expect(page.locator("[aria-label='Selected question details']").getByText("Mapped answer", { exact: true }).locator(".."))
    .toContainText("Q.99");
  await expect(page.getByRole("region", { name: "Answer page viewer" })).toContainText("Page 3 of 3");

  await page.getByRole("button", { name: "Clear mapping" }).click();
  await expect(mappingSelect).toHaveValue("");
  await expect(page.getByRole("button", { name: /Q\.13 Draw a labelled ray diagram/ })).toContainText("Unanswered");
});

test("resizes desktop panes with the keyboard", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "Splitters are intentionally hidden in the single-pane mobile layout.");
  await page.goto("/");
  await page.getByRole("button", { name: "Explore precomputed sample" }).click();

  const splitter = page.getByRole("separator", { name: "Resize question list pane" });
  await splitter.focus();
  await expect(splitter).toHaveAttribute("aria-valuenow", "300");
  await page.keyboard.press("ArrowRight");
  await expect(splitter).toHaveAttribute("aria-valuenow", "320");
});
