"use client";

import { useEffect, useState } from "react";
import type { WPayApi } from "@wpay/sdk/api";
import type { MerchantRecord, TransactionIntent } from "@wpay/types";
import { Alert, Badge, Button, Card, Field, Input, Textarea } from "@wpay/ui";
import type { Session } from "@wpay/hooks/session";
import { freighterAddress, signWithFreighter } from "@wpay/hooks/freighter";
import { usePanelState } from "@wpay/hooks/tabs";

const STELLAR_ADDRESS = /^[GC][A-Z2-7]{55}$/;

export default function Settings({
  api,
  merchant,
  session,
  onMerchantChanged,
}: {
  api: WPayApi;
  merchant: MerchantRecord;
  session: Session;
  onMerchantChanged: () => Promise<void>;
}): React.ReactElement {
  const [name, setName] = usePanelState(`m:${merchant.id}:settings:name`, merchant.name);
  const [website, setWebsite] = usePanelState(`m:${merchant.id}:settings:website`, merchant.website ?? "");
  const [description, setDescription] = usePanelState(
    `m:${merchant.id}:settings:description`,
    merchant.description ?? "",
  );
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = usePanelState<string | null>(
    `m:${merchant.id}:settings:profileError`,
    null,
  );
  const [profileNotice, setProfileNotice] = usePanelState<string | null>(
    `m:${merchant.id}:settings:profileNotice`,
    null,
  );

  const [settlement, setSettlement] = usePanelState(
    `m:${merchant.id}:settings:settlement`,
    merchant.settlementAddress,
  );
  const [settlementBusy, setSettlementBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [settlementError, setSettlementError] = usePanelState<string | null>(
    `m:${merchant.id}:settings:settlementError`,
    null,
  );
  const [settlementNotice, setSettlementNotice] = usePanelState<string | null>(
    `m:${merchant.id}:settings:settlementNotice`,
    null,
  );
  const [pendingRotation, setPendingRotation] = usePanelState<{
    address: string;
    intent: TransactionIntent;
  } | null>(`m:${merchant.id}:settings:pendingRotation`, null);

  useEffect(() => {
    setName(merchant.name);
    setWebsite(merchant.website ?? "");
    setDescription(merchant.description ?? "");
  }, [merchant.id, merchant.name, merchant.website, merchant.description, setName, setWebsite, setDescription]);

  useEffect(() => {
    if (merchant.registryId === null) {
      setSettlement(merchant.settlementAddress);
    }
  }, [merchant.registryId, merchant.settlementAddress, setSettlement]);

  useEffect(() => {
    if (pendingRotation && merchant.settlementAddress === pendingRotation.address) {
      setPendingRotation(null);
      setSettlementNotice("Settlement address confirmed on chain and updated in merchant settings.");
    }
  }, [merchant.settlementAddress, pendingRotation, setPendingRotation, setSettlementNotice]);

  const staff = session.user?.role === "ADMIN" || session.user?.role === "OPERATOR";
  const canEditProfile = staff || Boolean(session.user);

  async function saveProfile(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setProfileError(null);
    setProfileNotice(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setProfileError("Business name is required.");
      return;
    }
    if (trimmedName.length > 64) {
      setProfileError("Business name must be 64 characters or fewer.");
      return;
    }
    const trimmedWebsite = website.trim();
    if (trimmedWebsite) {
      let parsed: URL;
      try {
        parsed = new URL(trimmedWebsite);
      } catch {
        setProfileError("Website must be a valid http or https URL.");
        return;
      }
      if (!/^https?:$/.test(parsed.protocol)) {
        setProfileError("Website must be a valid http or https URL.");
        return;
      }
      if (trimmedWebsite.length > 200) {
        setProfileError("Website must be 200 characters or fewer.");
        return;
      }
    }
    if (description.trim().length > 500) {
      setProfileError("Description must be 500 characters or fewer.");
      return;
    }
    setProfileBusy(true);
    try {
      const updated = await api.merchants.update(merchant.id, {
        name: trimmedName,
        website: trimmedWebsite || null,
        description: description.trim() || null,
      });
      setProfileNotice(`Saved merchant profile for ${updated.name}.`);
      await onMerchantChanged();
    } catch (cause) {
      setProfileError(cause instanceof Error ? cause.message : "could not update merchant profile");
    } finally {
      setProfileBusy(false);
    }
  }

  async function saveOffChainSettlement(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSettlementError(null);
    setSettlementNotice(null);
    if (!STELLAR_ADDRESS.test(settlement)) {
      setSettlementError("Settlement address must be a valid Stellar account (G…) or contract (C…) address.");
      return;
    }
    setSettlementBusy(true);
    try {
      await api.merchants.update(merchant.id, { settlementAddress: settlement });
      setSettlementNotice("Settlement address updated off-chain.");
      await onMerchantChanged();
    } catch (cause) {
      setSettlementError(
        cause instanceof Error ? cause.message : "could not update settlement address",
      );
    } finally {
      setSettlementBusy(false);
    }
  }

  async function signRotation(rotation: { address: string; intent: TransactionIntent }): Promise<void> {
    setSigning(true);
    setSettlementError(null);
    try {
      const address = await freighterAddress();
      if (merchant.ownerAddress && address !== merchant.ownerAddress) {
        throw new Error(
          `Connect the merchant owner wallet (${merchant.ownerAddress.slice(0, 8)}…) to sign the settlement rotation.`,
        );
      }
      const signedXdr = await signWithFreighter(
        rotation.intent.xdr,
        rotation.intent.networkPassphrase,
        address,
      );
      const result = await api.raw<{ hash: string; status: string }>(
        "POST",
        "/v1/transactions/submit",
        { xdr: signedXdr },
      );
      if (result.status !== "SUCCESS") {
        throw new Error(`transaction ${result.status.toLowerCase()} (${result.hash})`);
      }
      setSettlementNotice(
        `Settlement rotation submitted on chain: ${result.hash}. The confirmed settlement address below updates after the indexer observes the event.`,
      );
      await onMerchantChanged();
      if (merchant.settlementAddress === rotation.address) {
        setPendingRotation(null);
      }
    } catch (cause) {
      setSettlementError(
        cause instanceof Error ? cause.message : "could not sign settlement rotation transaction",
      );
    } finally {
      setSigning(false);
    }
  }

  async function rotateSettlement(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setSettlementError(null);
    setSettlementNotice(null);
    if (!STELLAR_ADDRESS.test(settlement)) {
      setSettlementError("New settlement address must be a valid Stellar account (G…) or contract (C…) address.");
      return;
    }
    if (settlement === merchant.settlementAddress) {
      setSettlementError("Enter a different settlement address to rotate.");
      return;
    }
    setSettlementBusy(true);
    try {
      const intent = await api.merchants.settlementIntent(merchant.id, settlement);
      const rotation = { address: settlement, intent };
      setPendingRotation(rotation);
      setSettlementNotice(
        `Settlement rotation to ${settlement.slice(0, 8)}… is pending on-chain confirmation. Sign the transaction in the owner wallet.`,
      );
      await signRotation(rotation);
    } catch (cause) {
      setSettlementError(
        cause instanceof Error ? cause.message : "could not build settlement rotation transaction",
      );
    } finally {
      setSettlementBusy(false);
    }
  }

  return (
    <div className="wp-stack">
      <Card title="Merchant profile" description="Public details shown on checkout pages and links.">
        <form onSubmit={saveProfile} className="wp-stack">
          <Field label="Business name">
            <Input value={name} onChange={setName} disabled={!canEditProfile} required />
          </Field>
          <Field label="Website" hint="Optional http or https URL.">
            <Input
              value={website}
              onChange={setWebsite}
              placeholder="https://example.com"
              disabled={!canEditProfile}
            />
          </Field>
          <Field label="Description" hint="Optional, up to 500 characters.">
            <Textarea
              value={description}
              onChange={setDescription}
              rows={3}
              describedBy={undefined}
              ariaLabel="Description"
            />
          </Field>
          {profileError ? <Alert tone="error">{profileError}</Alert> : null}
          {profileNotice ? <Alert tone="success">{profileNotice}</Alert> : null}
          <Button type="submit" loading={profileBusy} disabled={!canEditProfile}>
            Save profile
          </Button>
        </form>
      </Card>

      <Card
        title="Settlement address"
        description={
          merchant.registryId === null
            ? "This merchant is not registered on chain, so the settlement address is stored off-chain and can be updated directly."
            : "This merchant is registered on chain. The settlement address is controlled by the on-chain merchant registry and can only be rotated with an owner-signed transaction."
        }
      >
        {merchant.registryId === null ? (
          <form onSubmit={saveOffChainSettlement} className="wp-stack">
            <Alert tone="info">
              Off-chain settlement: changes take effect immediately in W-Pay because this merchant
              has no on-chain registry entry yet.
            </Alert>
            <Field label="Settlement address">
              <Input
                value={settlement}
                onChange={setSettlement}
                placeholder="G… settlement wallet"
                disabled={!canEditProfile}
                required
              />
            </Field>
            {settlementError ? <Alert tone="error">{settlementError}</Alert> : null}
            {settlementNotice ? <Alert tone="success">{settlementNotice}</Alert> : null}
            <Button type="submit" loading={settlementBusy} disabled={!canEditProfile}>
              Update settlement address
            </Button>
          </form>
        ) : (
          <div className="wp-stack">
            <div className="wp-row">
              <Badge tone="success">Confirmed on chain</Badge>
              <span className="wp-mono" data-testid="confirmed-settlement-address">
                {merchant.settlementAddress}
              </span>
            </div>
            <form onSubmit={rotateSettlement} className="wp-stack">
              <Alert tone="info">
                Rotating the settlement address requires a transaction signed by the merchant owner
                wallet ({merchant.ownerAddress.slice(0, 8)}…). The confirmed address above only
                changes after the transaction is confirmed and indexed.
              </Alert>
              <Field
                label="New settlement address"
                hint="The current confirmed address remains active until the on-chain rotation is confirmed."
              >
                <Input
                  value={settlement}
                  onChange={setSettlement}
                  placeholder="G… new settlement wallet"
                  disabled={!canEditProfile}
                  required
                />
              </Field>
              {pendingRotation ? (
                <Alert tone="info">
                  Pending on-chain rotation to{" "}
                  <span className="wp-mono">{pendingRotation.address}</span>. Confirmed address
                  remains <span className="wp-mono">{merchant.settlementAddress}</span>.
                </Alert>
              ) : null}
              {settlementError ? <Alert tone="error">{settlementError}</Alert> : null}
              {settlementNotice ? <Alert tone="success">{settlementNotice}</Alert> : null}
              <div className="wp-row">
                <Button type="submit" loading={settlementBusy || signing} disabled={!canEditProfile}>
                  Sign settlement rotation
                </Button>
                {pendingRotation ? (
                  <Button
                    variant="secondary"
                    loading={signing}
                    onClick={() => void signRotation(pendingRotation)}
                  >
                    Retry signing
                  </Button>
                ) : null}
              </div>
            </form>
          </div>
        )}
      </Card>
    </div>
  );
}
