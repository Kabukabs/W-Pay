/**
 * Pluggable wallet adapters.
 *
 * Every wallet implements `WalletAdapter`, and apps talk to the registry
 * instead of a specific extension. Freighter is one adapter built on the
 * existing helpers in `./freighter`; Albedo and xBull are scaffolds on their
 * browser globals. Capability flags say what a wallet cannot do, so callers
 * can fall back (for example to email login when message signing is missing)
 * rather than branching on wallet names.
 *
 * To add a wallet: implement `WalletAdapter`, report the network it is on (or
 * `null` if it cannot), and register it in `createDefaultRegistry`.
 */
import {
  connectFreighter,
  freighterProvider,
  signMessageWithFreighter,
  signWithFreighter,
} from "./freighter";

export interface WalletCapabilities {
  /** SEP-53 message signing, needed for wallet login. */
  signMessage: boolean;
}

export interface SignTransactionOptions {
  networkPassphrase: string;
  address?: string;
}

export interface WalletAdapter {
  readonly id: string;
  readonly name: string;
  readonly capabilities: WalletCapabilities;
  isAvailable(): boolean;
  connect(): Promise<{ address: string }>;
  disconnect(): Promise<void>;
  /** Passphrase or alias (TESTNET, PUBLIC) the wallet reports, null if it cannot say. */
  getNetwork(): Promise<string | null>;
  signTransaction(xdr: string, options: SignTransactionOptions): Promise<string>;
  /** Only call when `capabilities.signMessage` is true. */
  signMessage(message: string, address?: string): Promise<string>;
}

export class WalletUnsupportedError extends Error {
  constructor(wallet: string, feature: string) {
    super(`${wallet} does not support ${feature}. Use another wallet or sign in with email.`);
    this.name = "WalletUnsupportedError";
  }
}

const TESTNET = "Test SDF Network ; September 2015";
const MAINNET = "Public Global Stellar Network ; September 2015";
const FUTURENET = "Test SDF Future Network ; October 2022";

// Exact aliases only: substring matching would accept Futurenet for Testnet.
const NETWORKS: Record<string, { label: string; aliases: string[] }> = {
  [TESTNET]: { label: "Testnet", aliases: ["TESTNET"] },
  [MAINNET]: { label: "Mainnet", aliases: ["PUBLIC", "MAINNET"] },
  [FUTURENET]: { label: "Futurenet", aliases: ["FUTURENET"] },
};

/**
 * Refuses to sign when a wallet reports a network other than the one the
 * transaction targets. Same rule for every adapter. A wallet that cannot
 * report its network (`null`) is left to enforce it itself.
 */
export function assertWalletNetwork(
  reported: string | null | undefined,
  expectedPassphrase: string,
  walletName = "Wallet",
): void {
  if (!reported) return;
  const known = NETWORKS[expectedPassphrase];
  const normalized = reported.trim().toUpperCase();
  if (reported === expectedPassphrase || known?.aliases.includes(normalized)) return;
  throw new Error(
    `${walletName} is on ${reported}, but this transaction targets ${known?.label ?? expectedPassphrase}. Switch networks in ${walletName} and retry.`,
  );
}

/** Network guard plus signing, shared by every adapter. */
export async function signWithAdapter(
  adapter: WalletAdapter,
  xdr: string,
  networkPassphrase: string,
  address?: string,
): Promise<string> {
  let reported: string | null = null;
  try {
    reported = await adapter.getNetwork();
  } catch {
    // an adapter that cannot read its network enforces it itself
  }
  assertWalletNetwork(reported, networkPassphrase, adapter.name);
  return adapter.signTransaction(xdr, { networkPassphrase, address });
}

export async function signMessageWithAdapter(
  adapter: WalletAdapter,
  message: string,
  address?: string,
): Promise<string> {
  if (!adapter.capabilities.signMessage) {
    throw new WalletUnsupportedError(adapter.name, "message signing");
  }
  return adapter.signMessage(message, address);
}

export class WalletRegistry {
  private readonly adapters = new Map<string, WalletAdapter>();

  register(adapter: WalletAdapter): this {
    if (this.adapters.has(adapter.id)) throw new Error(`Wallet "${adapter.id}" is already registered`);
    this.adapters.set(adapter.id, adapter);
    return this;
  }

  get(id: string): WalletAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error(`Unknown wallet "${id}"`);
    return adapter;
  }

  list(): WalletAdapter[] {
    return [...this.adapters.values()];
  }

  available(): WalletAdapter[] {
    return this.list().filter((adapter) => adapter.isAvailable());
  }
}

