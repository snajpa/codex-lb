import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { AuthSessionSchema } from "../src/features/auth/schemas";
import { DashboardProjectionsSchema } from "../src/features/dashboard/schemas";
import { ReportsResponseSchema } from "../src/features/reports/schemas";
import {
  createAccountSummary,
  createDashboardAuthSession,
  createDashboardOverview,
  createDashboardProjections,
  createDashboardSettings,
  createRequestLogEntry,
  createRequestLogFilterOptions,
  createRequestLogsResponse,
  createTelemetryConsent,
} from "../src/test/mocks/factories";

const REQUIRED_API_PATHS = [
  "/api/dashboard-auth/session",
  "/api/dashboard/overview",
  "/api/dashboard/projections",
  "/api/request-logs/options",
  "/api/request-logs",
  "/api/settings/telemetry",
] as const;

async function installMobileContainmentFixtures(page: Page, accounts = [
    createAccountSummary({
      accountId: "acc_primary",
      email: "primary-operator@northstar",
      displayName: "primary-operator@northstar",
      usage: { primaryRemainingPercent: 82, secondaryRemainingPercent: 67 },
    }),
    createAccountSummary({
      accountId: "acc_secondary",
      email: "secondary-operator@northstar",
      displayName: "secondary-operator@northstar",
      usage: { primaryRemainingPercent: 45, secondaryRemainingPercent: 12 },
    }),
  ]): Promise<void> {
  const fixtures: Record<string, unknown> = {
    "/api/dashboard-auth/session": createDashboardAuthSession({ authenticated: true, passwordRequired: true }),
    "/api/dashboard/overview": createDashboardOverview({ accounts }),
    "/api/dashboard/projections": createDashboardProjections(),
    "/api/request-logs/options": createRequestLogFilterOptions({ accountIds: accounts.map((account) => account.accountId) }),
    "/api/request-logs": createRequestLogsResponse([createRequestLogEntry({ accountId: "acc_primary", requestId: "req_mobile_containment" })], 1, false),
    "/api/settings/telemetry": createTelemetryConsent({ state: "enabled", source: "persisted", active: true }),
    "/api/settings": createDashboardSettings(),
    "/api/accounts": { accounts },
  };

  await page.route("**/api/**", async (route) => {
    const payload = fixtures[new URL(route.request().url()).pathname];
    if (payload === undefined) {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "not_found", message: "Not found" } }),
      });
      return;
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(payload) });
  });
}

async function acceptTelemetryConsent(page: Page, consentDialog: Locator): Promise<void> {
  const consentDecision = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/settings/telemetry" && response.request().method() === "PUT",
  );
  await consentDialog.getByRole("button", { name: "Enable telemetry" }).click();
  expect((await consentDecision).ok()).toBe(true);
  await expect(consentDialog).toBeHidden();
}

async function acceptTelemetryConsentIfShown(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  const consentDialog = page.getByRole("dialog", { name: "Anonymous telemetry" });
  if (await consentDialog.isVisible()) {
    await acceptTelemetryConsent(page, consentDialog);
  }
}

async function openLongSettingsPage(page: Page, scrollTop: number): Promise<void> {
  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await acceptTelemetryConsentIfShown(page);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

  const advancedTrigger = page.getByRole("button", { name: "Show advanced settings" });
  await advancedTrigger.click();
  await expect(page.getByRole("heading", { name: "Firewall", exact: true })).toBeVisible();

  await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), scrollTop);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollTop);
}

// `page.setViewportSize` resolves when the resize is dispatched, not when the
// browser has finished reflowing for it. Reading geometry immediately after
// has caught the 1440x900 case mid-reflow, reporting a 1488px document
// scrollWidth that settles back to 1440 a frame later. Hold until the document
// width stops moving, with a frame cap so a page that never settles fails on
// its assertion instead of hanging.
async function resizeViewportAndSettle(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let lastWidth = -1;
        let stableFrames = 0;
        let observedFrames = 0;
        const measure = () => {
          const width = document.documentElement.scrollWidth;
          stableFrames = width === lastWidth ? stableFrames + 1 : 0;
          lastWidth = width;
          observedFrames += 1;
          if (stableFrames >= 3 || observedFrames >= 120) {
            resolve();
            return;
          }
          requestAnimationFrame(measure);
        };
        requestAnimationFrame(measure);
      }),
  );
}

