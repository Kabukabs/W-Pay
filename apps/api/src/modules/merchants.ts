import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  CreateMerchantSchema,
  MerchantListQuerySchema,
  UpdateMerchantSchema,
  UpdateMerchantSettlementSchema,
  type CreateMerchantInput,
  type MerchantListQuery,
  type MerchantRecord,
  type TransactionIntent,
  type UpdateMerchantInput,
  type UpdateMerchantSettlementInput,
  type UserRole,
} from "@wpay/types";
import { clampPageSize } from "@wpay/config";
import { encodeCursor } from "@wpay/shared";
import { createNotification, createWebhookDeliveries } from "@wpay/database";
import { PrismaService } from "../prisma.service";
import { SorobanService } from "../soroban.service";
import { AuditService } from "../audit.service";
import {
  CurrentUser,
  Roles,
  ZodPipe,
  merchantScopeWhere,
  pageCursor,
  requireStellarAddress,
  requireWalletAddress,
  requireMerchantAccess,
  type AuthUser,
} from "../common";
import { ApiRoute } from "../openapi";

type MerchantRow = {
  id: string;
  registryId: bigint | null;
  name: string;
  ownerAddress: string;
  settlementAddress: string;
  feeBps: number;
  status: string;
  website: string | null;
  description: string | null;
  createdAt: Date;
};

