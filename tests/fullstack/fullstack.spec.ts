import { expect, test } from "@playwright/test";
import {
  ADMIN_URL,
  API_URL,
  ASSET_CONTRACT_ID,
  CHECKOUT_INVOICE_NUMBER,
  CHECKOUT_MERCHANT_NAME,
  CHECKOUT_URL,
  INDEXER_CONTRACT_ID,
  INDEXER_CHECKPOINT_LEDGER,
  INDEXER_FAILURE_EVENT_INDEX,
  INDEXER_FAILURE_LEDGER,
  INDEXER_FAILURE_REASON,
  INDEXER_FAILURE_TX_HASH,
  MERCHANT_EMAIL,
  MERCHANT_URL,
  MERCHANT_WALLET,
  NON_OPERATOR_EMAIL,
  ONBOARDED_MERCHANT_NAME,
  ONBOARDING_WALLET,
  OPERATOR_EMAIL,
  PAUSED_LINK_SLUG,
  PAYER_WALLET,
  PAYMENT_LINK_MERCHANT_NAME,
  PAYMENT_LINK_SLUG,
  PENDING_MERCHANT_NAME,
  PENDING_MERCHANT_OWNER,
  TEST_PASSWORD,
  cleanupTestData,
  installMockWallet,
  loginUser,
  prisma,
  registerUser,
  seedMerchant,
} from "./helpers";

test.beforeAll(async () => {
  await cleanupTestData();
});

test.beforeEach(async () => {
  await cleanupTestData();
});

test.afterEach(async () => {
  await cleanupTestData();
});

test.afterAll(async () => {
  await cleanupTestData();
  await prisma.$disconnect();
});

