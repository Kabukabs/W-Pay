import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

/** Runs axe and fails on serious or critical violations with no allowlist. */
export async function expectNoSeriousA11yViolations(page: Page, state: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const serious = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(
    serious.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target),
    })),
    `serious/critical axe violations in ${state}`,
  ).toEqual([]);
}

/** Fails if the document itself scrolls horizontally, even by a fraction of a pixel. */
export async function expectNoHorizontalOverflow(page: Page, context = "page"): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const root = document.documentElement;
          return Math.max(root.scrollWidth, document.body.scrollWidth) - root.clientWidth;
        }),
      { message: `${context} must not overflow the viewport horizontally` },
    )
    .toBeLessThanOrEqual(1);
}

/**
 * Checks that a control is visible, has a large enough touch target and can be
 * scrolled fully inside the horizontal viewport without being clipped.
 */
export async function expectTouchTarget(
  locator: Locator,
  name: string,
  minSize = 44,
): Promise<void> {
  await expect(locator, `${name} should be visible`).toBeVisible();
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${name} should have a bounding box`).not.toBeNull();
  const viewport = locator.page().viewportSize();
  expect(viewport, "test must run in a sized viewport").not.toBeNull();
  expect(box!.x, `${name} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${name} right edge`).toBeLessThanOrEqual(
    viewport!.width + 1,
  );
  expect(box!.width, `${name} width`).toBeGreaterThanOrEqual(minSize - 0.5);
  expect(box!.height, `${name} height`).toBeGreaterThanOrEqual(minSize - 0.5);
}

/** Verifies every table is wrapped in a focusable horizontal-scroll region. */
export async function expectAccessibleTableRegions(page: Page): Promise<void> {
  const tables = page.locator("table.wp-table");
  await expect(tables.first(), "expected at least one dashboard table").toBeVisible();
  const tableCount = await tables.count();
  const regions = page.locator(".wp-table-wrap");
  await expect(regions, "every table needs a responsive scroll wrapper").toHaveCount(tableCount);
  for (let index = 0; index < tableCount; index += 1) {
    const region = regions.nth(index);
    await expect(region).toHaveAttribute("role", "region");
    await expect(region).toHaveAttribute("tabindex", "0");
    await expect(region).toHaveAttribute("aria-label", /table/i);
    await expect(tables.nth(index)).toBeVisible();
    const overflowX = await region.evaluate((element) => getComputedStyle(element).overflowX);
    expect(["auto", "scroll"]).toContain(overflowX);
  }
}

export async function installMockWallet(page: Page, address: string): Promise<void> {
  await page.addInitScript(({ walletAddress }) => {
    (window as unknown as { freighter: unknown }).freighter = {
      getAddress: async () => ({ address: walletAddress }),
      getNetwork: async () => ({
        network: "TESTNET",
        networkPassphrase: "Test SDF Network ; September 2015",
      }),
      signTransaction: async (xdr: string) => ({ signedTxXdr: xdr }),
    };
  }, { walletAddress: address });
}
