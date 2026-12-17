import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ROLES_KEY, Roles, RolesGuard, type AuthUser } from "../common";
import { AdminController, SettlementsController, TreasuryController } from "./platform";
import { SettlementAutomationController } from "../settlement.controller";

function user(role: AuthUser["role"]): AuthUser {
  return {
    id: `u_${role}`,
    email: `${role.toLowerCase()}@example.com`,
    role,
    stellarAddress: null,
    scopedMerchantId: null,
    viaApiKey: false,
  };
}

function context(handler: Function, owner: Function, actor?: AuthUser): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => owner,
    switchToHttp: () => ({
      getRequest: () => ({ user: actor }),
    }),
  } as unknown as ExecutionContext;
}

class Samples {
  @Roles("ADMIN")
  admin(): void {}

  @Roles("OPERATOR")
  operator(): void {}

  open(): void {}
}

describe("RolesGuard", () => {
  const guard = new RolesGuard(new Reflector());

  it("allows routes without role metadata", () => {
    expect(guard.canActivate(context(Samples.prototype.open, Samples, user("USER")))).toBe(true);
    expect(guard.canActivate(context(Samples.prototype.open, Samples, undefined))).toBe(true);
  });

  it("allows ADMIN on both ADMIN and OPERATOR routes", () => {
    expect(guard.canActivate(context(Samples.prototype.admin, Samples, user("ADMIN")))).toBe(true);
    expect(guard.canActivate(context(Samples.prototype.operator, Samples, user("ADMIN")))).toBe(true);
  });

  it("allows OPERATOR on OPERATOR routes and rejects ADMIN-only routes", () => {
    expect(guard.canActivate(context(Samples.prototype.operator, Samples, user("OPERATOR")))).toBe(true);
    expect(() => guard.canActivate(context(Samples.prototype.admin, Samples, user("OPERATOR")))).toThrow(
      ForbiddenException,
    );
  });

  it("rejects USER, MERCHANT and anonymous callers on staff routes", () => {
    for (const actor of [user("USER"), user("MERCHANT")]) {
      expect(() => guard.canActivate(context(Samples.prototype.operator, Samples, actor))).toThrow(
        ForbiddenException,
      );
    }
    expect(guard.canActivate(context(Samples.prototype.operator, Samples, undefined))).toBe(false);
  });
});

function rolesOf(owner: Function, method: string): string[] | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(owner.prototype, method);
  return Reflect.getMetadata(ROLES_KEY, descriptor!.value as Function) as string[] | undefined;
}

describe("role metadata matrix", () => {
  it("marks emergency controls and replay as ADMIN-only", () => {
    expect(rolesOf(AdminController, "pause")).toEqual(["ADMIN"]);
    expect(rolesOf(AdminController, "unpause")).toEqual(["ADMIN"]);
    expect(rolesOf(AdminController, "replayIndexer")).toEqual(["ADMIN"]);
  });

  it("lets OPERATOR read audit logs, merchants and indexer status, and resolve failures", () => {
    expect(rolesOf(AdminController, "auditLogs")).toEqual(["OPERATOR"]);
    expect(rolesOf(AdminController, "merchants")).toEqual(["OPERATOR"]);
    expect(rolesOf(AdminController, "indexerStatus")).toEqual(["OPERATOR"]);
    expect(rolesOf(AdminController, "indexerFailures")).toEqual(["OPERATOR"]);
    expect(rolesOf(AdminController, "resolveIndexerFailure")).toEqual(["OPERATOR"]);
    expect(rolesOf(AdminController, "indexerConsistency")).toEqual(["OPERATOR"]);
  });

  it("keeps settlement batch preparation operator-accessible and cancellation ADMIN-only", () => {
    expect(rolesOf(TreasuryController, "overview")).toBeUndefined();
    expect(rolesOf(TreasuryController, "withdraw")).toEqual(["ADMIN"]);
    expect(rolesOf(SettlementsController, "createBatch")).toEqual(["OPERATOR"]);
    expect(rolesOf(SettlementsController, "link")).toEqual(["OPERATOR"]);
    expect(rolesOf(SettlementsController, "intents")).toEqual(["OPERATOR"]);
    expect(rolesOf(SettlementsController, "executeIntent")).toEqual(["OPERATOR"]);
    expect(rolesOf(SettlementsController, "cancelIntent")).toEqual(["ADMIN"]);
    expect(rolesOf(SettlementAutomationController, "run")).toEqual(["OPERATOR"]);
    expect(rolesOf(SettlementAutomationController, "retry")).toEqual(["ADMIN"]);
  });
});