function browserGlobal<T>(name: string): T | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as Record<string, T | undefined>)[name];
}

function asError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error;
  const message = (error as { message?: unknown } | null)?.message;
  return new Error(typeof message === "string" && message ? message : fallback);
}

export const freighterAdapter: WalletAdapter = {
  id: "freighter",
  name: "Freighter",
  capabilities: { signMessage: true },
  // The extension is detected on connect, so passive checks never open a popup.
  isAvailable: () => typeof window !== "undefined",
  connect: async () => ({ address: (await connectFreighter()).address }),
  disconnect: async () => undefined,
  async getNetwork() {
    const wallet = await freighterProvider();
    const network = await wallet.getNetwork?.();
    if (!network) return null;
    return typeof network === "string" ? network : (network.networkPassphrase ?? network.network ?? null);
  },
  signTransaction: (xdr, options) => signWithFreighter(xdr, options.networkPassphrase, options.address),
  signMessage: (message, address) => signMessageWithFreighter(message, address),
};

interface AlbedoApi {
  publicKey(): Promise<{ pubkey: string }>;
  tx(params: {
    xdr: string;
    network: "public" | "testnet";
    pubkey?: string;
    submit?: boolean;
  }): Promise<{ signed_envelope_xdr: string }>;
}

function albedoNetwork(networkPassphrase: string): "public" | "testnet" {
  if (networkPassphrase === MAINNET) return "public";
  if (networkPassphrase === TESTNET) return "testnet";
  throw new Error("Albedo only supports Mainnet and Testnet.");
}

/** Albedo signs in a popup. Message signing is left off until its response format is mapped to SEP-53. */
export const albedoAdapter: WalletAdapter = {
  id: "albedo",
  name: "Albedo",
  capabilities: { signMessage: false },
  isAvailable: () => typeof window !== "undefined",
  async connect() {
    const albedo = browserGlobal<AlbedoApi>("albedo");
    if (!albedo) throw new Error("Albedo is not loaded. Load the Albedo SDK and retry.");
    try {
      return { address: (await albedo.publicKey()).pubkey };
    } catch (error) {
      throw asError(error, "Albedo connection was rejected");
    }
  },
  disconnect: async () => undefined,
  // Albedo takes the network per request, so there is nothing to compare.
  getNetwork: async () => null,
  async signTransaction(xdr, options) {
    const albedo = browserGlobal<AlbedoApi>("albedo");
    if (!albedo) throw new Error("Albedo is not loaded. Load the Albedo SDK and retry.");
    const network = albedoNetwork(options.networkPassphrase);
    try {
      const result = await albedo.tx({ xdr, network, pubkey: options.address, submit: false });
      return result.signed_envelope_xdr;
    } catch (error) {
      throw asError(error, "Albedo signing was rejected");
    }
  },
  async signMessage() {
    throw new WalletUnsupportedError("Albedo", "message signing");
  },
};

interface XBullApi {
  connect(permissions: { canRequestPublicKey: boolean; canRequestSign: boolean }): Promise<unknown>;
  getPublicKey(): Promise<string>;
  signXDR(xdr: string, options: { network?: string; publicKey?: string }): Promise<string>;
}

export const xBullAdapter: WalletAdapter = {
  id: "xbull",
  name: "xBull",
  capabilities: { signMessage: false },
  isAvailable: () => browserGlobal<XBullApi>("xBullSDK") !== undefined,
  async connect() {
    const xbull = browserGlobal<XBullApi>("xBullSDK");
    if (!xbull) throw new Error("xBull is not installed. Install the xBull extension and retry.");
    try {
      await xbull.connect({ canRequestPublicKey: true, canRequestSign: true });
      return { address: await xbull.getPublicKey() };
    } catch (error) {
      throw asError(error, "xBull connection was rejected");
    }
  },
  disconnect: async () => undefined,
  getNetwork: async () => null,
  async signTransaction(xdr, options) {
    const xbull = browserGlobal<XBullApi>("xBullSDK");
    if (!xbull) throw new Error("xBull is not installed. Install the xBull extension and retry.");
    try {
      return await xbull.signXDR(xdr, {
        network: options.networkPassphrase,
        publicKey: options.address,
      });
    } catch (error) {
      throw asError(error, "xBull signing was rejected");
    }
  },
  async signMessage() {
    throw new WalletUnsupportedError("xBull", "message signing");
  },
};

export function createDefaultRegistry(): WalletRegistry {
  return new WalletRegistry().register(freighterAdapter).register(albedoAdapter).register(xBullAdapter);
}
