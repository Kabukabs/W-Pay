import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Patch,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  CreateWebhookSchema,
  PaginationSchema,
  ResourceIdSchema,
  UpdateWebhookSchema,
  type CreateWebhookInput,
  type Pagination,
  type UpdateWebhookInput,
} from "@wpay/types";
import { WebhooksService } from "./webhooks.service";
import { CurrentUser, ZodPipe, type AuthUser } from "../common";
import { ApiRoute } from "../openapi";

@ApiTags("webhooks")
@Controller("webhooks")
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @ApiRoute({"summary":"Register a webhook endpoint","description":"Returns the signing secret once at creation time.","body":"CreateWebhookInput","status":201,"response":"WebhookEndpointCreated","errors":[400,404]})
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(CreateWebhookSchema)) input: CreateWebhookInput,
  ) {
    return this.webhooks.create(user, input);
  }

  @ApiRoute({"summary":"Update a webhook endpoint","body":"UpdateWebhookInput","params":[{"name":"id","description":"Resource identifier"}],"status":200,"response":"WebhookEndpoint","errors":[400,403,404]})
  @Patch(":id")
  update(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body(new ZodPipe(UpdateWebhookSchema)) input: UpdateWebhookInput,
  ) {
    return this.webhooks.update(user, id, input);
  }

  @ApiRoute({"summary":"Rotate a webhook signing secret","description":"Returns the new secret once; the old secret remains valid during the configured grace window.","params":[{"name":"id","description":"Resource identifier"}],"status":201,"response":"WebhookSecretRotation","errors":[403,404,409]})
  @Post(":id/rotate-secret")
  rotateSecret(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.webhooks.rotateSecret(user, id);
  }

  @ApiRoute({"summary":"List webhook endpoints for a merchant","query":[{"name":"merchantId","required":true,"description":"Merchant identifier"}],"status":200,"response":"WebhookEndpointPage","errors":[400,404]})
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query("merchantId", new ZodPipe(ResourceIdSchema)) merchantId: string,
  ) {
    return this.webhooks.list(user, merchantId);
  }

  @ApiRoute({"summary":"Delete a webhook endpoint","params":[{"name":"id","description":"Resource identifier"}],"status":200,"response":"DeletedResponse","errors":[404]})
  @Delete(":id")
  async remove(@CurrentUser() user: AuthUser, @Param("id") id: string): Promise<{ deleted: true }> {
    await this.webhooks.remove(user, id);
    return { deleted: true };
  }

  @ApiRoute({"summary":"List recent webhook deliveries","params":[{"name":"id","description":"Resource identifier"}],"query":[{"name":"limit","description":"Maximum items per page","schema":{"type":"integer","minimum":1,"maximum":100,"default":20}},{"name":"cursor","description":"Opaque cursor returned as nextCursor","schema":{"type":"string"}}],"status":200,"response":"WebhookDeliveryPage","errors":[400,404]})
  @Get(":id/deliveries")
  deliveries(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Query(new ZodPipe(PaginationSchema)) query: Pagination,
  ) {
    return this.webhooks.deliveries(user, id, query);
  }

  @ApiRoute({"summary":"Retry a failed webhook delivery","params":[{"name":"deliveryId","description":"Webhook delivery identifier"}],"status":201,"response":"WebhookDelivery","errors":[404,409]})
  @Post("deliveries/:deliveryId/retry")
  retry(@CurrentUser() user: AuthUser, @Param("deliveryId") deliveryId: string) {
    return this.webhooks.retry(user, deliveryId);
  }
}

@Module({
  controllers: [WebhooksController],
  providers: [WebhooksService],
  exports: [WebhooksService],
})
export class WebhooksModule {}