export function toMerchantRecord(row: MerchantRow): MerchantRecord {
  return {
    id: row.id,
    registryId: row.registryId?.toString() ?? null,
    name: row.name,
    ownerAddress: row.ownerAddress,
    settlementAddress: row.settlementAddress,
    feeBps: row.feeBps,
    status: row.status as MerchantRecord["status"],
    website: row.website,
    description: row.description,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class MerchantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly soroban: SorobanService,
    private readonly audit: AuditService,
  ) {}

  async create(user: AuthUser, input: CreateMerchantInput): Promise<MerchantRecord> {
    const isStaff = user.role === "ADMIN" || user.role === "OPERATOR";
    if (!isStaff && (!user.stellarAddress || user.stellarAddress !== input.ownerAddress)) {
      throw new ForbiddenException(
        "ownerAddress must match the Stellar wallet authenticated for this account",
      );
    }
    const existing = await this.prisma.merchant.findUnique({
      where: { ownerAddress: input.ownerAddress },
    });
    if (existing) throw new ConflictException("address already registered as a merchant");
    const row = await this.prisma.merchant.create({
      data: {
        name: input.name,
        ownerAddress: input.ownerAddress,
        settlementAddress: input.settlementAddress,
        // This column is only a fallback until on-chain registration. FeeManager
        // is authoritative for registered merchants; legacy request values are ignored.
        feeBps: 250,
        website: input.website ?? null,
        description: input.description ?? null,
        status: "PENDING",
        ownerUserId: user.id,
      },
    });
    await this.audit.record(user, "merchant.created", "Merchant", row.id, { name: row.name });
    return toMerchantRecord(row);
  }

  async list(
    user: AuthUser,
    query: { status?: string; limit?: number; cursor?: string },
  ): Promise<{ items: MerchantRecord[]; nextCursor: string | null }> {
    const limit = clampPageSize(query.limit);
    const rows = await this.prisma.merchant.findMany({
      where: {
        ...(query.status ? { status: query.status as MerchantRecord["status"] } : {}),
        ...merchantScopeWhere(user),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...pageCursor(query.cursor),
    });
    const items = rows.slice(0, limit).map(toMerchantRecord);
    return { items, nextCursor: rows.length > limit ? encodeCursor(items[items.length - 1]!.id) : null };
  }

  async get(user: AuthUser, id: string): Promise<MerchantRecord> {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, row);
    return toMerchantRecord(row);
  }

  async effectiveFee(user: AuthUser, id: string) {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, row);
    return {
      feeBps: await this.soroban.effectiveFeeBps(row),
      source: row.registryId === null ? "database_fallback" : "fee_manager",
    } as const;
  }

  async update(user: AuthUser, id: string, input: UpdateMerchantInput): Promise<MerchantRecord> {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, row);
    if (input.settlementAddress && row.registryId !== null) {
      throw new ConflictException(
        "settlement address is controlled on chain; use the settlement intent route",
      );
    }
    const updated = await this.prisma.merchant.update({
      where: { id },
      data: {
        ...(input.name ? { name: input.name } : {}),
        ...(input.settlementAddress ? { settlementAddress: input.settlementAddress } : {}),
        ...(input.website !== undefined ? { website: input.website } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
    });
    await this.audit.record(user, "merchant.updated", "Merchant", id, input);
    return toMerchantRecord(updated);
  }

  async setStatus(
    user: AuthUser,
    id: string,
    status: "ACTIVE" | "SUSPENDED",
  ): Promise<{ merchant: MerchantRecord; transaction: TransactionIntent | null }> {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("merchant not found");
    if (status === "ACTIVE" && row.status !== "PENDING" && row.status !== "SUSPENDED") {
      throw new ConflictException(`cannot activate a ${row.status.toLowerCase()} merchant`);
    }
    if (status === "SUSPENDED" && row.status !== "ACTIVE") {
      throw new ConflictException(`cannot suspend a ${row.status.toLowerCase()} merchant`);
    }

    if (row.registryId !== null) {
      // The registry is the source of truth: leave the projection untouched
      // until the indexer observes the signed approval/suspension event.
      const caller = requireStellarAddress(user);
      const transaction =
        status === "SUSPENDED"
          ? await this.soroban.suspendMerchantIntent(caller, row.registryId)
          : row.status === "SUSPENDED"
            ? await this.soroban.reactivateMerchantIntent(caller, row.registryId)
            : await this.soroban.approveMerchantIntent(caller, row.registryId);
      if (!transaction) {
        throw new ConflictException("merchant registry is not configured for this deployment");
      }
      await this.audit.record(user, `merchant.${status.toLowerCase()}_requested`, "Merchant", id, {
        registryId: row.registryId.toString(),
        callerAddress: caller,
      });
      return { merchant: toMerchantRecord(row), transaction };
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const merchant = await tx.merchant.update({ where: { id }, data: { status } });
      await createWebhookDeliveries(tx, {
        merchantId: id,
        event: "merchant.status_changed",
        dedupeKey: `${id}:${merchant.updatedAt.toISOString()}`,
        payload: {
          merchantId: id,
          registryId: merchant.registryId?.toString() ?? null,
          previousStatus: row.status,
          status,
        },
      });
      return merchant;
    });
    await this.audit.record(user, `merchant.${status.toLowerCase()}`, "Merchant", id, {});
    const eventType =
      status === "SUSPENDED"
        ? "merchant.suspended"
        : row.status === "SUSPENDED"
          ? "merchant.reactivated"
          : "merchant.approved";
    const label =
      eventType === "merchant.suspended"
        ? "Merchant suspended"
        : eventType === "merchant.reactivated"
          ? "Merchant reactivated"
          : "Merchant approved";
    await createNotification(this.prisma, {
      type: eventType,
      title: label,
      body: `${updated.name} is now ${status.toLowerCase()}.`,
      merchantId: id,
      entityType: "Merchant",
      entityId: id,
      metadata: {
        merchantId: id,
        previousStatus: row.status,
        status,
      },
      dedupeKey: `${eventType}:${id}:${updated.updatedAt?.toISOString?.() ?? Date.now()}`,
    });
    return { merchant: toMerchantRecord(updated), transaction: null };
  }

  /**
   * Builds the unsigned `MerchantRegistry.register` call for a merchant that has
   * no `registryId` yet. Only the owner wallet can sign it; the registry id is
   * linked later from the on-chain `register` event.
   */
  async registrationIntent(user: AuthUser, id: string): Promise<TransactionIntent> {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, row);
    if (row.registryId !== null) {
      throw new ConflictException("merchant is already registered on chain");
    }
    const owner = requireWalletAddress(
      user,
      row.ownerAddress,
      "only the merchant owner wallet can register the merchant on chain",
    );
    const transaction = await this.soroban.registerMerchantIntent({
      owner,
      settlement: row.settlementAddress,
      name: row.name,
      feeBps: row.feeBps,
    });
    if (!transaction) {
      throw new ConflictException("merchant registry is not configured for this deployment");
    }
    await this.audit.record(user, "merchant.registration_requested", "Merchant", id, {
      callerAddress: owner,
    });
    return transaction;
  }

  async settlementIntent(
    user: AuthUser,
    id: string,
    input: UpdateMerchantSettlementInput,
  ): Promise<TransactionIntent> {
    const row = await this.prisma.merchant.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, row);
    if (row.registryId === null) {
      throw new ConflictException("merchant is not registered on chain yet");
    }
    const owner = requireWalletAddress(
      user,
      row.ownerAddress,
      "only the merchant owner wallet can update the settlement address",
    );
    const transaction = await this.soroban.updateMerchantSettlementIntent(
      owner,
      row.registryId,
      input.settlementAddress,
    );
    if (!transaction) {
      throw new ConflictException("merchant registry is not configured for this deployment");
    }
    await this.audit.record(user, "merchant.settlement_requested", "Merchant", id, {
      settlementAddress: input.settlementAddress,
      callerAddress: owner,
    });
    return transaction;
  }
}

