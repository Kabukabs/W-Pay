import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  isConnected: vi.fn(),
  requestAccess: vi.fn(),
  getAddress: vi.fn(),
  getNetwork: vi.fn(),
  signTransaction: vi.fn(),
  signMessage: vi.fn(),
}));

vi.mock("@stellar/freighter-api", () => ({ ...sdk, default: undefined }));

import {
  connectFreighter,
  freighterAddress,
  freighterApi,
  freighterProvider,
  resolveApiBaseUrl,
  signMessageWithFreighter,
  signWithFreighter,
} from "./index";

const TESTNET = "Test SDF Network ; September 2015";

describe("resolveApiBaseUrl", () => {
  const original = process.env.NEXT_PUBLIC_API_URL;

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_API_URL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (original === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = original;
  });

  it("strips trailing slashes from explicit and environment URLs", () => {
    expect(resolveApiBaseUrl("https://api.example.com/")).toEqual({
      url: "https://api.example.com",
      error: null,
    });
    process.env.NEXT_PUBLIC_API_URL = "https://env.example.com/";
    expect(resolveApiBaseUrl()).toEqual({ url: "https://env.example.com", error: null });
  });

  it("falls back to localhost only for local browser origins", () => {
    expect(resolveApiBaseUrl()).toEqual({ url: "http://localhost:4000", error: null });
    vi.stubGlobal("window", { location: { hostname: "127.0.0.1" } });
    expect(resolveApiBaseUrl()).toEqual({ url: "http://localhost:4000", error: null });
  });

  it("fails closed for a non-local deployment without a configured URL", () => {
    vi.stubGlobal("window", { location: { hostname: "pay.example.com" } });
    const resolved = resolveApiBaseUrl(undefined, "VITE_API_URL");
    expect(resolved.url).toBe("https://configuration-required.invalid");
    expect(resolved.error).toMatch(/VITE_API_URL is not configured/);
  });
});

describe("Freighter browser helpers", () => {
  beforeEach(() => {
    for (const fn of Object.values(sdk)) fn.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("detects legacy injected providers and returns null outside the browser", () => {
    expect(freighterApi()).toBeNull();
    const legacy = { signTransaction: async () => ({ signedTxXdr: "xdr" }) };
    vi.stubGlobal("window", { freighterApi: legacy });
    expect(freighterApi()).toBe(legacy);
    vi.stubGlobal("window", { freighter: legacy });
    expect(freighterApi()).toBe(legacy);
  });

  it("connects legacy wallets using getAddress, getPublicKey, and string addresses", async () => {
    const base = { signTransaction: async () => ({ signedTxXdr: "xdr" }) };

    vi.stubGlobal("window", {
      freighter: { ...base, getAddress: async () => ({ address: "GADDRESS" }) },
    });
    await expect(connectFreighter()).resolves.toMatchObject({ address: "GADDRESS" });

    vi.stubGlobal("window", {
      freighter: { ...base, getAddress: async () => "GSTRING" },
    });
    await expect(freighterAddress()).resolves.toBe("GSTRING");

    vi.stubGlobal("window", {
      freighter: { ...base, getPublicKey: async () => "GPUBLIC" },
    });
    await expect(connectFreighter()).resolves.toMatchObject({ address: "GPUBLIC" });

    vi.stubGlobal("window", { freighter: base });
    await expect(connectFreighter()).rejects.toThrow(/did not return an address/);
  });

  it("checks the wallet network and signs transactions and messages", async () => {
    const legacy = {
      getAddress: async () => ({ address: "GADDRESS" }),
      getNetwork: async () => TESTNET,
      signTransaction: vi.fn(async () => ({ signedTxXdr: "signed-xdr" })),
    };
    vi.stubGlobal("window", { freighter: legacy });

    await expect(signWithFreighter("unsigned-xdr", TESTNET, "GADDRESS")).resolves.toBe(
      "signed-xdr",
    );
    expect(legacy.signTransaction).toHaveBeenCalledWith("unsigned-xdr", {
      networkPassphrase: TESTNET,
      address: "GADDRESS",
    });

    await expect(signMessageWithFreighter("hello", "GADDRESS")).rejects.toThrow(
      /cannot sign messages/,
    );

    const signingLegacy = {
      ...legacy,
      signMessage: vi.fn(async () => ({ signedMessage: "signed-message", signerAddress: "GADDRESS" })),
    };
    vi.stubGlobal("window", { freighter: signingLegacy });
    await expect(signMessageWithFreighter("hello", "GADDRESS")).resolves.toBe("signed-message");
    expect(signingLegacy.signMessage).toHaveBeenCalledWith("hello", { address: "GADDRESS" });
  });

  it("uses the official SDK when no legacy provider is injected", async () => {
    delete (globalThis as Record<string, unknown>).window;
    sdk.isConnected.mockResolvedValue({ isConnected: true });
    sdk.requestAccess.mockResolvedValue({ address: "GSDK" });
    sdk.getAddress.mockResolvedValue({ address: "GSDK" });
    sdk.getNetwork.mockResolvedValue({ network: "TESTNET", networkPassphrase: TESTNET });
    sdk.signTransaction.mockResolvedValue({ signedTxXdr: "sdk-signed" });
    sdk.signMessage.mockResolvedValue({ signedMessage: "sdk-message", signerAddress: "GSDK" });

    const provider = await freighterProvider();
    await expect(provider.getAddress?.()).resolves.toEqual({ address: "GSDK" });
    await expect(
      signWithFreighter("xdr", TESTNET, "GSDK"),
    ).resolves.toBe("sdk-signed");
    await expect(signMessageWithFreighter("hello", "GSDK")).resolves.toBe("sdk-message");

    sdk.isConnected.mockResolvedValueOnce({ isConnected: false });
    await expect(freighterProvider()).rejects.toThrow(/No Stellar wallet detected/);

    sdk.isConnected.mockRejectedValueOnce(new Error("missing"));
    await expect(freighterProvider()).rejects.toThrow(/No Stellar wallet detected/);

    sdk.requestAccess.mockResolvedValueOnce({ address: "", error: { message: "denied" } });
    await expect(freighterProvider({ requestAccess: true })).rejects.toThrow(/denied/);

    sdk.requestAccess.mockResolvedValueOnce({ address: "" });
    await expect(freighterProvider({ requestAccess: true })).rejects.toThrow(
      /did not return an address/,
    );
  });
});
