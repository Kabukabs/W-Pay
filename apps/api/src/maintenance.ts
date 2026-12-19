import {
  Controller,
  Get,
  Headers,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { Indexer } from "@wpay/indexer/indexer";
import { createNotification } from "@wpay/database";
import { timingSafeEqual } from "node:crypto";
import { resolveRpcUrls, rpcResilienceFromEnv } from "@wpay/config";
import { APP_CONFIG, type AppConfig } from "./config";
import { PrismaService } from "./prisma.service";
import { Public } from "./common";
import { ApiRoute } from "./openapi";
import { WebhooksModule } from "./webhooks/webhooks.controller";
import { WebhooksService } from "./webhooks/webhooks.service";
import { SettlementAutomationService } from "./settlement.service";
import { SettlementModule } from "./settlement.controller";
import { RetentionService } from "./retention";

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    if ("message" in error) return String((error as { message: unknown }).message);
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

function secretMatches(header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const provided = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/**
 * Catch-up entry point for the two long-running processes the serverless host
 * cannot keep alive: webhook delivery and Soroban event ingestion.
 *
 * A Vercel cron invokes it with `Authorization: Bearer $CRON_SECRET` (Vercel
 * only sends that header when the variable exists). Each call drains due
 * webhook deliveries and runs one indexer pass over every configured contract,
 * resuming from the durable cursor, so work missed between invocations is
 * applied in order rather than lost.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger("maintenance");

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhooksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settlement?: SettlementAutomationService,
    @Optional() private readonly retention?: RetentionService,
  ) {}

  async run(): Promise<Record<string, unknown>> {
    const started = Date.now();
    let delivered = 0;
    let webhookError: string | null = null;
    try {
      delivered = await this.webhooks.drain(50);
    } catch (error) {
      webhookError = describeError(error);
      this.logger.warn(`webhook drain failed: ${webhookError}`);
    }

    let expiredInvoices = 0;
    let invoiceError: string | null = null;
    try {
      expiredInvoices = await this.expireInvoices(new Date());
    } catch (error) {
      invoiceError = describeError(error);
      this.logger.warn(`invoice expiry sweep failed: ${invoiceError}`);
    }

    let indexer: Record<string, unknown> = { skipped: true };
    try {
      const rpcUrls =
        this.config.rpcUrls && this.config.rpcUrls.length > 0
          ? this.config.rpcUrls
          : resolveRpcUrls(this.config.env, this.config.network);
      const runner = new Indexer(this.prisma, {
        rpcUrl: rpcUrls[0] ?? this.config.network.rpcUrl,
        rpcUrls: rpcUrls.length > 0 ? rpcUrls : [this.config.network.rpcUrl],
        rpc: this.config.rpc ?? rpcResilienceFromEnv(this.config.env),
        contracts: this.config.contracts,
        startLedger: this.config.env.INDEXER_START_LEDGER,
        batchSize: this.config.env.INDEXER_BATCH_SIZE,
        logger: (message) => this.logger.log(message),
      });
      const results = await runner.runOnce();
      indexer = {
        contracts: results.length,
        fetched: results.reduce((sum, result) => sum + result.fetched, 0),
        inserted: results.reduce((sum, result) => sum + result.inserted, 0),
        applied: results.reduce((sum, result) => sum + result.applied, 0),
        failed: results.reduce((sum, result) => sum + result.failed, 0),
      };
    } catch (error) {
      const message = describeError(error);
      indexer = { error: message };
      this.logger.warn(`indexer pass failed: ${message}`);
    }

    let settlement: Record<string, unknown> = { skipped: "settlement_worker_not_configured" };
    let settlementError: string | null = null;
    if (this.settlement) {
      try {
        settlement = { ...(await this.settlement.run()) };
      } catch (error) {
        settlementError = describeError(error);
        settlement = { error: settlementError };
        this.logger.warn(`settlement pass failed: ${settlementError}`);
      }
    }

    let retention: Record<string, unknown> = { skipped: "retention_service_not_configured" };
    let retentionError: string | null = null;
    if (this.retention) {
      try {
        retention = { ...(await this.retention.run()) };
        if (retention.ok === false) {
          retentionError = "one or more retention steps failed";
          this.logger.warn(retentionError);
        }
      } catch (error) {
        retentionError = describeError(error);
        retention = { error: retentionError };
        this.logger.warn(`retention cleanup failed: ${retentionError}`);
      }
    }

    const indexerFailed = Number(indexer.failed ?? 0);

    return {
      ok:
        webhookError === null &&
        !("error" in indexer) &&
        indexerFailed === 0 &&
        settlementError === null &&
        invoiceError === null &&
        retentionError === null,
      webhooks: { delivered, error: webhookError },
      invoices: { expired: expiredInvoices, error: invoiceError },
      indexer,
      settlement,
      retention,
      durationMs: Date.now() - started,
    };
  }

  /**
   * Expires overdue open invoices one conditional update at a time so each
   * actual OPEN -> EXPIRED transition can emit an in-app notification. A
   * notification failure never fails the sweep or the maintenance pass.
   */
  private async expireInvoices(now: Date): Promise<number> {
    const invoices = this.prisma.invoice as unknown as {
      findMany?: (args: {
        where: { status: "OPEN"; dueAt: { lt: Date } };
        select: { id: true; merchantId: true; number: true; amount: true; dueAt: true };
      }) => Promise<
        Array<{
          id: string;
          merchantId: string;
          number: string;
          amount: bigint | string;
          dueAt: Date;
        }>
      >;
      updateMany: (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => Promise<{ count: number }>;
    };
    if (typeof invoices.findMany !== "function") {
      return (
        await invoices.updateMany({
          where: { status: "OPEN", dueAt: { lt: now } },
          data: { status: "EXPIRED" },
        })
      ).count;
    }
    const candidates = await invoices.findMany({
      where: { status: "OPEN", dueAt: { lt: now } },
      select: { id: true, merchantId: true, number: true, amount: true, dueAt: true },
    });
    let expired = 0;
    for (const invoice of candidates) {
      const result = await invoices.updateMany({
        where: { id: invoice.id, status: "OPEN", dueAt: { lt: now } },
        data: { status: "EXPIRED" },
      });
      if (result.count === 0) continue;
      expired += result.count;
      await createNotification(this.prisma, {
        type: "invoice.expired",
        title: "Invoice expired",
        body: `Invoice ${invoice.number} expired without payment.`,
        merchantId: invoice.merchantId,
        entityType: "Invoice",
        entityId: invoice.id,
        metadata: {
          invoiceId: invoice.id,
          number: invoice.number,
          merchantId: invoice.merchantId,
          amount: invoice.amount.toString(),
          dueAt: invoice.dueAt.toISOString(),
        },
        dedupeKey: `invoice.expired:${invoice.id}`,
      });
    }
    return expired;
  }
}

@Controller("internal")
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @ApiRoute({
    summary: "Run scheduled maintenance",
    description:
      "Authenticated by the CRON_SECRET bearer header rather than user auth. Drains webhooks, expires invoices, runs one indexer pass, processes settlements, and performs bounded retention cleanup; returns 502 with details when any step fails.",
    public: true,
    status: 200,
    response: { type: "object", additionalProperties: true },
    responseDescription: "Maintenance step summary",
    headers: [
      {
        name: "authorization",
        required: true,
        description: "Shared CRON_SECRET value",
      },
    ],
    errors: [401, 404, 502],
  })
  @Public()
  @Get("maintenance")
  async run(@Headers("authorization") authorization: string | undefined) {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw new NotFoundException();
    if (!secretMatches(authorization, secret)) {
      throw new UnauthorizedException("invalid cron credential");
    }
    const result = await this.maintenance.run();
    if (!result.ok) {
      throw new HttpException(
        {
          statusCode: 502,
          code: "MAINTENANCE_DEGRADED",
          message: "maintenance pass completed with errors",
          details: result,
        },
        502,
      );
    }
    return result;
  }
}

@Module({
  imports: [WebhooksModule, SettlementModule],
  controllers: [MaintenanceController],
  providers: [MaintenanceService, RetentionService],
})
export class MaintenanceModule {}
