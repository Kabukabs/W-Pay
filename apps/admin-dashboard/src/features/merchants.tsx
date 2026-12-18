"use client";

import type { AdminMerchantRecord } from "@wpay/sdk/api";
import { Badge, Button, Card, EmptyState, statusTone } from "@wpay/ui";
import { TableRegion } from "../components/TableRegion";

export default function Merchants({
  merchants,
  onStatus,
}: {
  merchants: AdminMerchantRecord[];
  onStatus: (id: string, action: "approve" | "suspend") => Promise<void>;
}): React.ReactElement {
  return (
    <Card title="Merchants">
      {merchants.length === 0 ? (
        <EmptyState title="No merchants" description="Merchants appear after registration." />
      ) : (
        <TableRegion label="Merchant table" caption="Registered merchants">

          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Status</th>
              <th scope="col">Fee</th>
              <th scope="col">Registry id</th>
              <th scope="col">Created</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {merchants.map((merchant) => (
              <tr key={merchant.id}>
                <td>
                  <div>{merchant.name}</div>
                  <div className="wp-mono">{merchant.ownerAddress.slice(0, 10)}…</div>
                </td>
                <td>
                  <Badge tone={statusTone(merchant.status)}>{merchant.status}</Badge>
                </td>
                <td>{merchant.feeBps} bps</td>
                <td className="wp-mono">{merchant.registryId ?? "—"}</td>
                <td>{new Date(merchant.createdAt).toLocaleDateString()}</td>
                <td>
                  {merchant.status === "PENDING" || merchant.status === "SUSPENDED" ? (
                    <Button small onClick={() => void onStatus(merchant.id, "approve")}>
                      Approve
                    </Button>
                  ) : merchant.status === "ACTIVE" ? (
                    <Button
                      small
                      variant="secondary"
                      onClick={() => {
                        if (window.confirm(`Suspend ${merchant.name}? They can no longer receive payments.`)) {
                          void onStatus(merchant.id, "suspend");
                        }
                      }}
                    >
                      Suspend
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </TableRegion>
      )}
    </Card>
  );
}