test("the built dashboard accepts real backend responses", async ({ page }) => {
  const apiFailures: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("requestfailed", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) {
      apiFailures.push(`${request.method()} ${path}: ${request.failure()?.errorText ?? "request failed"}`);
    }
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (!path.startsWith("/api/")) {
      return;
    }
    if (!response.ok()) {
      apiFailures.push(`${response.request().method()} ${path}: HTTP ${response.status()}`);
    }
  });

  // Intentionally do not register page.route handlers: every response must
  // come from the uvicorn/FastAPI process started by the smoke harness.
  const requiredResponsesPromise = Promise.all(
    REQUIRED_API_PATHS.map((requiredPath) =>
      page.waitForResponse((response) => new URL(response.url()).pathname === requiredPath),
    ),
  );
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  const requiredResponses = await requiredResponsesPromise;

  for (const response of requiredResponses) {
    expect(response.ok(), `${response.request().method()} ${new URL(response.url()).pathname}`).toBe(true);
  }
  const sessionResponse = requiredResponses[0];
  AuthSessionSchema.parse(await sessionResponse.json());
  const projectionsResponse = requiredResponses.find(
    (response) => new URL(response.url()).pathname === "/api/dashboard/projections",
  );
  if (!projectionsResponse) {
    throw new Error("Dashboard projections response was not captured");
  }
  DashboardProjectionsSchema.parse(await projectionsResponse.json());

  // First run against an empty database resolves telemetry consent as
  // undecided/default, so the informed-consent dialog must appear before
  // anything else. Exercise it as a first-class scenario: verify the exact
  // transmitted envelope is rendered, then keep telemetry enabled to unblock
  // the dashboard underneath.
  const consentDialog = page.getByRole("dialog", { name: "Anonymous telemetry" });
  await expect(consentDialog).toBeVisible();
  await consentDialog.getByRole("button", { name: "View what is sent" }).click();
  await expect(consentDialog.getByText('"instance_id"').first()).toBeVisible();
  await acceptTelemetryConsent(page, consentDialog);

  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(page.getByText("No accounts connected yet", { exact: true })).toBeVisible();
  await expect(page.getByText("No requests yet", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  await page.waitForLoadState("networkidle");
  expect(apiFailures).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("dashboard usage donuts stay within supported viewports", async ({ page }) => {
  const viewportCases = [
    { size: { width: 320, height: 568 }, donutColumns: 1 },
    { size: { width: 390, height: 844 }, donutColumns: 1 },
    { size: { width: 1440, height: 900 }, donutColumns: 2 },
  ] as const;

  await installMobileContainmentFixtures(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(viewportCases[0].size);
  await page.goto("/dashboard", { waitUntil: "networkidle" });

  // Match only the two usage donut headings ("5-Hour Credits" / "Weekly
  // Credits"); the weekly runway card also carries a "Weekly credits pace"
  // h3 now that a null backend pace falls back to the local projection.
  const usageHeadings = page.getByRole("heading", { level: 3 }).filter({ hasText: /Credits$/ });
  await expect(usageHeadings).toHaveCount(2);
  const requestTable = page.getByRole("table").first();
  await expect(requestTable).toBeVisible();

  for (const viewportCase of viewportCases) {
    await resizeViewportAndSettle(page, viewportCase.size);

    const usageMetrics = await usageHeadings.evaluateAll((headings) =>
      headings.map((heading) => {
        const card = heading.parentElement?.parentElement;
        const row = heading.parentElement?.nextElementSibling;
        const chart = row?.querySelector("svg")?.parentElement;
        const legend = row?.querySelector('[data-testid="donut-legend-list"]');
        if (!card || !row || !chart || !legend) {
          throw new Error("Expected the rendered donut card structure");
        }
        const bounds = (element: Element) => {
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, width: box.width };
        };
        return {
          card: bounds(card),
          row: bounds(row),
          chart: bounds(chart),
          legend: bounds(legend),
          gridColumns: getComputedStyle(card.parentElement!).gridTemplateColumns.split(" ").filter(Boolean).length,
        };
      }),
    );
    const documentMetrics = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    const summaryRight = await page
      .getByTestId("dashboard-account-summary-line")
      .evaluate((element) => element.getBoundingClientRect().right);
    const tableMetrics = await requestTable.evaluate((table) => {
      const scroller = table.closest('[data-slot="table-container"]');
      if (!scroller) {
        throw new Error("Expected the request table's local scroller");
      }
      const box = scroller.getBoundingClientRect();
      return {
        tableScrollWidth: table.scrollWidth,
        scrollerClientWidth: scroller.clientWidth,
        scrollerLeft: box.left,
        scrollerRight: box.right,
        overflowX: getComputedStyle(scroller).overflowX,
      };
    });

    expect(documentMetrics.scrollWidth).toBeLessThanOrEqual(documentMetrics.clientWidth);
    expect(summaryRight).toBeLessThanOrEqual(documentMetrics.clientWidth);
    for (const metrics of usageMetrics) {
      expect(metrics.gridColumns).toBe(viewportCase.donutColumns);
      for (const bounds of [metrics.card, metrics.row, metrics.chart, metrics.legend]) {
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(documentMetrics.clientWidth);
      }
    }
    expect(tableMetrics.overflowX).toBe("auto");
    expect(tableMetrics.tableScrollWidth).toBeGreaterThan(tableMetrics.scrollerClientWidth);
    expect(tableMetrics.scrollerLeft).toBeGreaterThanOrEqual(0);
    expect(tableMetrics.scrollerRight).toBeLessThanOrEqual(documentMetrics.clientWidth);
  }
});

test("desktop route navigation resets new pages without overriding query, history, or hash scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongSettingsPage(page, 1400);

  const settingsHeadingTop = await page
    .getByRole("heading", { name: "Settings", exact: true })
    .evaluate((heading) => heading.getBoundingClientRect().top);
  expect(settingsHeadingTop).toBeLessThan(0);

  await page.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const dashboardHeading = page.getByRole("heading", { name: "Dashboard", exact: true });
  await expect(dashboardHeading).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.evaluate(() => {
    document.body.style.minHeight = "3000px";
    window.scrollTo({ top: 700, behavior: "instant" });
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
  await page.getByRole("button", { name: "Request Logs", exact: true }).click();
  const conversationsItem = page.getByRole("menuitemradio", { name: "Conversations", exact: true });
  await expect(conversationsItem).toBeVisible();
  const queryScrollTop = await page.evaluate(() => window.scrollY);
  expect(queryScrollTop).toBeGreaterThan(0);
  await conversationsItem.click();
  await expect(page).toHaveURL(/\/dashboard\?view=conversations$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(queryScrollTop);

  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(queryScrollTop);

  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1400);

  await page.goto("/firewall", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/settings\?advanced=1#firewall$/);
  const firewallHeading = page.getByRole("heading", { name: "Firewall", exact: true });
  await expect(firewallHeading).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test("mobile top-level navigation opens the destination heading at the top", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLongSettingsPage(page, 1400);

  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { name: "Dashboard", exact: true }).click();

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("the API key create dialog stays inside supported viewports", async ({ page }) => {
  const viewportCases = [
    { size: { width: 320, height: 568 }, columns: 1 },
    { size: { width: 390, height: 844 }, columns: 1 },
    { size: { width: 1440, height: 900 }, columns: 2 },
  ] as const;

  await page.goto("/apis", { waitUntil: "networkidle" });

  const consentDialog = page.getByRole("dialog", { name: "Anonymous telemetry" });
  if (await consentDialog.isVisible()) {
    await consentDialog.getByRole("button", { name: "Enable telemetry" }).click();
    await expect(consentDialog).toBeHidden();
  }

  await expect(page.getByRole("heading", { name: "APIs", exact: true })).toBeVisible();
  const openDialogButton = page.getByRole("button", { name: "Create API Key" });
  const dialog = page.getByRole("dialog", { name: "Create API key" });
  const title = dialog.getByRole("heading", { name: "Create API key" });
  const closeButton = dialog.getByRole("button", { name: "Close" });
  const createButton = dialog.getByRole("button", { name: "Create" });

  for (const viewportCase of viewportCases) {
    await page.setViewportSize(viewportCase.size);
    await openDialogButton.click();

    for (const element of [dialog, title, closeButton, createButton]) {
      const box = await element.boundingBox();
      expect(box).not.toBeNull();
      if (!box) {
        throw new Error("Expected dialog element to have a bounding box");
      }
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewportCase.size.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewportCase.size.height);
    }

    const scrollRegion = dialog.getByTestId("api-key-create-scroll-region");
    await expect(scrollRegion).toHaveCount(1);
    const initialScrollState = await scrollRegion.evaluate((element) => ({
      clientHeight: element.clientHeight,
      overflowY: getComputedStyle(element).overflowY,
      scrollHeight: element.scrollHeight,
    }));
    expect(initialScrollState.overflowY).toBe("auto");
    expect(initialScrollState.scrollHeight).toBeGreaterThan(initialScrollState.clientHeight);

    const columnCount = await scrollRegion.locator(":scope > div").evaluate((element) =>
      getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length,
    );
    expect(columnCount).toBe(viewportCase.columns);

    const finalField = dialog.getByRole("spinbutton", { name: "Weekly cost limit ($)" });
    await finalField.scrollIntoViewIfNeeded();
    await expect(finalField).toBeInViewport();
    await expect(title).toBeInViewport();
    await expect(closeButton).toBeInViewport();
    await expect(createButton).toBeInViewport();
    if (viewportCase.columns === 1) {
      expect(await scrollRegion.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  await page.setViewportSize(viewportCases[0].size);
  await openDialogButton.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(8, Math.floor(viewportCases[0].size.height / 2));
  await expect(dialog).toBeHidden();
});


test("an open dialog leaves password-manager suggestions drawn into the page clickable", async ({ page }) => {
  await page.goto("/apis", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "APIs", exact: true })).toBeVisible();
  await acceptTelemetryConsentIfShown(page);

  const openDialogButton = page.getByRole("button", { name: "Create API Key" });
  const dialog = page.getByRole("dialog", { name: "Create API key" });
  await openDialogButton.click();
  await expect(dialog).toBeVisible();

  // Stand-in for the suggestion list a password manager extension (Apple
  // Passwords in Chrome) appends to <body> next to a focused field: outside the
  // dialog content, on top of everything, with no pointer-events of its own.
  await page.evaluate(() => {
    const suggestion = document.createElement("button");
    suggestion.type = "button";
    suggestion.textContent = "Use suggested code";
    suggestion.style.cssText = "position:fixed;top:12px;left:12px;z-index:2147483647";
    suggestion.addEventListener("click", () => {
      suggestion.dataset.chosen = "true";
    });
    document.body.append(suggestion);
  });
  const suggestion = page.getByRole("button", { name: "Use suggested code" });

  // Playwright's actionability check fails here if the click would pass through
  // the suggestion (inheriting `pointer-events: none`) to the overlay below it.
  await suggestion.click();
  await expect(suggestion).toHaveAttribute("data-chosen", "true");
  await expect(dialog).toBeVisible();

  // The overlay still blocks the page and still dismisses the dialog.
  const pressTarget = await page.evaluate(() => document.elementFromPoint(1400, 450)?.getAttribute("data-slot"));
  expect(pressTarget).toBe("dialog-overlay");
  await page.mouse.click(1400, 450);
  await expect(dialog).toBeHidden();
});

test("deactivated account actions stay inside list cells and responsive cards", async ({ page }) => {
  const accounts = [
    createAccountSummary({ accountId: "acc_recover", displayName: "Recovery account", status: "deactivated", availableResetCredits: 1 }),
    createAccountSummary({ accountId: "acc_reauth", displayName: "Reauth account", status: "reauth_required" }),
    createAccountSummary({ accountId: "acc_paused", displayName: "Paused account", status: "paused" }),
  ];
  await installMobileContainmentFixtures(page, accounts);
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await page.getByRole("radio", { name: "View accounts as list" }).click();
  const row = page.getByTestId("account-list-row").filter({ hasText: "Recovery account" });
  await expect(row.getByRole("button", { name: "Resume Recovery account", exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Re-authenticate Recovery account", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume Reauth account", exact: true })).toHaveCount(0);
  const actions = row.locator(":scope > div").last();
  await expect.poll(() => actions.evaluate((el) => {
    const parent = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll("button")).every((button) => {
      const box = button.getBoundingClientRect();
      return box.left >= parent.left - 1 && box.right <= parent.right + 1 && box.top >= parent.top - 1 && box.bottom <= parent.bottom + 1;
    });
  })).toBe(true);
  for (const width of [640, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("radio", { name: "View accounts as cards" }).click();
    const card = page.getByTestId("dashboard-account-cards").locator(":scope > div").filter({ hasText: "Recovery account" });
    await expect(card.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Re-auth", exact: true })).toBeVisible();
    await expect.poll(() => card.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return Array.from(el.querySelectorAll("button")).every((button) => {
        const action = button.getBoundingClientRect();
        return action.left >= box.left - 1 && action.right <= box.right + 1;
      });
    })).toBe(true);
  }
});

test("the model source dialogs stay inside supported viewports", async ({ page }) => {
  const viewportSizes = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ] as const;

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await acceptTelemetryConsentIfShown(page);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Show advanced settings" }).click();
  await expect(page.getByRole("heading", { name: "Model sources", exact: true })).toBeVisible();

  const openDialogButton = page.getByRole("button", { name: "Add source" });
  const dialog = page.getByRole("dialog", { name: "Create model source" });
  const title = dialog.getByRole("heading", { name: "Create model source" });
  const closeButton = dialog.getByRole("button", { name: "Close" });
  const createButton = dialog.getByRole("button", { name: "Create" });

  for (const size of viewportSizes) {
    await page.setViewportSize(size);
    await openDialogButton.click();

    // Enabling Reasoning reveals the effort fields, which is what pushed the
    // form past the viewport: with the capability off the default form still
    // fits on a desktop viewport. The capability checkboxes are Radix buttons
    // with no accessible name, so drive the wrapping label instead. The draft
    // survives closing the dialog, so toggle only when it is actually off.
    const reasoningToggle = dialog.locator("label", { hasText: /^Reasoning$/ });
    const reasoningCheckbox = reasoningToggle.locator('[role="checkbox"]');
    if ((await reasoningCheckbox.getAttribute("data-state")) !== "checked") {
      await reasoningToggle.click();
    }
    await expect(reasoningCheckbox).toHaveAttribute("data-state", "checked");
    await expect(dialog.locator("#model-source-reasoning-efforts")).toBeVisible();

    // The regression this covers: the dialog rendered taller than the viewport
    // with no scroll container, so the submit button was unreachable. These are
    // retrying assertions on purpose — the dialog opens with a zoom/fade
    // animation and the Reasoning toggle relayouts it, so a single
    // boundingBox() read can catch mid-animation geometry.
    for (const element of [dialog, title, closeButton, createButton]) {
      await expect(element).toBeInViewport({ ratio: 1 });
    }

    await expect(dialog).toHaveCSS("overflow-y", "clip");

    const scrollRegion = dialog.getByTestId("model-source-create-scroll-region");
    await expect(scrollRegion).toHaveCount(1);
    await expect(scrollRegion).toHaveCSS("overflow-y", "auto");
    await expect
      .poll(async () =>
        scrollRegion.evaluate((element) => element.scrollHeight - element.clientHeight),
      )
      .toBeGreaterThan(0);

    // The numeric and capability inputs carry no accessible name, so prove
    // reachability through the scroller itself: the end of the content must be
    // scrollable into view.
    const scrolled = await scrollRegion.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return {
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop,
      };
    });
    expect(scrolled.scrollTop).toBeGreaterThan(0);
    expect(scrolled.scrollTop + scrolled.clientHeight).toBeGreaterThanOrEqual(
      scrolled.scrollHeight - 1,
    );

    // Scrolling the body must not carry the header or footer out of view.
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(closeButton).toBeInViewport({ ratio: 1 });
    await expect(createButton).toBeInViewport({ ratio: 1 });

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("the model source edit dialog keeps Save visible in compact viewports", async ({ page, request }) => {
  const created = await request.post("/api/model-sources/", {
    data: {
      name: "Viewport regression source",
      baseUrl: "http://127.0.0.1:9/v1",
      models: [{
        model: "viewport-regression-model",
        rawMetadataJson: JSON.stringify({ supports_reasoning: true, reasoning_efforts: ["low", "high"] }),
      }],
    },
  });
  expect(created.ok()).toBe(true);
  const source = await created.json() as { id: string };
  try {
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await acceptTelemetryConsentIfShown(page);
    await page.getByRole("button", { name: "Show advanced settings" }).click();
    for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await page.getByRole("button", { name: "Edit Viewport regression source model source", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Edit model source" });
      const save = dialog.getByRole("button", { name: "Save", exact: true });
      const title = dialog.getByRole("heading", { name: "Edit model source" });
      const close = dialog.getByRole("button", { name: "Close" });
      await expect(dialog).toHaveCSS("overflow-y", "clip");
      const scroll = dialog.getByTestId("model-source-edit-scroll-region");
      await expect(scroll).toHaveCount(1);
      await expect(scroll).toHaveCSS("overflow-y", "auto");
      for (const control of [dialog, title, close, save]) await expect(control).toBeInViewport({ ratio: 1 });
      // Assert rendered spacing, so a missing utility fails this browser path.
      await expect.poll(() => scroll.evaluate((el) => {
        const first = el.children[0].getBoundingClientRect();
        const second = el.children[1].getBoundingClientRect();
        return second.top - first.bottom;
      })).toBeGreaterThanOrEqual(15);
      await expect.poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
      await scroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect.poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
      for (const control of [title, close, save]) await expect(control).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  } finally {
    expect((await request.delete(`/api/model-sources/${source.id}`)).ok()).toBe(true);
  }
});


test("accounting dashboard retains upstream credit runway and every account row", async ({ page }) => {
  // The harness owns this fresh localhost-only database; never seed production.
  execFileSync("python3", [path.resolve("browser-smoke/seed_accounting.py")], { cwd: path.resolve(".."), env: process.env });
  await page.addInitScript(() => localStorage.setItem("codex-lb-dashboard-account-view-mode", "list"));
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByTestId("quota-percentage-runway")).toHaveCount(0);
  await expect(page.getByTestId("api-spend-projection")).toHaveCount(0);
  await expect(page.getByTestId("weekly-runway-verdict")).toBeVisible();
  await expect(page.getByText(/Account burn projection/)).toBeVisible();
  await expect(page.getByText(/Active Conversations/)).toHaveCount(0);
  await expect(page.getByTestId("account-list-row")).toHaveCount(12);
  const body = page.getByTestId("dashboard-account-list").locator(":scope > div");
  const geometry = await body.evaluate((element) => ({ maxHeight: getComputedStyle(element).maxHeight, client: element.clientHeight, scroll: element.scrollHeight }));
  expect(geometry.maxHeight).toBe("none");
  expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
  const directory = process.env.DASHBOARD_SCREENSHOT_OUTPUT_DIR;
  if (directory) {
    await page.screenshot({ path: path.join(directory, "dashboard-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(directory, "dashboard-mobile.png"), fullPage: true });
  }
  expect(failures).toEqual([]);
});


test("weekly pace switches all averaging windows against the real backend", async ({ page }) => {
  execFileSync("python3", [path.resolve("browser-smoke/seed_accounting.py")], { cwd: path.resolve(".."), env: process.env });
  const initialProjection = page.waitForResponse(response => new URL(response.url()).pathname === "/api/dashboard/projections");
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  const initialResponse = await initialProjection;
  const projections = DashboardProjectionsSchema.parse(await initialResponse.json());
  expect(projections.weeklyCreditPaceWindows).toBeDefined();
  const requests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/dashboard/projections") requests.push(request.url());
  });
  const controls = page.getByRole("group", { name: "Average over" });
  await expect(controls.getByRole("button", { name: "3 h", exact: true })).toHaveAttribute("aria-pressed", "true");
  for (const [label, minutes] of [["5 min", 5], ["15 min", 15], ["1 h", 60], ["3 h", 180]] as const) {
    const pace = projections.weeklyCreditPaceWindows![minutes];
    expect(pace?.burnWindowMinutes).toBe(minutes);
    expect(pace?.forecastBurnRateCreditsPerHour).toBe(pace?.burnRateRecentCreditsPerHour);
    await controls.getByRole("button", { name: label, exact: true }).click();
    await expect(controls.getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Loading averaging values…", { exact: true })).toHaveCount(0);
    if (pace?.burnRateRecentCreditsPerHour) {
      await expect(page.getByText(`at ~${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(pace.burnRateRecentCreditsPerHour)}/h`, { exact: true })).toBeVisible();
    }
  }
  expect(requests).toHaveLength(0);
  await controls.getByRole("button", { name: "15 min", exact: true }).click();
  await page.reload({ waitUntil: "networkidle" });
  await expect(controls.getByRole("button", { name: "15 min", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 390, height: 844 });
  await controls.scrollIntoViewIfNeeded();
  for (const label of ["5 min", "15 min", "1 h", "3 h"]) {
    await expect(controls.getByRole("button", { name: label, exact: true })).toBeInViewport();
  }
  const directory = process.env.DASHBOARD_SCREENSHOT_OUTPUT_DIR;
  if (directory) await page.screenshot({ path: path.join(directory, "weekly-pace-mobile.png"), fullPage: true });
});

test("weekly pace honors clicks while its eager background values are pending", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route("**/api/dashboard/projections", async route => {
    requests += 1;
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  const controls = page.getByRole("group", { name: "Average over" });
  await expect.poll(() => requests).toBe(1);
  await controls.getByRole("button", { name: "5 min", exact: true }).click();
  await controls.getByRole("button", { name: "1 h", exact: true }).click();
  await expect(page.getByText("Loading averaging values…", { exact: true })).toBeVisible();
  release();
  await expect(page.getByText("Loading averaging values…", { exact: true })).toHaveCount(0);
  await expect(controls.getByRole("button", { name: "1 h", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("weekly-runway-verdict")).toBeVisible();
  expect(requests).toBe(1);
});

test("weekly pace recovers all cached windows after a shared background failure", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("codex-lb-dashboard-refresh-seconds", "5"));
  let fail = true;
  await page.route("**/api/dashboard/projections", async route => {
    if (fail) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "probe", message: "unavailable" } }) });
    else await route.continue();
  });
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  const controls = page.getByRole("group", { name: "Average over" });
  await controls.getByRole("button", { name: "5 min", exact: true }).click();
  await expect(page.getByText("Could not refresh averaging values. Automatic refresh will retry.")).toBeVisible({ timeout: 20_000 });
  fail = false;
  await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
  await expect(page.getByText("Could not refresh averaging values. Automatic refresh will retry.")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("weekly-runway-verdict")).toBeVisible();
  for (const label of ["15 min", "1 h", "3 h"]) {
    await controls.getByRole("button", { name: label, exact: true }).click();
    await expect(page.getByText("Loading averaging values…", { exact: true })).toHaveCount(0);
  }
});

test("the built selectable card does not label a cumulative fallback as three hours", async ({ page }) => {
  for (const endpoint of ["overview", "projections"]) {
    await page.route(`**/api/dashboard/${endpoint}**`, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), weeklyCreditPace: null } });
    });
  }
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByRole("group", { name: "Average over" })).toBeVisible();
  await expect(page.getByTestId("weekly-runway-verdict")).toHaveCount(0);
  await expect(page.getByText("not enough recent samples to measure burn")).toBeVisible();
});