test("registers a merchant through wallet sign-in and onboarding", async ({ page }) => {
  await installMockWallet(page, ONBOARDING_WALLET);

  await page.goto(MERCHANT_URL);
  await expect(page.getByRole("heading", { name: "Merchant sign in" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in with a Stellar wallet instead" }).click();

  await expect(page.getByRole("heading", { name: "Register a merchant" })).toBeVisible();
  await page.getByLabel("Business name").fill(ONBOARDED_MERCHANT_NAME);
  await page.getByLabel("Website").fill("https://onboarded.example");
  await page.getByRole("button", { name: "Connect wallet and register" }).click();

  await expect(page.getByRole("heading", { name: "Merchant operations" })).toBeVisible();
  await expect(page.getByText("PENDING", { exact: true })).toBeVisible();
  await expect(page.getByText(ONBOARDING_WALLET.address)).toBeVisible();
  await expect(page.getByText("250 bps fallback fee", { exact: true })).toBeVisible();
  await expect(page.getByText("not on chain")).toBeVisible();
  await expect(page.getByText("No payment activity yet")).toBeVisible();
  await expect(
    page.getByText("Per-token analytics appear once payments are created."),
  ).toBeVisible();

  const user = await prisma.user.findUnique({
    where: { stellarAddress: ONBOARDING_WALLET.address },
  });
  expect(user).not.toBeNull();
  expect(user?.email).toBe(
    `wallet_${ONBOARDING_WALLET.address.slice(0, 16)}@wpay.local`,
  );

  const merchant = await prisma.merchant.findUnique({
    where: { ownerAddress: ONBOARDING_WALLET.address },
  });
  expect(merchant).not.toBeNull();
  expect(merchant).toMatchObject({
    name: ONBOARDED_MERCHANT_NAME,
    settlementAddress: ONBOARDING_WALLET.address,
    feeBps: 250,
    status: "PENDING",
    registryId: null,
    ownerUserId: user?.id,
    website: "https://onboarded.example",
  });

  const audit = await prisma.auditLog.findFirst({
    where: { action: "merchant.created", entityId: merchant?.id },
  });
  expect(audit).not.toBeNull();
  expect(audit?.actorId).toBe(user?.id);
});

test("signs in as a seeded merchant and creates an invoice and payment link", async ({
  page,
}) => {
  const session = await registerUser(MERCHANT_EMAIL);
  await prisma.user.update({
    where: { id: session.user.id },
    data: { role: "MERCHANT", stellarAddress: MERCHANT_WALLET.address },
  });
  const merchant = await seedMerchant({
    name: "E2E 68 Merchant Store",
    ownerAddress: MERCHANT_WALLET.address,
    ownerUserId: session.user.id,
    registryId: 6801n,
    status: "ACTIVE",
  });

  await page.goto(MERCHANT_URL);
  await expect(page.getByRole("heading", { name: "Merchant sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(MERCHANT_EMAIL);
  await page.getByLabel("Password").fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Merchant operations" })).toBeVisible();
  await expect(page.getByText("ACTIVE", { exact: true })).toBeVisible();
  await expect(page.getByText("registry #6801")).toBeVisible();
  await expect(page.getByText("250 bps on-chain fee", { exact: true })).toBeVisible();
  await expect(page.getByText(MERCHANT_WALLET.address)).toBeVisible();

  await page.getByRole("tab", { name: "Invoices", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create invoice" })).toBeVisible();
  await page.getByLabel("Amount (stroops)").fill("10000000");
  await page.getByLabel("Asset contract").fill(ASSET_CONTRACT_ID);
  await page.getByLabel("Due in (days)").fill("7");
  await page.getByLabel("Memo").fill("E2E 68 invoice memo");
  await page.getByRole("button", { name: "Create invoice", exact: true }).click();

  const invoiceAlert = page.getByText(/Invoice INV-\d{6}-[A-F0-9]{16} created\./);
  await expect(invoiceAlert).toBeVisible();
  const invoiceNumber = /INV-\d{6}-[A-F0-9]{16}/.exec(
    (await invoiceAlert.textContent()) ?? "",
  )?.[0];
  expect(invoiceNumber).toBeTruthy();
  const openCheckout = page.getByRole("link", { name: "Open checkout" });
  await expect(openCheckout).toHaveAttribute(
    "href",
    `${CHECKOUT_URL}/?invoice=${encodeURIComponent(invoiceNumber!)}`,
  );
  await expect(page.getByRole("cell", { name: invoiceNumber!, exact: true })).toBeVisible();

  const invoice = await prisma.invoice.findUnique({ where: { number: invoiceNumber! } });
  expect(invoice).not.toBeNull();
  expect(invoice).toMatchObject({
    merchantId: merchant.id,
    token: ASSET_CONTRACT_ID,
    amount: 10_000_000n,
    memo: "E2E 68 invoice memo",
    status: "OPEN",
  });
  expect(invoice!.dueAt.getTime()).toBeGreaterThan(Date.now());
  const invoiceAudit = await prisma.auditLog.findFirst({
    where: { action: "invoice.created", entityId: invoice!.id },
  });
  expect(invoiceAudit?.actorId).toBe(session.user.id);

  await page.getByRole("tab", { name: "Links", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create payment link" })).toBeVisible();
  await page.getByLabel("Amount (stroops)").fill("25000000");
  await page.getByLabel("Asset contract").fill(ASSET_CONTRACT_ID);
  await page.getByLabel("Expires in (days)").fill("5");
  await page.getByLabel("Maximum payments").fill("3");
  await page.getByLabel("Description").fill("E2E 68 payment link description");
  await page.getByRole("button", { name: "Create payment link", exact: true }).click();

  const linkNotice = page.getByText(
    /Payment link created: http:\/\/localhost:3100\/\?link=[a-z0-9-]+/,
  );
  await expect(linkNotice).toBeVisible();
  const slug = /[?&]link=([a-z0-9-]+)/.exec((await linkNotice.textContent()) ?? "")?.[1];
  expect(slug).toBeTruthy();
  await expect(page.getByRole("cell", { name: slug!, exact: true })).toBeVisible();

  const link = await prisma.paymentLink.findUnique({ where: { slug: slug! } });
  expect(link).not.toBeNull();
  expect(link).toMatchObject({
    merchantId: merchant.id,
    token: ASSET_CONTRACT_ID,
    amount: 25_000_000n,
    description: "E2E 68 payment link description",
    maxUses: 3,
    uses: 0,
    active: true,
  });
  expect(link!.expiresAt).not.toBeNull();
  expect(link!.expiresAt!.getTime()).toBeGreaterThan(Date.now());
});

test("pays an invoice through public checkout with the stub network", async ({ page }) => {
  const merchant = await seedMerchant({
    name: CHECKOUT_MERCHANT_NAME,
    ownerAddress: MERCHANT_WALLET.address,
    registryId: 6802n,
    status: "ACTIVE",
    website: "https://checkout.example",
  });
  const invoice = await prisma.invoice.create({
    data: {
      number: CHECKOUT_INVOICE_NUMBER,
      merchantId: merchant.id,
      token: ASSET_CONTRACT_ID,
      amount: 10_000_000n,
      memo: "E2E 68 checkout memo",
      status: "OPEN",
      dueAt: new Date(Date.now() + 86_400_000),
    },
  });

  await installMockWallet(page, PAYER_WALLET);
  await page.goto(`${CHECKOUT_URL}/?invoice=${encodeURIComponent(CHECKOUT_INVOICE_NUMBER)}`);

  await expect(page.getByText(CHECKOUT_MERCHANT_NAME)).toBeVisible();
  await expect(page.getByText("OPEN", { exact: true })).toBeVisible();
  await expect(page.getByText("checkout.example")).toBeVisible();
  await expect(
    page.getByText(`Scan to open invoice ${CHECKOUT_INVOICE_NUMBER} on a phone.`),
  ).toBeVisible();
  await expect(page.locator(".checkout-amount")).toHaveText("1");
  await expect(page.getByText("Platform fee (2.50%)")).toBeVisible();
  await expect(page.getByText("Merchant receives")).toBeVisible();
  await expect(page.getByText("0.025", { exact: true })).toBeVisible();
  await expect(page.getByText("0.975", { exact: true })).toBeVisible();
  await expect(page.getByText(CHECKOUT_INVOICE_NUMBER).first()).toBeVisible();

  await page.getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByText(PAYER_WALLET.address.slice(0, 8))).toBeVisible();
  const payButton = page.getByRole("button", { name: "Pay invoice" });
  await expect(payButton).toBeEnabled();
  await payButton.click();

  const confirmation = page.getByText(/Payment confirmed on chain: [0-9a-f]{64}/);
  await expect(confirmation).toBeVisible();
  const txHash = /[0-9a-f]{64}/.exec((await confirmation.textContent()) ?? "")?.[0];
  expect(txHash).toBeTruthy();
  await expect(page.getByText("PAID", { exact: true })).toBeVisible();
  await expect(page.getByText("Payment receipt")).toBeVisible();
  await expect(page.getByRole("link", { name: /Stellar Expert/ })).toHaveAttribute(
    "href",
    `https://stellar.expert/explorer/testnet/tx/${txHash}`,
  );

  const stored = await prisma.invoice.findUnique({
    where: { number: CHECKOUT_INVOICE_NUMBER },
    include: { payment: true },
  });
  expect(stored).not.toBeNull();
  expect(stored).toMatchObject({
    id: invoice.id,
    status: "PAID",
    txHash: txHash!,
  });
  expect(stored!.paidAt).not.toBeNull();
  expect(stored!.contractPaymentId).not.toBeNull();
  const payment = stored!.payment;
  expect(payment).not.toBeNull();
  expect(payment).toMatchObject({
    merchantId: merchant.id,
    payerAddress: PAYER_WALLET.address,
    token: ASSET_CONTRACT_ID,
    amount: 10_000_000n,
    fee: 250_000n,
    net: 9_750_000n,
    status: "SETTLED",
    memo: CHECKOUT_INVOICE_NUMBER,
    txHash: txHash!,
    contractMerchantId: 6802n,
  });
  expect(payment!.ledger).toBeGreaterThan(1000);
  expect(payment!.settledAt).not.toBeNull();

  const paidAudit = await prisma.auditLog.findFirst({
    where: { action: "invoice.paid", entityId: invoice.id },
  });
  expect(paidAudit).not.toBeNull();

  const publicResponse = await fetch(
    `${API_URL}/v1/invoices/public/${CHECKOUT_INVOICE_NUMBER}`,
  );
  expect(publicResponse.ok).toBe(true);
  const publicInvoice = (await publicResponse.json()) as {
    status: string;
    txHash: string;
    fee: string;
    net: string;
    merchantName: string;
  };
  expect(publicInvoice).toMatchObject({
    status: "PAID",
    txHash: txHash!,
    fee: "250000",
    net: "9750000",
    merchantName: CHECKOUT_MERCHANT_NAME,
  });

  const stubHealth = (await (await fetch("http://127.0.0.1:4200/health")).json()) as {
    transactions: number;
    events: number;
  };
  expect(stubHealth.transactions).toBeGreaterThanOrEqual(1);
  expect(stubHealth.events).toBeGreaterThanOrEqual(1);
});

test("redeems a public payment link into a fresh invoice", async ({ page }) => {
  const merchant = await seedMerchant({
    name: PAYMENT_LINK_MERCHANT_NAME,
    ownerAddress: MERCHANT_WALLET.address,
    registryId: 6803n,
    status: "ACTIVE",
  });
  const link = await prisma.paymentLink.create({
    data: {
      merchantId: merchant.id,
      slug: PAYMENT_LINK_SLUG,
      token: ASSET_CONTRACT_ID,
      amount: 5_000_000n,
      description: "E2E 68 public link description",
      active: true,
      maxUses: 2,
      uses: 0,
    },
  });

  await page.goto(`${CHECKOUT_URL}/?link=${PAYMENT_LINK_SLUG}`);
  await expect(page.getByText(PAYMENT_LINK_MERCHANT_NAME)).toBeVisible();
  await expect(page.getByText("E2E 68 public link description")).toBeVisible();
  await expect(page.getByText("Payment link", { exact: true })).toBeVisible();
  await expect(page.locator(".checkout-amount")).toHaveText("0.5");
  await expect(page.getByText("2 / 2")).toBeVisible();
  const continueButton = page.getByRole("button", { name: "Continue to payment" });
  await expect(continueButton).toBeEnabled();
  await continueButton.click();

  await page.waitForURL(/[?&]invoice=INV-/);
  const invoiceNumber = new URL(page.url()).searchParams.get("invoice");
  expect(invoiceNumber).toBeTruthy();
  await expect(page.getByText("OPEN", { exact: true })).toBeVisible();
  await expect(page.locator(".checkout-amount")).toHaveText("0.5");
  await expect(page.getByText(invoiceNumber!).first()).toBeVisible();

  const updatedLink = await prisma.paymentLink.findUnique({ where: { id: link.id } });
  expect(updatedLink?.uses).toBe(1);
  const invoice = await prisma.invoice.findUnique({ where: { number: invoiceNumber! } });
  expect(invoice).not.toBeNull();
  expect(invoice).toMatchObject({
    merchantId: merchant.id,
    paymentLinkId: link.id,
    token: ASSET_CONTRACT_ID,
    amount: 5_000_000n,
    status: "OPEN",
  });
  expect(invoice!.dueAt.getTime()).toBeGreaterThan(Date.now());
  const redeemedAudit = await prisma.auditLog.findFirst({
    where: { action: "payment_link.redeemed", entityId: link.id },
  });
  expect(redeemedAudit).not.toBeNull();
});

test("operator approves a pending merchant and resolves an indexer failure", async ({
  page,
}) => {
  await registerUser(OPERATOR_EMAIL);
  const operator = await prisma.user.update({
    where: { email: OPERATOR_EMAIL },
    data: { role: "OPERATOR" },
  });
  const operatorSession = await loginUser(OPERATOR_EMAIL);
  expect(operatorSession.user.role).toBe("OPERATOR");
  const pendingMerchant = await seedMerchant({
    name: PENDING_MERCHANT_NAME,
    ownerAddress: PENDING_MERCHANT_OWNER.address,
    registryId: null,
    status: "PENDING",
  });
  await prisma.indexerCheckpoint.create({
    data: {
      contractId: INDEXER_CONTRACT_ID,
      lastLedger: INDEXER_CHECKPOINT_LEDGER,
      cursor: "0",
    },
  });
  const failure = await prisma.indexerFailure.create({
    data: {
      contractId: INDEXER_CONTRACT_ID,
      eventIndex: INDEXER_FAILURE_EVENT_INDEX,
      txHash: INDEXER_FAILURE_TX_HASH,
      ledger: INDEXER_FAILURE_LEDGER,
      kind: "payment",
      reason: INDEXER_FAILURE_REASON,
      attempts: 1,
      projection: { note: "e2e" },
    },
  });

  await page.goto(ADMIN_URL);
  await expect(page.getByRole("heading", { name: "Operator sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(OPERATOR_EMAIL);
  await page.getByLabel("Password").fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Platform administration" })).toBeVisible();
  await expect(page.getByText("ok", { exact: true })).toBeVisible();
  await expect(page.getByText("Contracts configured")).toBeVisible();
  const merchantRow = page.locator("tbody tr", { hasText: PENDING_MERCHANT_NAME });
  await expect(merchantRow).toBeVisible();
  await expect(merchantRow.getByText("PENDING", { exact: true })).toBeVisible();
  await merchantRow.getByRole("button", { name: "Approve" }).click();

  await expect(
    page.getByText("Merchant approved in the API. No on-chain registry is configured."),
  ).toBeVisible();
  await expect(merchantRow.getByText("ACTIVE", { exact: true })).toBeVisible();
  await expect(merchantRow.getByRole("button", { name: "Suspend" })).toBeVisible();

  const approved = await prisma.merchant.findUnique({ where: { id: pendingMerchant.id } });
  expect(approved?.status).toBe("ACTIVE");
  const merchantAudit = await prisma.auditLog.findFirst({
    where: { action: "merchant.active", entityId: pendingMerchant.id },
  });
  expect(merchantAudit?.actorId).toBe(operator.id);

  const adminResponse = await fetch(`${API_URL}/v1/admin/merchants`, {
    headers: { authorization: `Bearer ${operatorSession.accessToken}` },
  });
  expect(adminResponse.ok).toBe(true);
  const adminData = (await adminResponse.json()) as {
    items: Array<{ id: string; status: string }>;
  };
  expect(adminData.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: pendingMerchant.id, status: "ACTIVE" }),
    ]),
  );

  await page.getByRole("tab", { name: "Indexer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Indexer status" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Indexer checkpoints table" })
      .getByText(String(INDEXER_CHECKPOINT_LEDGER)),
  ).toBeVisible();
  await expect(page.getByText(INDEXER_FAILURE_REASON)).toBeVisible();
  const failureRow = page.locator("tbody tr", { hasText: INDEXER_FAILURE_REASON });
  await failureRow.getByRole("button", { name: "Mark resolved" }).click();
  await expect(page.getByText(INDEXER_FAILURE_REASON)).toHaveCount(0);

  const resolved = await prisma.indexerFailure.findUnique({ where: { id: failure.id } });
  expect(resolved?.resolvedAt).not.toBeNull();
  expect(resolved?.reason).toBe(INDEXER_FAILURE_REASON);
  expect(resolved?.resolutionNote).toBeNull();
  const failureAudit = await prisma.auditLog.findFirst({
    where: { action: "indexer.failure.resolve", entityId: failure.id },
  });
  expect(failureAudit?.actorId).toBe(operator.id);
  expect(failureAudit?.metadata).toMatchObject({
    contractId: INDEXER_CONTRACT_ID,
    txHash: INDEXER_FAILURE_TX_HASH,
  });

  const failuresResponse = await fetch(`${API_URL}/v1/admin/indexer/failures`, {
    headers: { authorization: `Bearer ${operatorSession.accessToken}` },
  });
  expect(failuresResponse.ok).toBe(true);
  const failuresData = (await failuresResponse.json()) as {
    items: Array<{ id: string }>;
  };
  expect(failuresData.items.map((item) => item.id)).not.toContain(failure.id);
});

test("surfaces validation and authorization errors across the apps", async ({ page }) => {
  const nonOperator = await registerUser(NON_OPERATOR_EMAIL);
  const forbidden = await fetch(`${API_URL}/v1/admin/merchants`, {
    headers: { authorization: `Bearer ${nonOperator.accessToken}` },
  });
  expect(forbidden.status).toBe(403);

  const pausedMerchant = await seedMerchant({
    name: "E2E 68 Paused Link Store",
    ownerAddress: MERCHANT_WALLET.address,
    registryId: 6804n,
    status: "ACTIVE",
  });
  await prisma.paymentLink.create({
    data: {
      merchantId: pausedMerchant.id,
      slug: PAUSED_LINK_SLUG,
      token: ASSET_CONTRACT_ID,
      amount: 5_000_000n,
      description: "E2E 68 paused link",
      active: false,
      uses: 0,
    },
  });

  await page.goto(CHECKOUT_URL);
  await page.getByLabel("Invoice number").fill("INV-DOES-NOT-EXIST-68");
  await page.getByRole("button", { name: "Find invoice" }).click();
  await expect(page.getByText(/invoice not found/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay invoice" })).toHaveCount(0);
  await expect(page.getByText("Payment receipt")).toHaveCount(0);

  await page.goto(`${CHECKOUT_URL}/?link=${PAUSED_LINK_SLUG}`);
  await expect(page.getByText(/no longer accepting payments/i)).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue to payment" })).toBeDisabled();

  await page.goto(MERCHANT_URL);
  await expect(page.getByRole("heading", { name: "Merchant sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(`e2e-68-missing-${Date.now()}@example.test`);
  await page.getByLabel("Password").fill("wrong-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(/invalid email or password/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Merchant operations" })).toHaveCount(0);

  await page.goto(ADMIN_URL);
  await expect(page.getByRole("heading", { name: "Operator sign in" })).toBeVisible();
  await page.getByLabel("Email").fill(NON_OPERATOR_EMAIL);
  await page.getByLabel("Password").fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(/does not have operator access/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Platform administration" })).toHaveCount(0);
});
