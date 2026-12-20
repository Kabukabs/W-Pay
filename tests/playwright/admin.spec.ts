import { expect, test, type Page } from "@playwright/test";
import {
  expectAccessibleTableRegions,
  expectNoHorizontalOverflow,
  expectTouchTarget,
} from "./helpers";

const API = "http://localhost:4100";
const WALLET = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const NOW = new Date().toISOString();
const SESSION = {
  accessToken: "playwright-admin-token",
  expiresIn: 900,
  refreshExpiresIn: 604_800,
  csrfToken: "playwright-csrf",
  user: {
    id: "usr_admin",
    email: "operator@wpay.test",
    role: "OPERATOR",
    stellarAddress: WALLET,
    displayName: null,
  },
};
const MERCHANT = {
  id: "mer_admin",
  name: "Indexed Store",
  ownerAddress: WALLET,
  settlementAddress: WALLET,
  status: "ACTIVE",
  feeBps: 250,
  registryId: "7",
  createdAt: NOW,
};
const HEALTH = {
  status: "ok",
  uptimeSeconds: 120,
  version: "0.1.0",
  database: "up",
  soroban: "up",
  redis: "up",
  network: "testnet",
  networkPassphrase: "Test SDF Network ; September 2015",
  indexer: { status: "up", lagSeconds: 4, checkpoints: 1, unresolvedFailures: 2 },
  contracts: { paymentRouter: true, refundManager: true },
};
const AUDIT = {
  id: "audit_1",
  actorId: "usr_admin",
  actorAddress: WALLET,
  action: "merchant.approved",
  entity: "Merchant",
  entityId: "mer_admin",
  metadata: { registryId: "7", feeBps: 250 },
  ip: "127.0.0.1",
  createdAt: NOW,
};
const TREASURY = {
  vaultConfigured: true,
  byToken: [
    {
      token: "native",
      feeRevenue: "625000",
      grossVolume: "25000000",
      refundedVolume: "0",
      paymentCount: 1,
    },
  ],
};
const SETTLEMENT = {
  id: "settlement_admin_1",
  token: "native",
  periodStart: NOW,
  periodEnd: new Date(Date.now() + 86_400_000).toISOString(),
  status: "OPEN",
  total: "25000000",
  txHash: null,
};
const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const AUTOMATION = {
  mode: "prepare",
  operatorAddress: WALLET,
  executorAvailable: true,
  items: [
    {
      id: "set_auto_1",
      token: CONTRACT,
      status: "FAILED",
      total: "15000000",
      periodStart: NOW,
      periodEnd: NOW,
      windowIdOnChain: "12",
      txHash: null,
      attempts: 2,
      lastError: "horizon timeout",
      lastAttemptAt: NOW,
      nextAttemptAt: NOW,
      terminalAt: null,
      createdAt: NOW,
      executedAt: null,
      entries: [],
    },
  ],
  nextCursor: null,
};
const RUN_SUMMARY = {
  mode: "prepare",
  releasedPayments: 0,
  batchesCreated: 1,
  paymentsAssigned: 1,
  assignedTotal: "1000000",
  batches: [{ id: "set_auto_1", token: CONTRACT, total: "1000000", entries: 1 }],
  execution: { attempted: 0, executed: 0, pending: 0, failed: 0 },
  alerts: 0,
  errors: [],
};
const RECONCILIATION = {
  generatedAt: NOW,
  filters: { merchantId: null, token: null },
  settings: {
    mode: "prepare",
    holdHours: 24,
    maxEntries: 100,
    retryMinutes: 5,
    alertMinutes: 30,
    executorAvailable: true,
  },
  tokens: [
    {
      token: CONTRACT,
      payments: {
        count: 1,
        gross: "25000000",
        fees: "625000",
        refunded: "0",
        payable: "24375000",
        allocated: "24375000",
        unallocated: "0",
      },
      merchants: [
        {
          merchantId: MERCHANT.id,
          name: MERCHANT.name,
          settlementAddress: WALLET,
          paymentCount: 1,
          gross: "25000000",
          fees: "625000",
          refunded: "0",
          payable: "24375000",
          allocated: "24375000",
        },
      ],
      windows: {
        byStatus: { OPEN: { token: CONTRACT, status: "OPEN", count: 1, total: "25000000" } },
        stale: 0,
        failed: 0,
      },
      treasury: { feeRevenue: "625000", grossVolume: "25000000", refundedVolume: "0" },
      invariants: {
        settledWithoutTx: 0,
        paidInvoicesWithoutPayment: 0,
        executedWithoutTx: 0,
        unallocatedPayments: 1,
        windowTotalMismatch: [],
      },
    },
  ],
  invariants: {
    settledWithoutTx: 0,
    paidInvoicesWithoutPayment: 0,
    executedWithoutTx: 0,
    unallocatedPayments: 1,
    windowTotalMismatch: [],
  },
  payments: null,
  merchants: null,
  windows: null,
  treasury: null,
};
const CONSISTENCY = {
  generatedAt: NOW,
  ok: true,
  contracts: [
    {
      contractId: CONTRACT,
      configured: true,
      lastLedger: 5698170,
      cursor: null,
      lagMinutes: 1,
      stale: false,
    },
  ],
  events: { total: 12, byKind: { payment: 12 }, oldestLedger: 100, latestLedger: 5698170 },
  failures: { unresolved: 0, oldestUnresolvedAt: null, maxAttempts: 0 },
  gaps: { unresolved: 0, oldestDetectedAt: null, items: [] },
  invariants: {
    settledWithoutContractLink: 0,
    paidInvoicesWithoutPayment: 0,
    executedWindowsWithoutTx: 0,
    unknownEvents: 0,
  },
};
const REPLAY_RESULT = {
  contractId: CONTRACT,
  fromLedger: 5698164,
  pages: 2,
  fetched: 10,
  inserted: 8,
  skipped: 2,
  applied: 8,
  failed: 0,
  lastLedger: 5698168,
  done: false,
};

