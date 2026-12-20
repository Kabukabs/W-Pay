import { Controller, Get, Inject, Module, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { describeAsset, listAssets } from "@wpay/config";
import { AssetTokenSchema, type AssetListResponse } from "@wpay/types";
import { APP_CONFIG, type AppConfig } from "../config";
import { Public, ZodPipe } from "../common";
import { ApiRoute } from "../openapi";

const AssetListQuerySchema = z.object({
  code: z.string().min(1).max(12).optional(),
  token: AssetTokenSchema.optional(),
}).strict();

/**
 * Public asset catalogue. Assets are identified by contract id or `native`;
 * the catalogue supplies code, issuer, network and verification so a client
 * never has to infer an asset from a ticker. Unknown contracts are returned as
 * unverified rather than hidden, so a checkout can explain why it refuses them.
 */
@ApiTags("assets")
@Controller("assets")
export class AssetsController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @ApiRoute({"summary":"List supported assets or resolve an asset","description":"Public asset catalogue; unknown contract tokens are returned as unverified rather than hidden.","public":true,"query":[{"name":"code","description":"Filter by asset code"},{"name":"token","description":"Resolve a specific native/SAC token identifier"}],"status":200,"response":"AssetListResponse","errors":[400]})
  @Public()
  @Get()
  list(
    @Query(new ZodPipe(AssetListQuerySchema))
    query: z.infer<typeof AssetListQuerySchema>,
  ): AssetListResponse {
    const network = this.config.network.name;
    if (query.token) {
      return { network, items: [describeAsset(network, query.token)] };
    }
    const items = listAssets(network)
      .filter((asset) => !query.code || asset.code.toUpperCase() === query.code.toUpperCase())
      .map((asset) => describeAsset(network, asset.contractId ?? "native"));
    return { network, items };
  }
}

@Module({ controllers: [AssetsController] })
export class AssetsModule {}