test("reset-aware runway renders later depletion and a conservative feasible load", async ({ page }) => {
  for (const endpoint of ["overview", "projections"]) {
    await page.route(`**/api/dashboard/${endpoint}**`, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      await route.fulfill({ response, json: { ...payload, weeklyCreditPaceWindows: undefined, weeklyCreditPace: { ...payload.weeklyCreditPace,
        burnWindowMinutes: 180, burnRateRecentCreditsPerHour: 500, forecastBurnRateCreditsPerHour: 500,
        headroomCredits: 25200, headroomPercent: 50, depletionEtaHours: 50.4, projectedDepletionHours: 101.8,
        nextReliefInHours: 1, nextReliefCredits: 25700, runwayStatus: "runs_dry", throttleToPercent: 59.9999999,
      } } });
    });
  }
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByText("runs out in ~4d 5h", { exact: true })).toBeVisible();
  await expect(page.getByText("~59.99% of current load", { exact: true })).toBeVisible();
  await expect(page.getByTestId("weekly-runway-verdict")).toHaveText("Runs dry");
  await expect(page.getByText(/arrives after depletion/)).toHaveCount(0);
});

test("reset-aware runway does not turn a no-reset ratio into actual exhaustion", async ({ page }) => {
  for (const endpoint of ["overview", "projections"]) {
    await page.route(`**/api/dashboard/${endpoint}**`, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      await route.fulfill({ response, json: { ...payload, weeklyCreditPaceWindows: undefined, weeklyCreditPace: { ...payload.weeklyCreditPace,
        burnWindowMinutes: 180, burnRateRecentCreditsPerHour: 200, forecastBurnRateCreditsPerHour: 200,
        headroomCredits: 25200, headroomPercent: 50, depletionEtaHours: 126, projectedDepletionHours: null,
        runwayStatus: "safe", throttleToPercent: null,
      } } });
    });
  }
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByText("No depletion projected over two quota windows", { exact: true })).toBeVisible();
  await expect(page.getByText(/runs out in/)).toHaveCount(0);
  await expect(page.getByTestId("runway-eta-marker")).toHaveCount(0);
});

