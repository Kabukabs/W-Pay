// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetRecord, PublicInvoiceRecord } from "@wpay/types";
import { App } from "./app";

const INVOICE_NUMBER = "INV-202612-A1B2C3D4E5F60718";
const API_URL = "http://localhost:4100";
const CHECKOUT_URL = "http://localhost:3100";

const asset: AssetRecord = {
  network: "testnet",
  token: "native",
  code: "XLM",
  issuer: null,
  contractId: null,
  type: "native",
  decimals: 7,
  verified: true,
  riskLevel: "low",
  trustlineRequired: false,
  label: "Stellar Lumens",
};

const invoice: PublicInvoiceRecord = {
  id: "inv_mobile_unit",
  number: INVOICE_NUMBER,
  merchantId: "mer_mobile",
  token: "native",
  amount: "123450000",
  memo: "Order 42",
  reference: "Order 42",
  status: "OPEN",
  dueAt: "2026-12-31T12:00:00.000Z",
  paidAt: null,
  paymentId: null,
  contractInvoiceId: null,
  contractPaymentId: null,
  txHash: null,
  customerEmail: null,
  createdAt: "2026-12-01T12:00:00.000Z",
  merchantName: "Blue Bottle Coffee",
  merchantWebsite: "https://bluebottle.example",
  merchantDescription: "Roastery and cafe",
  feeBps: 250,
  fee: "3086250",
  net: "120363750",
  asset,
  paymentLinkId: null,
};

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function setClipboard(value: { writeText: (text: string) => Promise<void> } | undefined): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value,
  });
}

function submitInvoiceNumber(value: string): void {
  const input = screen.getByLabelText("Invoice number");
  fireEvent.change(input, { target: { value } });
  const form = document.querySelector("form");
  if (!form) throw new Error("lookup form is missing");
  fireEvent.submit(form);
}

function lastFetchUrl(): string {
  const call = fetchMock.mock.calls.at(-1);
  return String(call?.[0]);
}

beforeEach(() => {
  vi.stubEnv("VITE_API_URL", API_URL);
  vi.stubEnv("VITE_CHECKOUT_URL", CHECKOUT_URL);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  window.history.replaceState(null, "", "/");
  setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: vi.fn(() => true),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("mobile invoice lookup app", () => {
  it("renders the empty lookup state and validates the invoice number before calling the API", () => {
    render(<App />);

    expect(screen.queryByRole("button", { name: "Copy payment link" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/Read-only invoice lookup/)).toBeTruthy();

    submitInvoiceNumber("");
    expect(screen.getByText("Enter an invoice number.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    submitInvoiceNumber("INV-2026-A1B2C3");
    expect(screen.getByText(/valid invoice number/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a loading state while the lookup is in flight and resolves the card when it finishes", async () => {
    let resolveFetch: ((response: Response) => void) | undefined;
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    render(<App />);

    submitInvoiceNumber(INVOICE_NUMBER.toLowerCase());
    const lookupButton = screen.getByRole("button", { name: "Look up" }) as HTMLButtonElement;

    await waitFor(() => expect(lookupButton.disabled).toBe(true));
    expect(lookupButton.getAttribute("aria-busy")).toBe("true");

    resolveFetch?.(jsonResponse(200, invoice));
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    expect(lookupButton.disabled).toBe(false);
    expect(screen.getByText("Blue Bottle Coffee")).toBeTruthy();
    expect(screen.getAllByText("12.345").length).toBeGreaterThan(0);
    expect(screen.getByText("OPEN", { exact: true })).toBeTruthy();
    expect(screen.getByText(/Order 42/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Look up" })).toBeTruthy();
  });

  it("uses the configured API origin, normalizes the invoice number, and copies the checkout link", async () => {
    vi.stubEnv("VITE_API_URL", `${API_URL}/`);
    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<App />);

    submitInvoiceNumber(` ${INVOICE_NUMBER.toLowerCase()} `);
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());

    expect(lastFetchUrl()).toBe(`${API_URL}/v1/invoices/public/${INVOICE_NUMBER}`);
    expect((screen.getByLabelText("Invoice number") as HTMLInputElement).value).toBe(
      INVOICE_NUMBER,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy payment link" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Link copied" })).toBeTruthy(),
    );
    expect(writeText).toHaveBeenCalledWith(`${CHECKOUT_URL}/?invoice=${INVOICE_NUMBER}`);
    expect(screen.getByText("Checkout link copied to the clipboard.")).toBeTruthy();
  });

  it("falls back to execCommand when the async clipboard is unavailable", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    setClipboard(undefined);
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });
    render(<App />);

    submitInvoiceNumber(INVOICE_NUMBER);
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy payment link" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Link copied" })).toBeTruthy(),
    );
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("reports a clipboard failure instead of claiming the link was copied", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    render(<App />);

    submitInvoiceNumber(INVOICE_NUMBER);
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy payment link" }));

    await waitFor(() =>
      expect(screen.getByText("clipboard is not available on this device")).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "Copy payment link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link copied" })).toBeNull();
  });

  it("shows an API error, hides the card, and recovers on the next lookup", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(404, { code: "NOT_FOUND", message: "Invoice was not found" }),
    );
    render(<App />);

    submitInvoiceNumber("INV-202612-BADBAD");
    await waitFor(() => expect(screen.getByText("Invoice was not found")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Copy payment link" })).toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    submitInvoiceNumber(INVOICE_NUMBER);
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    expect(screen.queryByText("Invoice was not found")).toBeNull();
  });

  it("maps a non-Error network failure to a generic lookup error", async () => {
    fetchMock.mockRejectedValueOnce("offline");
    render(<App />);

    submitInvoiceNumber(INVOICE_NUMBER);
    await waitFor(() => expect(screen.getByText("lookup failed")).toBeTruthy());
  });

  it("reads ?invoice= deep links, auto-looks up valid numbers, and rejects malformed links", async () => {
    window.history.replaceState(null, "", `/?invoice=${INVOICE_NUMBER.toLowerCase()}`);
    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    const { unmount } = render(<App />);

    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    expect(lastFetchUrl()).toBe(`${API_URL}/v1/invoices/public/${INVOICE_NUMBER}`);
    unmount();

    window.history.replaceState(null, "", "/?invoice=not-an-invoice");
    render(<App />);
    expect(screen.getByText(/not valid/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("surfaces checkout configuration errors and refuses to copy a link", async () => {
    vi.stubEnv("VITE_CHECKOUT_URL", "http://checkout.example.com");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<App />);

    expect(screen.getByText(/VITE_CHECKOUT_URL must use https/)).toBeTruthy();
    expect(screen.getByText(/Configuration required/)).toBeTruthy();

    submitInvoiceNumber(INVOICE_NUMBER);
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy payment link" }));

    await waitFor(() =>
      expect(screen.getAllByText(/VITE_CHECKOUT_URL must use https/).length).toBeGreaterThan(0),
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to localhost origins when no Vite environment is configured", async () => {
    vi.stubEnv("VITE_API_URL", "");
    vi.stubEnv("VITE_CHECKOUT_URL", "");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, invoice));
    render(<App />);

    submitInvoiceNumber(INVOICE_NUMBER);
    await waitFor(() => expect(screen.getByText(INVOICE_NUMBER)).toBeTruthy());
    expect(lastFetchUrl()).toBe(`http://localhost:4000/v1/invoices/public/${INVOICE_NUMBER}`);
  });
});
