import { useCallback, useEffect, useRef, useState } from "react";
import { erc20Abi, maxUint256, type Address, type Hash } from "viem";
import { pub, type Round, type Me } from "./useTap";
import { launcherAbi } from "./abi/launcher";
import { CHAIN, ROUTER, WBNB } from "./config";
import { routerAbi } from "./abi/router";
import { tapRouterAbi } from "./abi/tapRouter";
import type { Session } from "./wallet";

/** Matches the contract ceiling: 8 taps per wallet per second, B and S combined. */
export const TAPS_PER_SECOND = 8;
const MIN_GAP_MS = 1000 / TAPS_PER_SECOND; // 125 ms
const TAP_GAS = 600_000n; // first tap ≈ 450k with fee bookkeeping and the on-chain tap history
const SWAP_GAS = 450_000n;

export type Pending = { id: number; key: "b" | "s"; hash?: Hash; at: number };

/**
 * Fire-and-forget tapping. Each press signs and broadcasts straight away with a locally tracked nonce, so
 * eight presses a second become eight transactions a second instead of waiting ~1s for each receipt.
 * Receipts are watched in the background; a failed tap is reported and the nonce resyncs.
 */
export function useTapper(s: Session, launcher: Address, round: Round | null, me: Me | null, onSettled: () => void) {
  const nonce = useRef<number | null>(null);
  /** The wallet's network is checked once, then trusted until a tap fails, so 8 taps/s stay fast. */
  const onChain = useRef(false);
  const nonceRef = nonce;
  const gasPrice = useRef<bigint | null>(null);
  const sentAt = useRef<number[]>([]);
  const seq = useRef(0);
  const [pending, setPending] = useState<Pending[]>([]);
  const [rate, setRate] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);

  const resync = useCallback(async () => {
    if (!s.address) return;
    nonce.current = await pub.getTransactionCount({ address: s.address, blockTag: "pending" });
  }, [s.address]);

  useEffect(() => {
    nonce.current = null;
    if (!s.address) return;
    resync();
    const refreshGas = () => pub.getGasPrice().then((g) => (gasPrice.current = g)).catch(() => {});
    refreshGas();
    const id = setInterval(refreshGas, 10_000);
    return () => clearInterval(id);
  }, [s.address, resync]);

  // taps-per-second meter
  useEffect(() => {
    const id = setInterval(() => {
      const t = performance.now();
      sentAt.current = sentAt.current.filter((x) => t - x < 1000);
      setRate(sentAt.current.length);
    }, 100);
    return () => clearInterval(id);
  }, []);

  const watch = (hash: Hash, id: number, key: "b" | "s") => {
    pub
      .waitForTransactionReceipt({ hash, timeout: 30_000 })
      .then((r) => {
        if (r.status !== "success") setLastError(key === "b" ? "A B tap reverted" : "An S tap reverted");
      })
      .catch(() => setLastError("A tap timed out"))
      .finally(() => {
        setPending((p) => p.filter((x) => x.id !== id));
        onSettled();
      });
  };
  const approved = useRef(false);
  /** The tap wallet's account has its own nonce manager; only browser/Privy wallets need ours. */
  const N = (n: number) => (s.tapWallet ? {} : { nonce: n });

  /**
   * After launch the same keys trade on the token's PancakeSwap V2 pool: B swaps up to $100 of BNB in,
   * S sells up to $20 worth of tokens out. The caps are the site's; the pool itself takes any size.
   * Min-outs leave room for the token's 3% / 5% tax plus slippage.
   */
  const swapTap = async (key: "b" | "s", value: bigint | undefined, n: number): Promise<Hash> => {
    const token = round!.token as Address;
    const tr = round!.tapRouter as Address | null; // tapfun.live router: 0.5% to the referrer or creator
    const keep = tr ? 9950n : 10000n;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
    const base = { account: s.client!.account!, chain: CHAIN, gasPrice: gasPrice.current ?? undefined } as const;
    if (key === "b") {
      const net = tr ? (value! * keep) / 10000n : value!;
      const [, out] = await pub.readContract({ address: ROUTER, abi: routerAbi, functionName: "getAmountsOut", args: [net, [WBNB, token]] });
      const minOut = (out * 85n) / 100n;
      if (tr) {
        return s.client!.writeContract({ ...base, address: tr, abi: tapRouterAbi, functionName: "buy", args: [launcher, minOut, deadline], value, ...N(n), gas: SWAP_GAS } as any);
      }
      return s.client!.writeContract({
        ...base, address: ROUTER, abi: routerAbi, functionName: "swapExactETHForTokensSupportingFeeOnTransferTokens",
        args: [minOut, [WBNB, token], s.address!, deadline], value, ...N(n), gas: SWAP_GAS,
      } as any);
    }
    const bal = me?.tokenBal ?? 0n;
    if (bal === 0n) throw new Error("No tokens to sell — claim first");
    const [want] = await pub.readContract({ address: ROUTER, abi: routerAbi, functionName: "getAmountsIn", args: [round!.maxSellBnb, [token, WBNB]] });
    const amountIn = want < bal ? want : bal;
    const [, out] = await pub.readContract({ address: ROUTER, abi: routerAbi, functionName: "getAmountsOut", args: [amountIn, [token, WBNB]] });
    const minOut = (((out * keep) / 10000n) * 80n) / 100n;
    const spender = tr ?? ROUTER;
    let nonce = n;
    if (!approved.current && (me?.allowance ?? 0n) < amountIn) {
      await s.client!.writeContract({ ...base, address: token, abi: erc20Abi, functionName: "approve", args: [spender, maxUint256], ...N(nonce), gas: 80_000n } as any);
      approved.current = true;
      nonce = n + 1;
      nonceRef.current = n + 2;
    }
    if (tr) {
      return s.client!.writeContract({ ...base, address: tr, abi: tapRouterAbi, functionName: "sell", args: [launcher, amountIn, minOut, deadline], ...N(nonce), gas: SWAP_GAS + 100_000n } as any);
    }
    return s.client!.writeContract({
      ...base, address: ROUTER, abi: routerAbi, functionName: "swapExactTokensForETHSupportingFeeOnTransferTokens",
      args: [amountIn, minOut, [token, WBNB], s.address!, deadline], ...N(nonce), gas: SWAP_GAS,
    } as any);
  };

  const tap = useCallback(
    async (key: "b" | "s", value?: bigint): Promise<"sent" | "throttled" | "blocked"> => {
      if (!s.client || !s.address) {
        s.login();
        return "blocked";
      }
      const t = performance.now();
      const recent = sentAt.current.filter((x) => t - x < 1000);
      const last = recent[recent.length - 1] ?? 0;
      if (recent.length >= TAPS_PER_SECOND || t - last < MIN_GAP_MS) return "throttled";

      const postLaunch = round?.status === 1n && !!round?.token;
      // Don't fire more S taps than the position can fill.
      if (!postLaunch && key === "s" && me && round?.maxSellBnb) {
        const inflightSells = pending.filter((p) => p.key === "s").length;
        const sellsNeeded = Math.ceil(Number(me.value) / Number(round.maxSellBnb));
        if (inflightSells >= sellsNeeded) return "blocked";
      }

      if (!onChain.current) {
        try {
          await s.ensureChain();
          onChain.current = true;
        } catch (e: any) {
          setLastError(e?.message || "Wrong network");
          return "blocked";
        }
      }
      if (nonce.current === null) await resync();
      const n = nonce.current!;
      nonce.current = n + 1;
      sentAt.current = [...recent, t];
      const id = ++seq.current;
      setPending((p) => [...p, { id, key, at: Date.now() }]);

      try {
        if (postLaunch) {
          const hash = await swapTap(key, value, n);
          setPending((p) => p.map((x) => (x.id === id ? { ...x, hash } : x)));
          watch(hash, id, key);
          return "sent";
        }
        // The tap that sells the curve out also launches the token: give that one real gas.
        let gas = TAP_GAS;
        const remaining = round ? round.targetRaise - round.raised : 0n;
        if (key === "b" && value && remaining <= value * 2n) {
          gas = await pub
            .estimateContractGas({ account: s.address, address: launcher, abi: launcherAbi, functionName: "tapBuy", value })
            .then((g) => (g * 13n) / 10n)
            .catch(() => 12_000_000n);
        }
        const hash = await s.client.writeContract({
          account: s.client.account!,
          chain: CHAIN,
          address: launcher,
          abi: launcherAbi,
          functionName: key === "b" ? "tapBuy" : "tapSell",
          value: key === "b" ? value : undefined,
          ...N(n),
          gas,
          gasPrice: gasPrice.current ?? undefined,
        } as any);
        setPending((p) => p.map((x) => (x.id === id ? { ...x, hash } : x)));
        watch(hash, id, key);
        return "sent";
      } catch (e: any) {
        setPending((p) => p.filter((x) => x.id !== id));
        onChain.current = false;
        setLastError(/insufficient funds/i.test(e?.shortMessage || e?.message || "") ? "Not enough tBNB in your tap wallet: top it up." : e?.shortMessage?.split("\n")[0] || "Tap failed");
        await resync(); // the nonce we reserved was never used
        return "blocked";
      }
    },
    [s, launcher, round, me, pending, resync, onSettled],
  );

  return { tap, pending, rate, lastError, clearError: () => setLastError(null) };
}
