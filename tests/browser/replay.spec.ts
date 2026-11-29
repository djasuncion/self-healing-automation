import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./fixtures.ts";

let problems: string[] = [];
test.beforeEach(({ page }) => {
  problems = [];
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(e.message));
});
test.afterEach(() => expect(problems).toEqual([]));

async function open(page: Page) {
  const replays = [
    await fixture(1, "Rename a field", {
      cause: "input_field_renamed",
      changes: [{ field: "normalise.quantity", value: "$json.quantity ?? $json.qty" }],
    }),
    await fixture(4, "Change a unit", {
      cause: "unit_changed",
      changes: [{ field: "discount.fraction", value: "$json.unit === 'percent' ? $json.value / 100 : $json.value" }],
    }),
    await fixture(5, "Refuse access", { cause: "access_refused", refused: true }),
  ];
  await page.route("**/replays.json", (route) => route.fulfill({ json: replays }));
  await page.goto("/");
  await expect(page.getByText("Nothing here is live")).toBeVisible();
}

const step = (page: Page, name: string) => page.getByRole("button", { name }).click();
const toEnd = async (page: Page) => {
  for (const name of ["Run the order", "Show the diagnosis", "Check the repair"]) await step(page, name);
};

test("a repair is tested, then approved", async ({ page }) => {
  await open(page);
  await step(page, "Run the order");
  await expect(page.getByText("Stopped here")).toBeVisible();
  await expect(page.getByText("Orders on hold: 1")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await step(page, "Show the diagnosis");
  await step(page, "Check the repair");
  await expect(page.getByText("Tests: 15 of 15 passed")).toBeVisible();
  await step(page, "Approve (replay)");
  await expect(page.locator(".stamp")).toHaveText("Approved");
  await expect(page.getByText("Orders on hold: 0")).toBeVisible();
});

test("the silent failure shows a green run, the wrong total and a rollback", async ({ page }) => {
  await open(page);
  await page.getByLabel("Change a unit").check();
  await step(page, "Run the order");
  await expect(page.getByText("Green, but wrong")).toBeVisible();
  await expect(page.getByText("n8n reported this run as successful")).toBeVisible();
  await expect(page.getByText(/would have been invoiced -\$/)).toBeVisible();
  await step(page, "Show the diagnosis");
  await step(page, "Check the repair");
  await step(page, "Approve (replay)");
  await step(page, "Roll back (replay)");
  await expect(page.locator(".stamp")).toHaveText("Rolled back");
});

test("a refusal names who refused and offers no approval", async ({ page }) => {
  await open(page);
  await page.getByLabel("Refuse access").check();
  await toEnd(page);
  await expect(page.locator(".stamp")).toHaveText("Needs a person");
  await expect(page.getByText("Refused by the safety rules")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
});

test("Tab and Enter alone go from healthy to rolled back and start again", async ({ page }) => {
  await open(page);
  await page.getByLabel("Change a unit").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  for (const name of ["Run the order", "Show the diagnosis", "Check the repair", "Approve (replay)", "Roll back (replay)", "Start again"]) {
    await expect(page.getByRole("button", { name })).toBeFocused();
    await page.keyboard.press("Enter");
  }
  await expect(page.getByRole("button", { name: "Run the order" })).toBeFocused();
});

test("no sideways scroll at the last stage", async ({ page }) => {
  await open(page);
  await toEnd(page);
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBe(0);
});

test("the shipped page has no fixtures and says nothing is recorded", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("No runs have been recorded yet")).toBeVisible();
});

test("a step that was not recorded is not offered", async ({ page }) => {
  const only = await fixture(1, "Rename a field", {
    cause: "input_field_renamed",
    changes: [{ field: "normalise.quantity", value: "$json.quantity ?? $json.qty" }],
  });
  await page.route("**/replays.json", (route) => route.fulfill({ json: [{ ...only, approved: null }] }));
  await page.goto("/");
  await toEnd(page);
  await expect(page.locator(".stamp")).toHaveText("Tested");
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
});