async function mockAdmin(
  page: Page,
  role: "ADMIN" | "OPERATOR" | "USER" = "OPERATOR",
): Promise<{
  notificationQueries: string[];
  notificationActions: string[];
  operations: string[];
  replayBodies: Array<{ contract: string; fromLedger?: number; maxPages?: number }>;
}> {
  const notificationQueries: string[] = [];
  const notificationActions: string[] = [];
  const operations: string[] = [];
  const replayBodies: Array<{ contract: string; fromLedger?: number; maxPages?: number }> = [];
  let replayCalls = 0;
  const notifications = [
    {
      id: "n_admin_1",
      merchantId: MERCHANT.id,
      type: "merchant.suspended",
      title: "Merchant suspended",
      body: "Indexed Store is now suspended.",
      readAt: null as string | null,
      entityType: "Merchant",
      entityId: MERCHANT.id,
      metadata: { merchantId: MERCHANT.id, status: "SUSPENDED" },
      createdAt: NOW,
    },
    {
      id: "n_admin_2",
      merchantId: null as string | null,
      type: "settlement.delayed",
      title: "Settlement batch delayed",
      body: "Batch win_1 has not executed.",
      readAt: NOW as string | null,
      entityType: "SettlementWindow",
      entityId: "win_1",
      metadata: { windowId: "win_1" },
      createdAt: NOW,
    },
  ];
  await page.route(`${API}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/v1/auth/csrf") return json(200, { csrfToken: SESSION.csrfToken });
    if (path === "/v1/auth/refresh") return json(401, { code: "UNAUTHENTICATED" });
    if (path === "/v1/auth/login") {
      return json(201, { ...SESSION, user: { ...SESSION.user, role } });
    }
    if (path === "/v1/auth/logout") return json(200, { revoked: true });
    if (path === "/v1/health") return json(200, HEALTH);
    if (path === "/v1/notifications" && method === "GET") {
      notificationQueries.push(url.search);
      return json(200, { items: notifications, nextCursor: null });
    }
    if (path === "/v1/notifications/read-all" && method === "POST") {
      notificationActions.push(`POST ${path}${url.search}`);
      let read = 0;
      for (const notification of notifications) {
        if (!notification.readAt) {
          notification.readAt = new Date().toISOString();
          read += 1;
        }
      }
      return json(200, { read });
    }
    const markRead = /^\/v1\/notifications\/([^/]+)\/read$/.exec(path);
    if (markRead && method === "POST") {
      notificationActions.push(`POST ${path}`);
      const notification = notifications.find((entry) => entry.id === markRead[1]);
      if (!notification) return json(404, { code: "NOT_FOUND", message: "notification not found" });
      notification.readAt = new Date().toISOString();
      return json(200, { read: true });
    }
    if (path === "/v1/admin/merchants") return json(200, { items: [MERCHANT], nextCursor: null });
    if (path === "/v1/admin/audit-logs") return json(200, { items: [AUDIT], nextCursor: null });
    if (path === "/v1/admin/indexer/status") {
      return json(200, {
        unresolvedFailures: 2,
        checkpoints: [{ contractId: CONTRACT, lastLedger: 5698164, updatedAt: NOW }],
        recent: [],
      });
    }
    if (path === "/v1/admin/indexer/failures") {
      return json(200, {
        items: [
          {
            id: "fail_1",
            contractId: CONTRACT,
            eventIndex: 0,
            txHash: "b".repeat(64),
            ledger: 5698165,
            kind: "payment",
            reason: "projection could not match a unique local record",
            attempts: 1,
            createdAt: NOW,
          },
        ],
      });
    }
    if (path === "/v1/admin/settlements/automation" && method === "GET") {
      return json(200, AUTOMATION);
    }
    if (path === "/v1/admin/settlements/reconciliation" && method === "GET") {
      return json(200, RECONCILIATION);
    }
    if (path === "/v1/admin/settlements/run" && method === "POST") {
      const body = request.postDataJSON() as { execute?: boolean; force?: boolean };
      operations.push("POST " + path + " " + JSON.stringify(body));
      return json(201, { ...RUN_SUMMARY, mode: body.execute ? "execute" : "prepare" });
    }
    const retryMatch = /^\/v1\/admin\/settlements\/([^/]+)\/retry$/.exec(path);
    if (retryMatch && method === "POST") {
      operations.push(`POST ${path}`);
      return json(201, { retrying: true, nextAttemptAt: NOW });
    }
    if (path === "/v1/admin/indexer/consistency" && method === "GET") {
      return json(200, CONSISTENCY);
    }
    if (path === "/v1/admin/indexer/replay" && method === "POST") {
      const body = request.postDataJSON() as { contract: string; fromLedger?: number; maxPages?: number };
      replayBodies.push(body);
      replayCalls += 1;
      const done = replayCalls > 1;
      return json(201, {
        ...REPLAY_RESULT,
        fromLedger: body.fromLedger ?? REPLAY_RESULT.fromLedger,
        lastLedger: done ? 5698172 : REPLAY_RESULT.lastLedger,
        done,
      });
    }
    if (path === "/v1/treasury/overview") return json(200, TREASURY);
    if (path === "/v1/settlements") return json(200, { items: [SETTLEMENT], nextCursor: null });
    return json(404, { code: "NOT_FOUND", message: "not mocked" });
  });
  return { notificationQueries, notificationActions, operations, replayBodies };
}

async function signIn(page: Page, role: "ADMIN" | "OPERATOR" | "USER" = "OPERATOR"): Promise<void> {
  await page.goto("/");
  await expectNoHorizontalOverflow(page, "admin login");
  await expectTouchTarget(page.getByLabel("Email"), "Email input");
  await expectTouchTarget(page.getByLabel("Password"), "Password input");
  await expectTouchTarget(page.getByRole("button", { name: "Sign in", exact: true }), "Sign in button");
  await expectTouchTarget(
    page.getByRole("button", { name: "Sign in with admin wallet" }),
    "Admin wallet sign in button",
  );
  await page
    .getByLabel("Email")
    .fill(role === "USER" ? "user@wpay.test" : role === "ADMIN" ? "admin@wpay.test" : "operator@wpay.test");
  await page.getByLabel("Password").fill("correct-horse-battery");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("signs in, shows health and exposes indexer failures to the operator", async ({ page }) => {
  await mockAdmin(page);
  await signIn(page);
  await expect(page.getByText("Platform administration")).toBeVisible();
  await expect(page.getByText("Indexed Store")).toBeVisible();
  await expect(page.getByText("ok", { exact: true })).toBeVisible();
  await expect(page.locator(".wp-nav .wp-badge")).toHaveText("OPERATOR");
  await expect(page.getByRole("button", { name: "Pause all" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Unpause" })).toBeDisabled();
  await expect(page.getByText(/Pause all and Unpause are restricted to ADMIN accounts/i)).toBeVisible();
  await expectNoHorizontalOverflow(page, "admin merchants");
  await expectAccessibleTableRegions(page);
  await expectTouchTarget(page.getByRole("button", { name: "Pause all" }), "Pause all button");
  await expectTouchTarget(page.getByRole("button", { name: "Unpause" }), "Unpause button");
  await expectTouchTarget(page.getByRole("button", { name: "Sign out" }), "Sign out button");

  const indexerTab = page.getByRole("tab", { name: "Indexer", exact: true });
  await expectTouchTarget(indexerTab, "Indexer tab");
  await indexerTab.click();
  await expect(page.getByText("Unresolved failures", { exact: true })).toBeVisible();
  await expect(page.getByText("5698164")).toBeVisible();
  await expect(page.getByText(/could not match a unique local record/)).toBeVisible();
  await expectNoHorizontalOverflow(page, "admin indexer");
  await expectAccessibleTableRegions(page);
  await expectTouchTarget(
    page.getByRole("button", { name: "Mark resolved" }),
    "Mark resolved button",
  );
});

test("refuses a wallet account without operator role", async ({ page }) => {
  await mockAdmin(page, "USER");
  await signIn(page, "USER");
  await expect(page.getByText(/does not have operator access/i)).toBeVisible();
  await expect(page.getByText("Platform administration")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "admin refused login");
});

test("navigates every operator section and keeps forms usable on a narrow viewport", async ({ page }) => {
  await mockAdmin(page);
  await signIn(page);

  for (const section of ["Audit", "Indexer", "Treasury", "Settlements", "Merchants"]) {
    const tab = page.getByRole("tab", { name: section, exact: true });
    await expectTouchTarget(tab, `${section} tab`);
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expectNoHorizontalOverflow(page, `admin ${section} section`);
  }

  await page.getByRole("tab", { name: "Audit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await expect(page.getByText("merchant.approved")).toBeVisible();
  await expectTouchTarget(page.getByPlaceholder("Filter by action"), "Audit filter input");
  await expectTouchTarget(
    page.getByRole("button", { name: "Refresh", exact: true }).first(),
    "Audit refresh button",
  );
  await expectNoHorizontalOverflow(page, "admin audit");
  await expectAccessibleTableRegions(page);

  await page.getByRole("tab", { name: "Indexer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Indexer status" })).toBeVisible();
  await expectTouchTarget(
    page.getByRole("button", { name: "Refresh", exact: true }).first(),
    "Indexer refresh button",
  );
  await expectNoHorizontalOverflow(page, "admin indexer");
  await expectAccessibleTableRegions(page);

  await page.getByRole("tab", { name: "Treasury", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Withdraw fees" })).toBeVisible();
  await expectTouchTarget(page.getByLabel("Asset contract"), "Treasury asset input");
  await expectTouchTarget(page.getByLabel("Destination"), "Treasury destination input");
  await expectTouchTarget(page.getByLabel("Amount (stroops)"), "Treasury amount input");
  await expectTouchTarget(
    page.getByRole("button", { name: "Build withdrawal transaction" }),
    "Build withdrawal transaction button",
  );
  await expect(page.getByLabel("Asset contract")).toBeDisabled();
  await expect(page.getByLabel("Destination")).toBeDisabled();
  await expect(page.getByLabel("Amount (stroops)")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Build withdrawal transaction" })).toBeDisabled();
  await expect(page.getByText(/Treasury withdrawals is restricted to ADMIN accounts/i)).toBeVisible();
  await expectNoHorizontalOverflow(page, "admin treasury");

  await page.getByRole("tab", { name: "Settlements", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open settlement batch" })).toBeVisible();
  await expectTouchTarget(page.getByLabel("Period start"), "Settlement period start input");
  await expectTouchTarget(page.getByLabel("Period end"), "Settlement period end input");
  await expectTouchTarget(page.getByLabel("Entries"), "Settlement entries textarea");
  await expectTouchTarget(page.getByRole("button", { name: "Create batch" }), "Create batch button");
  await expect(page.getByLabel("Period start")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Create batch" })).toBeEnabled();
  await expect(page.getByText(/Settlement cancellation is restricted to ADMIN accounts/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel", exact: true }).first()).toBeDisabled();
  await expectNoHorizontalOverflow(page, "admin settlements");
  await expectAccessibleTableRegions(page);
});

test("ADMIN sees ADMIN badge and can use emergency, withdrawal and cancellation controls", async ({
  page,
}) => {
  await mockAdmin(page, "ADMIN");
  await signIn(page, "ADMIN");
  await expect(page.getByText("Platform administration")).toBeVisible();
  await expect(page.locator(".wp-nav .wp-badge")).toHaveText("ADMIN");
  await expect(page.getByRole("button", { name: "Pause all" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Unpause" })).toBeEnabled();
  await expect(page.getByText(/Pause all and Unpause are restricted to ADMIN accounts/i)).toHaveCount(0);

  await page.getByRole("tab", { name: "Treasury", exact: true }).click();
  await expect(page.getByLabel("Asset contract")).toBeEnabled();
  await expect(page.getByLabel("Destination")).toBeEnabled();
  await expect(page.getByLabel("Amount (stroops)")).toBeEnabled();
  await expect(page.getByText(/Treasury withdrawals is restricted to ADMIN accounts/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Build withdrawal transaction" })).toBeEnabled();

  await page.getByRole("tab", { name: "Settlements", exact: true }).click();
  await expect(page.getByText(/Settlement cancellation is restricted to ADMIN accounts/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel", exact: true }).first()).toBeEnabled();
});

test("shows the staff notification inbox and marks notifications read", async ({ page }) => {
  const { notificationQueries, notificationActions } = await mockAdmin(page);
  await signIn(page);

  const tab = page.getByRole("tab", { name: "Notifications", exact: true });
  await expectTouchTarget(tab, "Notifications tab");
  await tab.click();
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Notification inbox" })).toBeVisible();
  await expect(page.getByText("1 unread")).toBeVisible();
  await expect(page.getByText("Showing 2 notifications")).toBeVisible();
  await expect(page.getByText("Merchant suspended", { exact: true })).toBeVisible();
  await expect(page.getByText(/Related:/).first()).toContainText("Merchant mer_admin");
  await expectNoHorizontalOverflow(page, "admin notifications");

  await page.getByRole("button", { name: "Mark read", exact: true }).click();
  await expect(page.getByText("0 unread")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark all read", exact: true })).toBeDisabled();
  expect(notificationQueries.length).toBeGreaterThanOrEqual(2);
  expect(notificationActions).toContain("POST /v1/notifications/n_admin_1/read");
});

test("marks every visible staff notification read in one request", async ({ page }) => {
  const { notificationActions } = await mockAdmin(page);
  await signIn(page);
  await page.getByRole("tab", { name: "Notifications", exact: true }).click();
  await expect(page.getByText("1 unread")).toBeVisible();

  await page.getByRole("button", { name: "Mark all read", exact: true }).click();
  await expect(page.getByText("0 unread")).toBeVisible();
  await expect(page.getByText("Marked 1 notification as read.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark all read", exact: true })).toBeDisabled();
  expect(notificationActions).toContain("POST /v1/notifications/read-all");
});

test("OPERATOR can inspect automation, reconciliation and consistency without admin actions", async ({
  page,
}) => {
  const { operations, replayBodies } = await mockAdmin(page, "OPERATOR");
  await signIn(page, "OPERATOR");
  await expect(page.getByText("Platform administration")).toBeVisible();

  await page.getByRole("tab", { name: "Settlements", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settlement automation" })).toBeVisible();
  await expect(page.getByText("horizon timeout")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run execute pass" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Retry batch" })).toBeDisabled();
  await expect(
    page.getByText(/Signed settlement execution and batch retries is restricted to ADMIN/),
  ).toBeVisible();

  await page.getByRole("button", { name: "Run prepare pass" }).click();
  await expect(page.getByText(/Automation prepare run complete/)).toBeVisible();
  expect(operations).toContain('POST /v1/admin/settlements/run {"execute":false}');

  await expect(page.getByRole("heading", { name: "Settlement reconciliation" })).toBeVisible();
  await expect(page.getByText(/Invariant failures detected/)).toBeVisible();
  await expect(page.getByText(/Unallocated payments/).first()).toBeVisible();
  await expect(page.getByText(/attention required/).first()).toBeVisible();
  await expectNoHorizontalOverflow(page, "admin settlements automation");

  await page.getByRole("tab", { name: "Indexer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Indexer consistency" })).toBeVisible();
  await expect(page.getByText("Indexer consistency is OK.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run replay" })).toBeDisabled();
  await expect(page.getByText(/Indexer replay is restricted to ADMIN accounts/)).toBeVisible();
  expect(replayBodies).toHaveLength(0);
  expect(operations.some((entry) => entry.includes("/retry"))).toBe(false);
  await expectNoHorizontalOverflow(page, "admin indexer operations");
});

test("ADMIN can retry a failed batch and run a confirmed bounded indexer replay", async ({
  page,
}) => {
  const { operations, replayBodies } = await mockAdmin(page, "ADMIN");
  await signIn(page, "ADMIN");
  await expect(page.getByText("Platform administration")).toBeVisible();

  await page.getByRole("tab", { name: "Settlements", exact: true }).click();
  await expect(page.getByText("horizon timeout")).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry batch" });
  await expect(retry).toBeEnabled();

  page.once("dialog", (dialog) => dialog.dismiss());
  await retry.click();
  expect(operations.some((entry) => entry.includes("/retry"))).toBe(false);

  page.once("dialog", (dialog) => dialog.accept());
  await retry.click();
  await expect(page.getByText(/queued for retry/)).toBeVisible();
  expect(operations).toContain("POST /v1/admin/settlements/set_auto_1/retry");

  const execute = page.getByRole("button", { name: "Run execute pass" });
  await expect(execute).toBeEnabled();
  page.once("dialog", (dialog) => dialog.accept());
  await execute.click();
  await expect(page.getByText(/Automation execute run complete/)).toBeVisible();
  expect(operations).toContain('POST /v1/admin/settlements/run {"execute":true}');

  await page.getByRole("tab", { name: "Indexer", exact: true }).click();
  await expect(page.getByText("Indexer consistency is OK.")).toBeVisible();
  await expect(page.getByText("5698170")).toBeVisible();
  await expect(page.getByLabel("Contract")).toBeEnabled();
  await page.getByLabel("Contract").selectOption("paymentRouter");
  await page.getByLabel("From ledger (optional)").fill("5698164");
  await page.getByLabel("Max pages").fill("51");
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.getByText(/Max pages must be an integer between 1 and 50/)).toBeVisible();
  expect(replayBodies).toHaveLength(0);

  await page.getByLabel("Max pages").fill("2");
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toMatch(/checkpoint/i);
    expect(dialog.message()).toMatch(/audit log/i);
    await dialog.accept();
  });
  await page.getByRole("button", { name: "Run replay" }).click();
  await expect(page.getByText("Last replay result")).toBeVisible();
  await expect(page.getByText(/Replay is not complete/)).toBeVisible();
  expect(replayBodies[0]).toEqual({ contract: "paymentRouter", fromLedger: 5698164, maxPages: 2 });

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Continue replay" }).click();
  await expect(page.getByText("Replay is complete.")).toBeVisible();
  expect(replayBodies[1]).toEqual({ contract: "paymentRouter", maxPages: 2 });
  await expectNoHorizontalOverflow(page, "admin indexer replay");
});
