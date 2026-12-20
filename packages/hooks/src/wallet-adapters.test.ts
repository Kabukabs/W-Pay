import { afterEach, describe, expect, it, vi } from "vitest";
import {
  albedoAdapter,
  assertWalletNetwork,
  createDefaultRegistry,
  signMessageWithAdapter,
  signWithAdapter,
  WalletRegistry,
  WalletUnsupportedError,
  xBullAdapter,
  type WalletAdapter,
} from "./wallet-adapters";

const TESTNET = "Test SDF Network ; September 2015";
const MAINNET = "Public Global Stellar Network ; September 2015";
const FUTURENET = "Test SDF Future Network ; October 2022";

function fakeAdapter(overrides: Partial<WalletAdapter> = {}): WalletAdapter {
  return {
    id: "fake",
    name: "Fake",
    capabilities: { signMessage: true },
    isAvailable: () => true,
    connect: async () => ({ address: "GADDR" }),
    disconnect: async () => undefined,
    getNetwork: async () => TESTNET,
    signTransaction: vi.fn(async () => "signed"),
    signMessage: vi.fn(async () => "sig"),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assertWalletNetwork", () => {
  it("accepts a matching passphrase or alias and wallets that report nothing", () => {
    expect(() => assertWalletNetwork(TESTNET, TESTNET)).not.toThrow();
    expect(() => assertWalletNetwork("PUBLIC", MAINNET)).not.toThrow();
    expect(() => assertWalletNetwork(null, MAINNET)).not.toThrow();
  });

  it("rejects a mismatch, including Futurenet for Testnet", () => {
    expect(() => assertWalletNetwork("PUBLIC", TESTNET, "Fake")).toThrow(
      "Fake is on PUBLIC, but this transaction targets Testnet",
    );
    expect(() => assertWalletNetwork(FUTURENET, TESTNET)).toThrow(/targets Testnet/);
  });
});

describe("signWithAdapter", () => {
  it("signs when the wallet network matches", async () => {
    const adapter = fakeAdapter();
    await expect(signWithAdapter(adapter, "xdr", TESTNET, "GADDR")).resolves.toBe("signed");
    expect(adapter.signTransaction).toHaveBeenCalledWith("xdr", {
      networkPassphrase: TESTNET,
      address: "GADDR",
    });
  });

  it("refuses to sign on a network mismatch", async () => {
    const adapter = fakeAdapter({ getNetwork: async () => "PUBLIC" });
    await expect(signWithAdapter(adapter, "xdr", TESTNET)).rejects.toThrow(/Switch networks/);
    expect(adapter.signTransaction).not.toHaveBeenCalled();
  });

  it("still signs when the wallet cannot report its network", async () => {
    const adapter = fakeAdapter({
      getNetwork: async () => {
        throw new Error("no network call");
      },
    });
    await expect(signWithAdapter(adapter, "xdr", TESTNET)).resolves.toBe("signed");
  });

  it("surfaces a rejected signature", async () => {
    const adapter = fakeAdapter({
      signTransaction: async () => {
        throw new Error("User declined");
      },
    });
    await expect(signWithAdapter(adapter, "xdr", TESTNET)).rejects.toThrow("User declined");
  });
});

describe("signMessageWithAdapter", () => {
  it("reports unsupported message signing clearly", async () => {
    const adapter = fakeAdapter({ capabilities: { signMessage: false } });
    await expect(signMessageWithAdapter(adapter, "hi")).rejects.toBeInstanceOf(WalletUnsupportedError);
    await expect(signMessageWithAdapter(xBullAdapter, "hi")).rejects.toThrow(/sign in with email/);
  });

  it("delegates when supported", async () => {
    await expect(signMessageWithAdapter(fakeAdapter(), "hi", "GADDR")).resolves.toBe("sig");
  });
});

describe("WalletRegistry", () => {
  it("registers, looks up and filters adapters", () => {
    const registry = new WalletRegistry()
      .register(fakeAdapter())
      .register(fakeAdapter({ id: "off", isAvailable: () => false }));
    expect(registry.get("fake").name).toBe("Fake");
    expect(registry.available().map((a) => a.id)).toEqual(["fake"]);
    expect(() => registry.get("nope")).toThrow('Unknown wallet "nope"');
    expect(() => registry.register(fakeAdapter())).toThrow(/already registered/);
  });

  it("ships freighter, albedo and xbull by default", () => {
    expect(
      createDefaultRegistry()
        .list()
        .map((a) => a.id),
    ).toEqual(["freighter", "albedo", "xbull"]);
  });
});

describe("browser adapters", () => {
  it("connects and signs through Albedo with the matching network", async () => {
    const tx = vi.fn(async () => ({ signed_envelope_xdr: "albedo-signed" }));
    vi.stubGlobal("window", { albedo: { publicKey: async () => ({ pubkey: "GALB" }), tx } });
    await expect(albedoAdapter.connect()).resolves.toEqual({ address: "GALB" });
    await expect(signWithAdapter(albedoAdapter, "xdr", MAINNET, "GALB")).resolves.toBe("albedo-signed");
    expect(tx).toHaveBeenCalledWith({ xdr: "xdr", network: "public", pubkey: "GALB", submit: false });
    await expect(signWithAdapter(albedoAdapter, "xdr", FUTURENET)).rejects.toThrow(/only supports/);
  });

  it("maps an Albedo rejection to an Error", async () => {
    vi.stubGlobal("window", {
      albedo: {
        publicKey: async () => {
          throw { message: "User rejected" };
        },
      },
    });
    await expect(albedoAdapter.connect()).rejects.toThrow("User rejected");
  });

  it("is unavailable without the xBull extension and connects with it", async () => {
    vi.stubGlobal("window", {});
    expect(xBullAdapter.isAvailable()).toBe(false);
    await expect(xBullAdapter.connect()).rejects.toThrow(/not installed/);

    const signXDR = vi.fn(async () => "xbull-signed");
    vi.stubGlobal("window", {
      xBullSDK: { connect: async () => ({}), getPublicKey: async () => "GXB", signXDR },
    });
    expect(xBullAdapter.isAvailable()).toBe(true);
    await expect(xBullAdapter.connect()).resolves.toEqual({ address: "GXB" });
    await expect(signWithAdapter(xBullAdapter, "xdr", TESTNET, "GXB")).resolves.toBe("xbull-signed");
    expect(signXDR).toHaveBeenCalledWith("xdr", { network: TESTNET, publicKey: "GXB" });
  });
});
