"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VaultComponentProps } from "@/src/sdk";
import { formatPercentBps, formatTokenAmount, handleTxError, isActionAvailableForPhase, readTaxVaultHostContext, useFlapSdk } from "@/src/sdk";
import { AddressLink, Alert, Button, Card, CardContent, CardHeader, CardTitle, DataRow, Metric, StatusBadge } from "@/src/ui";
import { vaultAbi } from "./VaultABI";

type State = {
  creator: `0x${string}`; creatorTaxBps: number; houseTaxBps: number;
  taxReceived: bigint; unsplit: bigint; houseOwed: bigint; creatorOwed: bigint; buybackPool: bigint;
  houseSent: bigint; creatorPaid: bigint; buybackFunded: bigint; buybackSpent: bigint; tokensBurned: bigint;
  buybackCount: bigint; nextBuybackAt: bigint;
};
type Action = "buyback" | "sweep" | "payCreator" | "fund";
const UINTS = ["taxReceived", "unsplit", "houseOwed", "creatorOwed", "buybackPool", "houseSent", "creatorPaid", "buybackFunded", "buybackSpent", "tokensBurned", "buybackCount", "nextBuybackAt"] as const;

function parseBnb(text: string) {
  const m = /^(0|[1-9][0-9]{0,6})(?:\.([0-9]{1,18}))?$/.exec(text.trim());
  return m ? BigInt(m[1]) * 10n ** 18n + BigInt((m[2] ?? "").padEnd(18, "0")) : null;
}

