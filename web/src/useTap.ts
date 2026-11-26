import { useCallback, useEffect, useRef, useState } from "react";
import { createPublicClient, fallback, http, parseAbiItem, type Address } from "viem";
import { CHAIN, RPC_URL, LAUNCHER, ROUTER, WBNB } from "./config";
import { routerAbi } from "./abi/router";
import { erc20Abi } from "viem";
import { launcherAbi } from "./abi/launcher";
import { factoryAbi } from "./abi/factory";
import { tapRouterAbi } from "./abi/tapRouter";

/** Several public RPCs: if one rate-limits or refuses a request, the next one answers. */
const RPCS = [
  RPC_URL,
  ...(CHAIN.id === 56
    ? ["https://bsc-rpc.publicnode.com", "https://bsc-dataseed1.defibit.io"]
    : ["https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://data-seed-prebsc-2-s1.bnbchain.org:8545"]),
].filter((u, i, a) => u && a.indexOf(u) === i);
export const pub = createPublicClient({
  chain: CHAIN,
  transport: fallback(RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
  batch: { multicall: true },
});

/** One recorded tap or post-launch site trade. `post`: made through the TapRouter after launch. */
export type Point = { i: number; time: number; isBuy: boolean; bnb: bigint; price: bigint; user: Address; tokens: bigint; post?: boolean };
const PAGE = 400n;

const G = [
  "name", "symbol", "factory", "sold", "targetRaise", "raised", "surplus", "price", "launchPrice", "maxBuyBnb",
  "maxSellBnb", "bnbUsd", "status", "saleDeadline", "tapCount", "tappers", "buyTaps", "sellTaps", "token",
  "predictedToken", "requireX", "tapsPerSecond", "tgeBps", "vestDuration", "launchedAt",
  "maxWalletUsd", "CURVE_SUPPLY", "launched", "creator", "creatorFeeBps", "pool", "progressBps",
] as const;
type GKey = (typeof G)[number];
export type Round = { [K in GKey]: any } & { loaded: true; dexPrice: bigint | null; tapRouter: Address | null };
export type Me = {
  balance: bigint; value: bigint; sellTokens: bigint; sellNet: bigint; claimable: bigint; claimed: bigint;
  refundable: bigint; netPaid: bigint; tokenBal: bigint; allowance: bigint; xId: bigint; xHandle: string;
  rewards: bigint;
};
export type Tap = { key: string; user: Address; isBuy: boolean; bnb: bigint; tokens: bigint; hash: string; block: bigint; usd: bigint; time?: number };

const tapped = parseAbiItem(
  "event Tapped(address indexed user, bool indexed isBuy, uint256 bnb, uint256 tokens, uint256 soldAfter, uint256 priceAfter, uint256 bnbUsd)",
);

export function useTap(account: Address | null, owner: Address | null = null) {
  const launcher = LAUNCHER as Address;
  const [round, setRound] = useState<Round | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  /** The connected wallet's own position, when it tapped before the tap wallet existed. */
  const [mainPos, setMainPos] = useState<{ balance: bigint; value: bigint; claimable: bigint; claimed: bigint; refundable: bigint; tokenBal: bigint } | null>(null);
  const [points, setPoints] = useState<Point[]>([]);
  const pointsRef = useRef<Point[]>([]);
  const postRef = useRef<Point[]>([]);
  const hasPoints = useRef<boolean | null>(import.meta.env.VITE_FORCE_LEGACY ? false : null);
  const legacy = useRef<Legacy>({ started: false, done: false, next: 0n });
  const [tape, setTape] = useState<Tap[]>([]);
  const [error, setError] = useState<string | null>(null);
  const fromBlock = useRef<bigint | null>(null);
  const tapRouterRef = useRef<Address | null | undefined>(undefined);

  const busy = useRef(false);
  const refresh = useCallback(async () => {
    if (!launcher || busy.current) return;
    busy.current = true;
    try {
      const res = await pub.multicall({
        contracts: G.map((functionName) => ({ address: launcher, abi: launcherAbi, functionName }) as any),
        allowFailure: true,
      });
      const r: any = { loaded: true };
      G.forEach((k, i) => (r[k] = res[i].status === "success" ? res[i].result : null));
      // The factory's post-launch router (B/S with the 0.5% referral fee), read once.
      if (tapRouterRef.current === undefined && r.factory) {
        tapRouterRef.current = await pub
          .readContract({ address: r.factory, abi: factoryAbi, functionName: "tapRouter" })
          .then((a) => (/^0x0+$/.test(a as string) ? null : (a as Address)))
          .catch(() => null);
      }
      r.tapRouter = tapRouterRef.current ?? null;
      // After launch the price that matters is the pool's: BNB per whole token on PancakeSwap.
      r.dexPrice = null;
      if (r.launched && r.token) {
        try {
          const [, out] = await pub.readContract({ address: ROUTER, abi: routerAbi, functionName: "getAmountsOut", args: [10n ** 18n, [r.token, WBNB]] });
          r.dexPrice = out;
        } catch {}
      }
      setRound(r);
      setError(null);

      if (account && r.factory) {
        const a = [account] as const;
        const calls: any[] = [
          ["balanceOf", a], ["positionValue", a], ["quoteSell", a], ["claimable", a], ["claimed", a],
          ["refundable", a], ["netPaid", a],
        ].map(([functionName, args]) => ({ address: launcher, abi: launcherAbi, functionName, args }));
        calls.push({ address: r.factory, abi: factoryAbi, functionName: "xIdOf", args: a });
        calls.push({ address: r.factory, abi: factoryAbi, functionName: "xHandleOf", args: a });
        const tok = r.launched ? r.token : null;
        if (tok) {
          calls.push({ address: tok, abi: erc20Abi, functionName: "balanceOf", args: a });
          calls.push({ address: tok, abi: erc20Abi, functionName: "allowance", args: [account, r.tapRouter ?? ROUTER] });
        }
        const rewardsAt = calls.length;
        calls.push({ address: launcher, abi: launcherAbi, functionName: "rewards", args: a });
        const m = await pub.multicall({ contracts: calls, allowFailure: true });
        const v = (i: number, d: any = 0n) => (m[i]?.status === "success" ? m[i].result : d);
        const qs = v(2, [0n, 0n]) as readonly [bigint, bigint];
        setMe({
          balance: v(0), value: v(1), sellTokens: qs[0], sellNet: qs[1], claimable: v(3), claimed: v(4),
          refundable: v(5), netPaid: v(6), tokenBal: tok ? v(9) : 0n, allowance: tok ? v(10) : 0n, xId: v(7), xHandle: v(8, ""),
          rewards: v(rewardsAt),
        });
      } else setMe(null);

      // ── history: read straight from the contract (no log ranges for the RPC to refuse) ──
      if (hasPoints.current !== false) {
        try {
          const count = (await pub.readContract({ address: launcher, abi: launcherAbi, functionName: "pointCount" })) as bigint;
          hasPoints.current = true;
          const have = BigInt(pointsRef.current.length);
          if (count > have) {
            const fresh: Point[] = [];
            for (let at = have; at < count; at += PAGE) {
              const page = (await pub.readContract({ address: launcher, abi: launcherAbi, functionName: "getPoints", args: [at, PAGE] })) as any[];
              page.forEach((p, k) => fresh.push({ i: Number(at) + k, time: Number(p.time), isBuy: p.isBuy, bnb: p.bnb, price: p.price, user: p.user, tokens: p.tokens }));
            }
            pointsRef.current = [...pointsRef.current, ...fresh];
          }
          // post-launch trades made through the site's router
          if (r.launched && r.tapRouter) {
            const n = (await pub.readContract({ address: r.tapRouter, abi: tapRouterAbi, functionName: "pointCount", args: [launcher] }).catch(() => 0n)) as bigint;
            const got = BigInt(postRef.current.length);
            for (let at = got; at < n; at += PAGE) {
              const page = (await pub.readContract({ address: r.tapRouter, abi: tapRouterAbi, functionName: "getPoints", args: [launcher, at, PAGE] })) as any[];
              postRef.current = [...postRef.current, ...page.map((p, k) => ({ i: Number(at) + k, time: Number(p.time), isBuy: p.isBuy, bnb: p.bnb, price: p.price, user: p.user, tokens: p.tokens, post: true }))];
            }
          }
          if (count > have || postRef.current.length) setPoints([...pointsRef.current, ...postRef.current]);
          const all = [...pointsRef.current, ...postRef.current].sort((a, b) => b.time - a.time || b.i - a.i).slice(0, 60);
          setTape(all.map((p) => ({
            key: `${p.post ? "r" : "c"}${p.i}`, user: p.user, isBuy: p.isBuy, bnb: p.bnb, tokens: p.tokens,
            usd: r.bnbUsd ?? 0n, hash: `${p.post ? "r" : "c"}${p.i}`, block: 0n, time: p.time,
          })));
        } catch {
          hasPoints.current = hasPoints.current ?? false; // rounds from the first factory have no history views
        }
      }
      if (hasPoints.current === false) {
        // Rounds from the first factory keep no history in the contract: rebuild it from the Tapped logs.
        // Walk back from the newest block in chunks the public RPC accepts, until every tap (tapCount) is found;
        // after that, only the new blocks are read on each refresh.
        if (!legacy.current.started) {
          legacy.current.started = true;
          void scanLegacy(launcher, Number(r.tapCount ?? 0), (pts) => {
            pointsRef.current = pts;
            setPoints([...pts]);
            setTape(toTape(pts, r.bnbUsd ?? 0n));
          }, legacy.current);
        } else if (legacy.current.done) {
          try {
            const head = await pub.getBlockNumber();
            const from = legacy.current.next;
            if (head >= from) {
              const to = head > from + 900n ? from + 900n : head;
              const logs = await pub.getLogs({ address: launcher, event: tapped, fromBlock: from, toBlock: to });
              legacy.current.next = to + 1n;
              if (logs.length) {
                const fresh = await logsToPoints(logs, pointsRef.current.length);
                pointsRef.current = [...pointsRef.current, ...fresh];
                setPoints([...pointsRef.current]);
                setTape(toTape(pointsRef.current, r.bnbUsd ?? 0n));
              }
            }
          } catch {}
        }
      }

      // ── the connected wallet's own position (taps made before the tap wallet) ──
      if (owner && account && owner.toLowerCase() !== account.toLowerCase()) {
        const o = [owner] as const;
        const calls: any[] = (["balanceOf", "positionValue", "claimable", "claimed", "refundable"] as const)
          .map((functionName) => ({ address: launcher, abi: launcherAbi, functionName, args: o }));
        if (r.launched && r.token) calls.push({ address: r.token, abi: erc20Abi, functionName: "balanceOf", args: o });
        const m = await pub.multicall({ contracts: calls, allowFailure: true });
        const v = (i: number) => (m[i]?.status === "success" ? (m[i].result as bigint) : 0n);
        setMainPos({ balance: v(0), value: v(1), claimable: v(2), claimed: v(3), refundable: v(4), tokenBal: v(5) });
      } else setMainPos(null);
    } catch (e: any) {
      setError(/limit|rate|429|timeout|fetch/i.test(e?.shortMessage || e?.message || "") ? "Network is busy, retrying…" : (e?.shortMessage || e?.message || "RPC error").split("\n")[0]);
    } finally {
      busy.current = false;
    }
  }, [launcher, account, owner]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 1000);
    return () => clearInterval(id);
  }, [refresh]);

  return { round, me, tape, error, refresh, launcher, points, mainPos };
}

