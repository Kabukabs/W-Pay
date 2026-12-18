import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnModuleInit,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { backoffDelayMs, signWebhook } from "@wpay/shared";
import type { CreateWebhookInput, WebhookEvent } from "@wpay/types";
import { APP_CONFIG, type AppConfig } from "../config";
import { PrismaService } from "../prisma.service";
import { AuditService } from "../audit.service";
import { requireMerchantAccess, type AuthUser } from "../common";
import {
  allowPrivateWebhookTargets,
  assertSafeWebhookUrl,
  postJsonWebhook,
  WEBHOOK_HOST_RESOLVER,
  type HostResolver,
} from "./url-guard";

const SECRET_PREFIX = "whsec_";
const CLAIM_LEASE_MS = 60_000;

type DeliveryRow = {
  id: string;
  endpointId: string;
  event: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  nextAttemptAt: Date;
  createdAt: Date;
  deliveredAt: Date | null;
};

function serializeDelivery(row: DeliveryRow) {
  return {
    id: row.id,
    endpointId: row.endpointId,
    event: row.event,
    status: row.status,
    attempts: row.attempts,
    responseStatus: row.responseStatus,
    lastError: row.lastError,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
  };
}

/** Validated delivery settings; defaults match ServerEnvSchema. */
export interface WebhookDeliveryConfig {
  NODE_ENV?: string;
  WEBHOOK_MAX_ATTEMPTS?: number;
  WEBHOOK_TIMEOUT_MS?: number;
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger("webhooks");
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly config: AppConfig;
  private readonly audit: AuditService;
  readonly maxAttempts: number;
  readonly timeoutMs: number;
  private readonly resolver?: HostResolver;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) config: AppConfig,
    @Optional() audit?: AuditService,
    @Optional() @Inject(WEBHOOK_HOST_RESOLVER) resolver?: HostResolver,
  ) {
    this.config = config;
    this.audit = audit ?? new AuditService(prisma);
    const env = config.env as WebhookDeliveryConfig;
    this.maxAttempts = env.WEBHOOK_MAX_ATTEMPTS ?? 6;
    this.timeoutMs = env.WEBHOOK_TIMEOUT_MS ?? 5_000;
    this.resolver = resolver;
  }

  onModuleInit(): void {
    if (this.config.env.NODE_ENV === "test" || process.env.WEBHOOK_WORKER === "off") return;
    // Delivery worker runs in-process; in a multi-replica deployment the DB
    // rows are locked per attempt with a conditional update so only one worker
    // claims a delivery.
    this.timer = setInterval(() => {
      void this.drain();
    }, 5_000);
    this.timer.unref();
  }

  async create(user: AuthUser, input: CreateWebhookInput) {
    const merchant = await this.prisma.merchant.findUnique({ where: { id: input.merchantId } });
    if (!merchant) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, merchant);
    await assertSafeWebhookUrl(input.url, {
      requireHttps: this.config.env.NODE_ENV === "production",
      resolver: this.resolver,
    });
    const secret = `${SECRET_PREFIX}${randomBytes(24).toString("hex")}`;
    const row = await this.prisma.webhookEndpoint.create({
      data: {
        merchantId: merchant.id,
        url: input.url,
        secret,
        events: input.events,
        active: true,
      },
    });
    // The secret is returned exactly once.
    return {
      id: row.id,
      merchantId: row.merchantId,
      url: row.url,
      events: row.events,
      active: row.active,
      createdAt: row.createdAt.toISOString(),
      secret,
    };
  }

  async list(user: AuthUser, merchantId: string) {
    const merchant = await this.prisma.merchant.findUnique({ where: { id: merchantId } });
    if (!merchant) throw new NotFoundException("merchant not found");
    requireMerchantAccess(user, merchant);
    const rows = await this.prisma.webhookEndpoint.findMany({
      where: { merchantId },
      orderBy: { createdAt: "desc" },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        merchantId: row.merchantId,
        url: row.url,
        events: row.events,
        active: row.active,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: null,
    };
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.prisma.webhookEndpoint.findUnique({
      where: { id },
      include: { merchant: true },
    });
    if (!row) throw new NotFoundException("webhook not found");
    requireMerchantAccess(user, row.merchant);
    await this.prisma.webhookEndpoint.delete({ where: { id } });
  }

  async deliveries(user: AuthUser, endpointId: string) {
    const endpoint = await this.prisma.webhookEndpoint.findUnique({
      where: { id: endpointId },
      include: { merchant: true },
    });
    if (!endpoint) throw new NotFoundException("webhook not found");
    requireMerchantAccess(user, endpoint.merchant);
    const rows = await this.prisma.webhookDelivery.findMany({
      where: { endpointId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return {
      items: rows.map(serializeDelivery),
      nextCursor: null,
    };
  }

  async retry(user: AuthUser, deliveryId: string) {
    const delivery = await this.prisma.webhookDelivery.findUnique({
      where: { id: deliveryId },
      include: { endpoint: { include: { merchant: true } } },
    });
    if (!delivery) throw new NotFoundException("delivery not found");
    requireMerchantAccess(user, delivery.endpoint.merchant);
    const previous = {
      status: delivery.status,
      attempts: delivery.attempts,
      responseStatus: delivery.responseStatus,
      lastError: delivery.lastError,
      nextAttemptAt: delivery.nextAttemptAt.toISOString(),
      deliveredAt: delivery.deliveredAt?.toISOString() ?? null,
    };
    const now = new Date();
    // Only a FAILED row can be requeued. Doing the status check inside the
    // UPDATE prevents two concurrent retries from both succeeding and avoids
    // resetting attempts/diagnostics or clobbering an in-flight PENDING claim.
    const claimed = await this.prisma.webhookDelivery.updateMany({
      where: { id: deliveryId, status: "FAILED" },
      data: { status: "PENDING", nextAttemptAt: now },
    });
    if (claimed.count === 0) {
      const current = await this.prisma.webhookDelivery.findUnique({
        where: { id: deliveryId },
        select: { id: true, status: true },
      });
      if (!current) throw new NotFoundException("delivery not found");
      if (current.status === "DELIVERED") {
        throw new ConflictException(
          "delivery has already been delivered and cannot be retried",
        );
      }
      if (current.status === "PENDING") {
        throw new ConflictException(
          "delivery is already pending or in flight; wait for the current attempt to finish",
        );
      }
      throw new ConflictException(
        `delivery cannot be retried from status ${current.status}`,
      );
    }
    const row = await this.prisma.webhookDelivery.findUnique({
      where: { id: deliveryId },
    });
    if (!row) throw new NotFoundException("delivery not found");
    await this.audit.record(user, "webhook.delivery.retry", "WebhookDelivery", deliveryId, {
      deliveryId,
      endpointId: row.endpointId,
      merchantId: delivery.endpoint.merchantId,
      previous,
      nextAttemptAt: row.nextAttemptAt.toISOString(),
      attempts: row.attempts,
    });
    return serializeDelivery(row);
  }

  /** Queues one delivery per active endpoint subscribed to `event`. */
  async enqueueForMerchant(
    merchantId: string,
    event: WebhookEvent,
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      const endpoints = await this.prisma.webhookEndpoint.findMany({
        where: { merchantId, active: true, events: { has: event } },
      });
      if (endpoints.length === 0) return;
      await this.prisma.webhookDelivery.createMany({
        data: endpoints.map((endpoint) => ({
          endpointId: endpoint.id,
          event,
          payload: payload as object,
          status: "PENDING",
          attempts: 0,
          nextAttemptAt: new Date(),
        })),
      });
    } catch (error) {
      this.logger.warn(`failed to enqueue ${event}: ${String(error)}`);
    }
  }

  /** Attempts all due deliveries. Safe to call repeatedly. */
  async drain(limit = 20): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let delivered = 0;
    try {
      const deliveries = await this.prisma.webhookDelivery.findMany({
        where: { status: "PENDING", nextAttemptAt: { lte: new Date() } },
        include: { endpoint: true },
        orderBy: { nextAttemptAt: "asc" },
        take: limit,
      });
      for (const delivery of deliveries) {
        const ok = await this.attempt(delivery.id);
        if (ok) delivered += 1;
      }
    } finally {
      this.running = false;
    }
    return delivered;
  }

  private async attempt(deliveryId: string): Promise<boolean> {
    // Claim by moving nextAttemptAt forward; the second worker's conditional
    // update then matches zero rows. Without the timestamp predicate both
    // workers would claim the same PENDING row and deliver twice.
    const claimed = await this.prisma.webhookDelivery.updateMany({
      where: { id: deliveryId, status: "PENDING", nextAttemptAt: { lte: new Date() } },
      data: { nextAttemptAt: new Date(Date.now() + CLAIM_LEASE_MS) },
    });
    if (claimed.count === 0) return false;

    const delivery = await this.prisma.webhookDelivery.findUnique({
      where: { id: deliveryId },
      include: { endpoint: true },
    });
    if (!delivery) return false;

    const body = JSON.stringify({
      id: delivery.id,
      event: delivery.event,
      createdAt: new Date().toISOString(),
      data: delivery.payload,
    });
    const headers = await signWebhook(body, delivery.endpoint.secret);
    let status: number | undefined;
    let error: string | undefined;

    try {
      // One resolution feeds both validation and the socket. The legacy local
      // test escape hatch is still honoured, but it no longer creates a
      // second, unpinned delivery path.
      const response = await postJsonWebhook(delivery.endpoint.url, {
        body,
        headers: { ...headers },
        timeoutMs: this.timeoutMs,
        requireHttps: this.config.env.NODE_ENV === "production",
        resolver: this.resolver,
        allowPrivateTargets: allowPrivateWebhookTargets(),
      });
      status = response.status;
      if (!response.ok) error = `HTTP ${response.status}`;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      // Avoid leaking internal network details (resolved IPs, socket errors).
      if (
        /private|reserved|not allowed|could not be resolved|credentials|https|hostname mismatch|forbidden address/i.test(
          message,
        )
      ) {
        error = "webhook destination is not allowed";
      } else if (/timed out|abort/i.test(message)) {
        error = "webhook delivery timed out";
      } else {
        error = "webhook delivery failed";
      }
    }

    const attempts = delivery.attempts + 1;
    if (!error) {
      await this.prisma.webhookDelivery.update({
        where: { id: deliveryId },
        data: {
          status: "DELIVERED",
          attempts,
          responseStatus: status,
          deliveredAt: new Date(),
          lastError: null,
        },
      });
      return true;
    }

    const failed = attempts >= this.maxAttempts;
    await this.prisma.webhookDelivery.update({
      where: { id: deliveryId },
      data: {
        status: failed ? "FAILED" : "PENDING",
        attempts,
        responseStatus: status,
        lastError: error,
        nextAttemptAt: new Date(Date.now() + backoffDelayMs(attempts)),
      },
    });
    return false;
  }
}