export default function HouseVault(_props: VaultComponentProps) {
  const sdk = useFlapSdk();
  const { context, i18n, wallet } = sdk;
  const t = i18n.t;
  const host = readTaxVaultHostContext(context.host);
  const riskLevel = host.vaultInfo?.riskLevel ?? host.taxInfo?.vaultInfo?.riskLevel ?? null;
  const riskLabel = riskLevel === 1 ? t("risk.low") : riskLevel === 2 ? t("risk.lowMedium") : riskLevel === 3 ? t("risk.medium") : riskLevel === 4 ? t("risk.high") : riskLevel === 0 ? t("risk.unverified") : t("risk.missing");
  const riskTone = riskLevel === null || riskLevel === 0 || riskLevel >= 4 ? "danger" : riskLevel >= 3 ? "warning" : "success";
  const listed = isActionAvailableForPhase("dex-listed", host.marketPhase);
  const validVault = /^0x[0-9a-fA-F]{40}$/.test(context.vaultAddress) && !/^0x0{40}$/i.test(context.vaultAddress);
  const [state, setState] = useState<State | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [amount, setAmount] = useState("0.05");
  const lock = useRef(false);
  const revisionRef = useRef(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const messages = useMemo(() => ({ userRejected: t("errors.userRejected"), walletDisconnected: t("errors.walletDisconnected"), insufficientFunds: t("errors.insufficientFunds"), simulationFailed: t("errors.simulationFailed"), reverted: t("errors.reverted"), unknown: t("errors.transaction") }), [t]);

  const load = useCallback(async () => {
    const revision = ++revisionRef.current;
    if (!validVault) { setState(null); setLoading(false); setError(t("errors.binding")); return; }
    try {
      const read = <T,>(functionName: string) => sdk.readContract<T>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName });
      const [taxToken, creator, creatorTaxBps, houseTaxBps, ...rest] = await Promise.all([
        read<`0x${string}`>("taxToken"), read<`0x${string}`>("creator"), read<number>("creatorTaxBps"), read<number>("houseTaxBps"),
        ...UINTS.map((n) => read<bigint>(n)),
      ]);
      if (revision !== revisionRef.current) return;
      if ((taxToken as string).toLowerCase() !== context.tokenAddress.toLowerCase()) { setState(null); setError(t("errors.binding")); return; }
      const next = { creator, creatorTaxBps: Number(creatorTaxBps), houseTaxBps: Number(houseTaxBps) } as State;
      UINTS.forEach((n, i) => { (next as Record<string, unknown>)[n] = rest[i] as bigint; });
      setState(next);
      setError(null);
    } catch {
      if (revision === revisionRef.current) { setState(null); setError(t("errors.read")); }
    } finally {
      if (revision === revisionRef.current) setLoading(false);
    }
  }, [context.tokenAddress, context.vaultAddress, sdk, t, validVault]);

  useEffect(() => {
    setLoading(true); setState(null); setDone(null);
    void load();
    const timer = setInterval(() => { void load(); setNow(Math.floor(Date.now() / 1000)); }, 15000);
    return () => { clearInterval(timer); revisionRef.current += 1; };
  }, [load, sdk.refetchNonce]);

  const blocked = !validVault ? t("errors.binding") : wallet.isWrongNetwork ? t("states.wrongNetwork") : !context.userAddress || !wallet.isConnected ? t("states.connect") : loading || !state ? t("states.loading") : null;
  const waitLeft = state && state.nextBuybackAt > BigInt(now) ? Number(state.nextBuybackAt - BigInt(now)) : 0;
  const pendingHouse = state ? state.houseOwed + (state.unsplit * BigInt(state.houseTaxBps)) / BigInt(Math.max(1, state.houseTaxBps + state.creatorTaxBps)) : 0n;
  const pendingCreator = state ? state.creatorOwed + state.unsplit - (state.unsplit * BigInt(state.houseTaxBps)) / BigInt(Math.max(1, state.houseTaxBps + state.creatorTaxBps)) : 0n;
  const fundWei = parseBnb(amount);

  const reason: Record<Action, string | null> = {
    buyback: blocked ?? (!listed ? t("states.listingRequired") : !state || state.buybackPool === 0n ? t("states.noPool") : waitLeft > 0 ? t("states.cooldown").replace("{m}", String(Math.ceil(waitLeft / 60))) : null),
    sweep: blocked ?? (pendingHouse === 0n ? t("states.nothingHouse") : null),
    payCreator: blocked ?? (pendingCreator === 0n ? t("states.nothingCreator") : null),
    fund: blocked ?? (!fundWei || fundWei === 0n ? t("states.amount") : null),
  };

  async function run(action: Action) {
    if (reason[action] || lock.current) return;
    lock.current = true; setBusy(action); setDone(null); setError(null);
    try {
      const simulation = await sdk.simulateContract({
        contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: action, args: [],
        ...(action === "fund" ? { value: fundWei! } : {}),
      });
      const hash = await sdk.writeContract(simulation.request);
      const receipt = await sdk.waitForTx(hash);
      if (receipt.status !== "success") { setError(t("errors.reverted")); return; }
      const okText = action === "buyback" ? t("messages.buyback") : action === "fund" ? t("messages.fund") : action === "sweep" ? t("messages.sweep") : t("messages.payCreator");
      setDone(okText);
      sdk.notify.success(okText);
      await sdk.refetch();
    } catch (nextError) {
      setError(handleTxError(nextError, messages));
    } finally {
      lock.current = false; setBusy(null);
    }
  }

  const bnb = (v?: bigint) => (state && v !== undefined ? formatTokenAmount(v, 18) : "—");

  return <div className="w-full min-w-0 space-y-4">
    <Card className="overflow-hidden rounded-[18px] border-white/10 bg-black/25">
      <CardHeader className="space-y-3 p-4 pb-3 sm:p-5 sm:pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>{t("title")}</CardTitle><StatusBadge tone={riskTone}>{riskLabel}</StatusBadge></div>
        {riskLevel === null ? <Alert tone="danger">{t("notices.riskMissing")}</Alert> : riskLevel === 0 || riskLevel >= 4 ? <Alert tone="warning">{t("notices.review")}</Alert> : null}
        <p className="text-sm leading-6 text-white/60">{t("description")}</p>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0 sm:p-5 sm:pt-0">
        <div className="grid gap-3 sm:grid-cols-3">
          <Metric label={t("labels.taxReceived")} value={bnb(state?.taxReceived)} hint="BNB" />
          <Metric label={t("labels.buybackSpent")} value={bnb(state?.buybackSpent)} hint="BNB" />
          <Metric label={t("labels.burned")} value={state ? formatTokenAmount(state.tokensBurned, 18) : "—"} hint={t("labels.tokens")} />
        </div>

        <section aria-label={t("sections.buyback")} className="space-y-3 rounded-[14px] border border-white/10 bg-black/30 p-3 sm:p-4">
          <h3 className="text-sm font-semibold text-white">{t("sections.buyback")}</h3>
          <p className="text-xs leading-5 text-white/55">{t("notices.buyback")}</p>
          <div>
            <p className="text-xs leading-5 text-white/55">{t("labels.buybackPool")}</p>
            <p className="mt-1 break-words text-2xl font-semibold text-white">{bnb(state?.buybackPool)} <span className="text-xs font-normal text-white/55">BNB</span></p>
          </div>
          {reason.buyback ? <Alert tone="warning">{reason.buyback}</Alert> : null}
          <Button className="w-full" type="button" disabled={Boolean(reason.buyback) || Boolean(busy)} loading={busy === "buyback"} onClick={() => void run("buyback")}>{busy === "buyback" ? t("actions.confirming") : t("actions.buyback")}</Button>
          <div className="flex flex-wrap items-end gap-2 border-t border-white/10 pt-3">
            <label className="grid min-w-0 flex-1 gap-1 text-xs text-white/55">{t("labels.fundAmount")}
              <input className="h-10 rounded-[10px] border border-white/15 bg-black/30 px-3 text-sm text-white" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <Button variant="outline" type="button" disabled={Boolean(reason.fund) || Boolean(busy)} loading={busy === "fund"} onClick={() => void run("fund")}>{t("actions.fund")}</Button>
          </div>
          <p className="text-xs leading-5 text-white/55">{t("notices.fund")}</p>
        </section>

        <section aria-label={t("sections.split")} className="space-y-3 rounded-[14px] border border-white/10 bg-black/30 p-3 sm:p-4">
          <h3 className="text-sm font-semibold text-white">{t("sections.split")}</h3>
          <DataRow label={t("labels.creatorShare")} value={state ? formatPercentBps(state.creatorTaxBps) : "—"} />
          <DataRow label={t("labels.houseShare")} value={state ? formatPercentBps(state.houseTaxBps) : "—"} />
          <DataRow label={t("labels.pendingHouse")} value={`${bnb(pendingHouse)} BNB`} />
          <DataRow label={t("labels.pendingCreator")} value={`${bnb(pendingCreator)} BNB`} />
          <div className="grid gap-2 sm:grid-cols-2">
            <Button variant="outline" type="button" disabled={Boolean(reason.sweep) || Boolean(busy)} loading={busy === "sweep"} onClick={() => void run("sweep")}>{t("actions.sweep")}</Button>
            <Button variant="outline" type="button" disabled={Boolean(reason.payCreator) || Boolean(busy)} loading={busy === "payCreator"} onClick={() => void run("payCreator")}>{t("actions.payCreator")}</Button>
          </div>
          {done ? <Alert tone="success">{done}</Alert> : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}
        </section>

        <details className="border-t border-white/10 pt-3">
          <summary className="cursor-pointer text-sm text-white/70">{t("labels.details")}</summary>
          <div className="mt-3 space-y-2">
            <DataRow label={t("labels.houseSent")} value={`${bnb(state?.houseSent)} BNB`} />
            <DataRow label={t("labels.creatorPaid")} value={`${bnb(state?.creatorPaid)} BNB`} />
            <DataRow label={t("labels.buybackFunded")} value={`${bnb(state?.buybackFunded)} BNB`} />
            <DataRow label={t("labels.buybacks")} value={state ? state.buybackCount.toString() : "—"} />
            <DataRow label={t("labels.creator")} value={state ? <AddressLink address={state.creator} explorerBaseUrl={context.explorerBaseUrl} /> : "—"} />
            <DataRow label={t("labels.vault")} value={<AddressLink address={context.vaultAddress} explorerBaseUrl={context.explorerBaseUrl} />} />
            <DataRow label={t("labels.token")} value={<AddressLink address={context.tokenAddress} explorerBaseUrl={context.explorerBaseUrl} />} />
            <DataRow label={t("labels.factory")} value={<AddressLink address={context.factoryAddress} explorerBaseUrl={context.explorerBaseUrl} />} />
            <p className="text-xs leading-6 text-white/55">{t("notices.vote")}</p>
            <Button variant="outline" type="button" disabled={loading || Boolean(busy)} onClick={() => { setLoading(true); void load(); }}>{t("actions.refresh")}</Button>
          </div>
        </details>
      </CardContent>
    </Card>
  </div>;
}
