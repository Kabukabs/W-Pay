"use client";

import type { AssetRecord } from "@wpay/types";
import { AssetSummary as SharedAssetSummary } from "@wpay/ui";

/** Asset code, issuer, network and verification state. */
export default function AssetSummary({ asset }: { asset: AssetRecord }): React.ReactElement {
  return <SharedAssetSummary asset={asset} />;
}
