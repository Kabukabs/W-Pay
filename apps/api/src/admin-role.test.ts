import { describe, expect, it } from "vitest";
import { resolveEffectiveRole } from "./common";

const ADDRESS = "GADMINADDRESSXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
const walletUser = (role: string) => ({
  role,
  email: "wallet_GADMINADDRESSXX@wpay.local",
  stellarAddress: ADDRESS,
});

describe("resolveEffectiveRole", () => {
  it("makes a listed address admin while it stays on the allowlist", () => {
    expect(resolveEffectiveRole(walletUser("USER"), [ADDRESS])).toBe("ADMIN");
    expect(resolveEffectiveRole(walletUser("ADMIN"), [ADDRESS])).toBe("ADMIN");
  });

  it("ignores a stored admin promotion once the address is removed", () => {
    expect(resolveEffectiveRole(walletUser("ADMIN"), [])).toBe("USER");
    expect(resolveEffectiveRole(walletUser("ADMIN"))).toBe("USER");
  });

  it("keeps the stored role for email accounts such as the seeded admin", () => {
    const seeded = { role: "ADMIN", email: "admin@example.com", stellarAddress: null };
    expect(resolveEffectiveRole(seeded, [])).toBe("ADMIN");
    expect(resolveEffectiveRole({ ...seeded, email: "admin@wpay.local" }, [])).toBe("ADMIN");
    expect(resolveEffectiveRole({ ...seeded, role: "MERCHANT" }, [])).toBe("MERCHANT");
  });

  it("lets an allowlisted address on an email account act as admin", () => {
    const linked = { role: "USER", email: "owner@example.com", stellarAddress: ADDRESS };
    expect(resolveEffectiveRole(linked, [ADDRESS])).toBe("ADMIN");
    expect(resolveEffectiveRole(linked, [])).toBe("USER");
  });
});