@ApiTags("merchants")
@Controller("merchants")
export class MerchantsController {
  constructor(private readonly merchants: MerchantsService) {}

  @ApiRoute({"summary":"Create a merchant","body":"CreateMerchantInput","status":201,"response":"MerchantRecord","errors":[409]})
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(CreateMerchantSchema)) input: CreateMerchantInput,
  ): Promise<MerchantRecord> {
    return this.merchants.create(user, input);
  }

  @ApiRoute({"summary":"List merchants","query":[{"name":"status","description":"Merchant status filter","schema":{"type":"string","enum":["PENDING","ACTIVE","SUSPENDED","CLOSED"]}},{"name":"limit","description":"Maximum items per page","schema":{"type":"integer","minimum":1,"maximum":100,"default":20}},{"name":"cursor","description":"Opaque cursor"}],"status":200,"response":"MerchantPage","errors":[400]})
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodPipe(MerchantListQuerySchema)) query: MerchantListQuery,
  ): Promise<{ items: MerchantRecord[]; nextCursor: string | null }> {
    return this.merchants.list(user, query);
  }

  @ApiRoute({"summary":"Get a merchant by id","params":[{"name":"id","description":"Resource identifier"}],"status":200,"response":"MerchantRecord","errors":[404]})
  @Get(":id")
  get(@CurrentUser() user: AuthUser, @Param("id") id: string): Promise<MerchantRecord> {
    return this.merchants.get(user, id);
  }

  @ApiRoute({"summary":"Read the effective merchant fee rate","description":"Registered merchants use the live FeeManager rate. Unregistered merchants use the stored fallback rate.","params":[{"name":"id","description":"Merchant identifier"}],"status":200,"response":"EffectiveFeeRate","errors":[404,503]})
  @Get(":id/fee")
  effectiveFee(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.merchants.effectiveFee(user, id);
  }

  @ApiRoute({"summary":"Update merchant profile fields","params":[{"name":"id","description":"Resource identifier"}],"body":"UpdateMerchantInput","status":200,"response":"MerchantRecord","errors":[404]})
  @Patch(":id")
  update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodPipe(UpdateMerchantSchema)) input: UpdateMerchantInput,
  ): Promise<MerchantRecord> {
    return this.merchants.update(user, id, input);
  }

  @ApiRoute({"summary":"Approve a merchant","description":"Activates a pending merchant registry entry using the authenticated operator wallet.","roles":["OPERATOR"],"params":[{"name":"id","description":"Resource identifier"}],"status":201,"response":"MerchantRecord","errors":[400,404,409,503]})
  @Roles("OPERATOR" as UserRole)
  @Post(":id/approve")
  approve(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.merchants.setStatus(user, id, "ACTIVE");
  }

  @ApiRoute({"summary":"Suspend a merchant","description":"Builds the registry intent with the authenticated operator wallet.","roles":["OPERATOR"],"params":[{"name":"id","description":"Resource identifier"}],"status":201,"response":"MerchantRecord","errors":[400,404,409,503]})
  @Roles("OPERATOR" as UserRole)
  @Post(":id/suspend")
  suspend(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.merchants.setStatus(user, id, "SUSPENDED");
  }

  @ApiRoute({"summary":"Build an on-chain merchant registration intent","description":"Only the authenticated linked wallet of the merchant owner can build this intent. The registry id is linked once the indexer observes the register event.","params":[{"name":"id","description":"Resource identifier"}],"status":201,"response":"TransactionIntent","errors":[403,404,409,503]})
  @Post(":id/registration-intent")
  registrationIntent(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
  ): Promise<TransactionIntent> {
    return this.merchants.registrationIntent(user, id);
  }

  @ApiRoute({"summary":"Build a settlement address update intent","description":"Only the authenticated linked wallet of the merchant owner can build this intent.","params":[{"name":"id","description":"Resource identifier"}],"body":"UpdateMerchantSettlementInput","status":201,"response":"TransactionIntent","errors":[400,403,404,409,503]})
  @Post(":id/settlement-intent")
  settlementIntent(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodPipe(UpdateMerchantSettlementSchema)) input: UpdateMerchantSettlementInput,
  ): Promise<TransactionIntent> {
    return this.merchants.settlementIntent(user, id, input);
  }
}

@Module({
  controllers: [MerchantsController],
  providers: [MerchantsService],
  exports: [MerchantsService],
})
export class MerchantsModule {}