type Legacy = { started: boolean; done: boolean; next: bigint };
const toTape = (pts: Point[], usd: bigint): Tap[] =>
  [...pts].sort((a, b) => b.time - a.time || b.i - a.i).slice(0, 60).map((p) => ({
    key: `c${p.i}`, user: p.user, isBuy: p.isBuy, bnb: p.bnb, tokens: p.tokens, usd, hash: `c${p.i}`, block: 0n, time: p.time,
  }));

/** Block timestamps, estimated from the chain's recent pace (one lookup instead of one per block). */
let pace: { block: bigint; time: number; sec: number } | null = null;
async function timeOf(block: bigint) {
  if (!pace) {
    const head = await pub.getBlock();
    const back = await pub.getBlock({ blockNumber: head.number > 2000n ? head.number - 2000n : 0n });
    const span = Number(head.number - back.number) || 1;
    pace = { block: head.number, time: Number(head.timestamp), sec: (Number(head.timestamp) - Number(back.timestamp)) / span };
  }
  return Math.round(pace.time - Number(pace.block - block) * pace.sec);
}
async function logsToPoints(logs: any[], start: number): Promise<Point[]> {
  const out: Point[] = [];
  for (const l of logs) {
    out.push({ i: start + out.length, time: await timeOf(l.blockNumber), isBuy: l.args.isBuy, bnb: l.args.bnb, price: l.args.priceAfter, user: l.args.user, tokens: l.args.tokens });
  }
  return out;
}

async function scanLegacy(launcher: Address, want: number, emit: (p: Point[]) => void, st: Legacy) {
  try {
    const head = await pub.getBlockNumber();
    st.next = head + 1n;
    let to = head, span = 5000n, found: any[] = [], tries = 0;
    while (found.length < want && to > 0n && tries < 1500) {
      tries++;
      const from = to > span ? to - span + 1n : 0n;
      try {
        const logs = await pub.getLogs({ address: launcher, event: tapped, fromBlock: from, toBlock: to });
        found = [...logs, ...found];
        to = from - 1n;
        if (logs.length) emit(await logsToPoints(found, 0));
      } catch {
        if (span <= 500n) { to = from - 1n; continue; }
        span /= 2n;
      }
    }
    found.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    emit(await logsToPoints(found, 0));
  } finally {
    st.done = true;
  }
}
