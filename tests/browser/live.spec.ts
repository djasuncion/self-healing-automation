import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./fixtures.ts";

type Reply = { ok: boolean; problem?: string };

/** The live view against a stand-in engine. The real engine and n8n are not involved. */
async function standIn(page: Page) {
  const recorded = await fixture(4, "Change a unit", {
    cause: "unit_changed",
    changes: [{ field: "discount.fraction", value: "$json.unit === 'percent' ? $json.value / 100 : $json.value" }],
  });
  const engine = {
    status: "tested" as string | null,
    uid: "first",
    sent: [] as { path: string; token: string | undefined; body: unknown }[],
    /** What the next action does. */
    act: async (): Promise<Reply> => ({ ok: true }),
  };
  const incident = () =>
    engine.status && {
      id: 1,
      uid: engine.uid,
      status: engine.status,
      evidence: {
        order: { order_id: recorded.ticket.orderId, customer_ref: "C-1", lines: [] },
        message: {},
        execution: { status: "success", total_cents: 1 },
        responses: [],
        writes: [],
      },
      problems: [],
      attempts: [],
      diagnosis: null,
      candidate: null,
      candidateHash: "candidate",
      liveHash: "live",
      changes: recorded.ticket.changes,
      refusedBy: null,
      reason: null,
      approvedBy: engine.status === "approved" ? "person" : null,
    };
  const headers = { "access-control-allow-origin": "http://localhost:4106", "access-control-allow-headers": "content-type, x-session-token" };
  await page.route("http://localhost:4206/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path === "/api/failures") return route.fulfill({ headers, json: [{ label: "Change a unit", order: {} }] });
    if (path === "/api/state") {
      return route.fulfill({ headers, json: { incident: incident(), held: [], breakerOpen: engine.status !== null } });
    }
    engine.sent.push({ path, token: request.headers()["x-session-token"], body: request.postDataJSON() });
    return route.fulfill({ headers, json: await engine.act() });
  });
  await page.goto("/#token=secret");
  await expect(page.getByText("Live on this computer")).toBeVisible();
  return engine;
}

const button = (page: Page, name: string) => page.getByRole("button", { name });
const press = async (page: Page, name: string) => {
  await button(page, name).focus();
  await page.keyboard.press("Enter");
};
const warning = (page: Page) => page.getByText("Rollback not confirmed");

test("approval sends the token, is announced and moves focus to the next action", async ({ page }) => {
  const engine = await standIn(page);
  expect(page.url()).not.toContain("secret");
  engine.act = async () => ((engine.status = "approved"), { ok: true });
  await press(page, "Approve and go live");
  await expect(button(page, "Roll back")).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "Ticket stamp: Approved" })).toBeAttached();
  expect(engine.sent).toEqual([{ path: "/api/approve", token: "secret", body: { candidateHash: "candidate", liveHash: "live" } }]);
});

test("a slow approval that is rolled back leaves focus on what comes next", async ({ page }) => {
  const engine = await standIn(page);
  engine.act = async () => {
    engine.status = "deploying";
    await new Promise((done) => setTimeout(done, 2500));
    engine.status = "rolled_back";
    return { ok: false, problem: "the live check failed, so it was rolled back" };
  };
  await press(page, "Approve and go live");
  await expect(page.getByText("Not confirmed yet")).toBeVisible();
  await expect(button(page, "A person has sorted this out")).toBeFocused();
});

test("a failed rollback stays flagged for that incident only, until it is no longer possible", async ({ page }) => {
  const engine = await standIn(page);
  engine.status = "approved";
  engine.act = async () => ({ ok: false, problem: "rollback could not be confirmed" });
  await button(page, "Roll back").click();
  await expect(warning(page)).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(warning(page)).toBeVisible();
  engine.uid = "second";
  await expect(warning(page)).toHaveCount(0);
  engine.uid = "first";
  await expect(warning(page)).toBeVisible();
  // The engine restores it by itself, for example after a restart.
  engine.status = "rolled_back";
  await expect(warning(page)).toHaveCount(0);
});

test("a reply that arrives later never lands on approval or takes focus from elsewhere", async ({ page }) => {
  const engine = await standIn(page);
  engine.status = null;
  await expect(button(page, "Change a unit")).toBeEnabled();
  engine.act = async () => ((engine.status = "tested"), { ok: true });
  await press(page, "Change a unit");
  await expect(button(page, "Approve and go live")).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(button(page, "Approve and go live")).not.toBeFocused();

  engine.act = async () => ({ ok: false, problem: "busy" });
  await press(page, "Reject");
  await expect(page.getByText("Not done: busy")).toBeVisible();
  await expect(button(page, "Approve and go live")).not.toBeFocused();

  engine.act = async () => {
    await new Promise((done) => setTimeout(done, 1500));
    engine.status = "rejected";
    return { ok: true };
  };
  await button(page, "Reject").click();
  await page.getByRole("heading", { level: 1 }).evaluate((h) => {
    h.tabIndex = -1;
    h.focus();
  });
  await expect(button(page, "A person has sorted this out")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

test("after a person resolves it, focus and the announcement move to the healthy state", async ({ page }) => {
  const engine = await standIn(page);
  engine.status = "needs_person";
  engine.act = async () => ((engine.status = null), { ok: true });
  await press(page, "A person has sorted this out");
  await expect(page.getByText("The workflow is healthy.")).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: "No open ticket" })).toBeAttached();
});

test("a replay file that is missing says so", async ({ page }) => {
  await page.route("**/replays.json", (route) => route.fulfill({ status: 404, body: "[]" }));
  await page.goto("/");
  await expect(page.getByText("could not be loaded")).toBeVisible();
});

test("a replay file that cannot be loaded says so", async ({ page }) => {
  await page.route("**/replays.json", (route) => route.fulfill({ status: 200, body: "not json", contentType: "application/json" }));
  await page.goto("/");
  await expect(page.getByText("could not be loaded")).toBeVisible();
});