test("prepared report presets and five-minute reload use independently refreshed server snapshots", async ({ page }) => {
  test.setTimeout(360_000);
  execFileSync("python3", [path.resolve("browser-smoke/seed_accounting.py")], { cwd: path.resolve(".."), env: process.env });
  const projectionResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/dashboard/projections" && response.ok());
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  const initialResponse = await projectionResponse;
  const initial = DashboardProjectionsSchema.parse(await initialResponse.json());
  expect(initial.snapshot?.generatedAt).toBeTruthy();
  expect(initial.snapshot?.refreshIntervalSeconds).toBe(300);
  expect(initialResponse.headers()["connection"]).toBe("close");
  expect(initial.weeklyCreditPaceWindows?.[5]?.burnRateRecentCreditsPerHour).toBeGreaterThan(0);
  const controls = page.getByRole("group", { name: "Average over" });
  await controls.getByRole("button", { name: "5 min", exact: true }).click();
  await expect(page.getByTestId("read-snapshot-status")).toHaveCount(0);

  // No report HTTP request preceded these preset reads. The real worker,
  // rather than an endpoint or a test collector call, prepared every bundle.
  const end = new Date().toISOString().slice(0, 10);
  for (const days of [7, 30, 90]) {
    const start = new Date(`${end}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - days + 1);
    const query = new URLSearchParams({ start_date: start.toISOString().slice(0, 10), end_date: end, timezone: "UTC" });
    const response = await page.request.get(`/api/reports?${query}`);
    expect(response.status()).toBe(200);
    const report = ReportsResponseSchema.parse(await response.json());
    expect(report.snapshot?.generatedAt).toBeTruthy();
    expect(report.snapshot?.stale).toBe(false);
    expect(report.speedMetricsAvailable).toBe(days <= 7);
  }

  const screenshotDirectory = process.env.DASHBOARD_SCREENSHOT_OUTPUT_DIR;
  if (screenshotDirectory) await page.screenshot({ path: path.join(screenshotDirectory, "prepared-five-minute-before.png"), fullPage: true });

  // Leave a built page alive through a REAL five-minute production cadence.
  // No accelerated clock, shortened scheduler interval or request-triggered
  // collection is used. All subsequent reads must contain a newer generation.
  const observations = spawn("python3", [path.resolve("browser-smoke/seed_accounting.py"), "--observe"], {
    cwd: path.resolve(".."), env: process.env, stdio: ["ignore", "inherit", "inherit"],
  });
  const observedExit = new Promise<void>((resolve, reject) => {
    observations.once("exit", () => resolve());
    observations.once("error", reject);
  });
  try {
    await page.waitForTimeout(310_000);
    expect(observations.exitCode).toBeNull();
    const afterResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/dashboard/projections" && response.ok());
    await page.reload({ waitUntil: "networkidle" });
    const after = DashboardProjectionsSchema.parse(await (await afterResponse).json());
    expect(after.snapshot!.generation).toBeGreaterThan(initial.snapshot!.generation);
    expect(new Date(after.snapshot!.generatedAt!).getTime()).toBeGreaterThan(new Date(initial.snapshot!.generatedAt!).getTime());
    expect(after.snapshot!.stale).toBe(false);
    expect(after.weeklyCreditPaceWindows?.[5]?.burnWindowMinutes).toBe(5);
    expect(after.weeklyCreditPaceWindows?.[5]?.burnRateRecentCreditsPerHour).toBeGreaterThan(0);
    await expect(controls.getByRole("button", { name: "5 min", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Loading averaging values…", { exact: true })).toHaveCount(0);
    await expect(page.getByText("not enough recent samples to measure burn", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("read-snapshot-status")).toHaveCount(0);
    if (screenshotDirectory) await page.screenshot({ path: path.join(screenshotDirectory, "prepared-five-minute-after.png"), fullPage: true });
  } finally {
    observations.kill("SIGTERM");
    await observedExit;
  }
});
