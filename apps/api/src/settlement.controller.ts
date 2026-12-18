import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Module,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import {
  AssetTokenSchema,
  ResourceIdSchema,
  type UserRole,
} from "@wpay/types";
import { CurrentUser, Roles, ZodPipe, type AuthUser } from "./common";
import { SettlementAutomationService } from "./settlement.service";
import { ApiRoute } from "./openapi";

const RunSchema = z.object({
  execute: z.boolean().optional(),
  force: z.boolean().optional(),
}).strict();

const ReconciliationQuerySchema = z.object({
  merchantId: ResourceIdSchema.optional(),
  token: AssetTokenSchema.optional(),
}).strict();

@ApiTags("settlements")
@Controller("admin/settlements")
export class SettlementAutomationController {
  constructor(private readonly settlement: SettlementAutomationService) {}

  /** Manual trigger for the same worker the cron runs. */
  @ApiRoute({"summary":"Run the settlement automation pass","description":"Manual trigger for the worker. Signed execution (execute=true or inherited execute mode) requires ADMIN even though operators may run dry/prepare passes.","roles":["OPERATOR"],"body":"SettlementRunInput","status":201,"response":"SettlementRunSummary","errors":[400,403,503]})
  @Roles("OPERATOR" as UserRole)
  @Post("run")
  run(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(RunSchema)) body: { execute?: boolean; force?: boolean },
  ) {
    // Omitting `execute` inherits the configured automation mode, so an
    // OPERATOR could otherwise trigger signed execution by sending `{}`.
    const willExecute =
      body.execute === true || (body.execute !== false && this.settlement.mode === "execute");
    if (willExecute && user.role !== "ADMIN") {
      throw new ForbiddenException("only an ADMIN may trigger signed settlement execution");
    }
    return this.settlement.run(body);
  }

  @ApiRoute({"summary":"Get automatic settlement status","roles":["OPERATOR"],"query":[{"name":"limit","description":"Maximum items to return (1-200)","schema":{"type":"integer","minimum":1,"maximum":200,"default":50}}],"status":200,"response":"SettlementAutomationStatus","errors":[400]})
  @Roles("OPERATOR" as UserRole)
  @Get("automation")
  automation(
    @Query("limit", new ZodPipe(z.coerce.number().int().min(1).max(200).default(50)))
    limit: number,
  ) {
    return this.settlement.automationStatus(limit);
  }

  @ApiRoute({"summary":"Get settlement reconciliation report","roles":["OPERATOR"],"query":[{"name":"merchantId","description":"Merchant scope"},{"name":"token","description":"Contract token id or native"}],"status":200,"response":"ReconciliationResult","errors":[400,404]})
  @Roles("OPERATOR" as UserRole)
  @Get("reconciliation")
  reconciliation(
    @CurrentUser() user: AuthUser,
    @Query(new ZodPipe(ReconciliationQuerySchema))
    query: z.infer<typeof ReconciliationQuerySchema>,
  ) {
    return this.settlement.reconciliation(user, query);
  }

  /** Clears the backoff after an operator has investigated a failed batch. */
  @ApiRoute({"summary":"Retry a parked settlement batch","description":"Clears terminalAt/backoff so the automation worker can attempt the batch again.","roles":["ADMIN"],"params":[{"name":"id","description":"Resource identifier"}],"status":201,"response":"SettlementRetryResult","errors":[404]})
  @Roles("ADMIN")
  @Post(":id/retry")
  retry(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.settlement.retryBatch(user, id);
  }
}

@Module({
  controllers: [SettlementAutomationController],
  providers: [SettlementAutomationService],
  exports: [SettlementAutomationService],
})
export class SettlementModule {}
