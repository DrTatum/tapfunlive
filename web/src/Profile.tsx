import { useEffect, useMemo, useState } from "react";
import { erc20Abi, formatEther, isAddress, parseAbiItem, type Address } from "viem";
import { useSession } from "./wallet";
import { pub } from "./useTap";
import { launcherAbi } from "./abi/launcher";
import { factoryAbi } from "./abi/factory";
import { routerAbi } from "./abi/router";
import { CHAIN, EXPLORER, FACTORY, ROUTER, WBNB } from "./config";
import { TopBar } from "./TopBar";
import { TapWalletPanel } from "./TapWallet";
import { Earnings } from "./Rewards";
import { forgetName, nameOf, useNames } from "./names";
import { CHAIN as CH } from "./config";

/**
 * Tapper profile: the wallet's bound X account plus everything it has done on Tap Fun Live.
 * Positions and launches come from contract views (cheap multicalls). Tap counts and realized PnL come from the
 * round's Tapped events, scanned backwards in chunks and cached in this browser.
 */

const WAD = 10n ** 18n;
const ZERO = "0x0000000000000000000000000000000000000000";
const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const num = (v: bigint, d = 4) => Number(formatEther(v)).toLocaleString(undefined, { maximumFractionDigits: d });
const signed = (v: bigint, d = 4) => `${v > 0n ? "+" : v < 0n ? "−" : ""}${num(v < 0n ? -v : v, d)}`;
const toUsd = (wei: bigint, px: bigint) => (wei * px) / WAD;
const usdStr = (wei: bigint, px: bigint | null, sign = false) => {
  if (!px) return "";
  const u = Number(formatEther(toUsd(wei < 0n ? -wei : wei, px)));
  const s = `$${u.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  return sign ? `${wei > 0n ? "+" : wei < 0n ? "−" : ""}${s}` : s;
};

const tappedEvent = parseAbiItem(
  "event Tapped(address indexed user, bool indexed isBuy, uint256 bnb, uint256 tokens, uint256 soldAfter, uint256 priceAfter, uint256 bnbUsd)",
);

type Row = {
  address: Address; name: string; symbol: string; status: bigint; creator: Address; token: Address;
  pool: Address; launched: boolean; saleDeadline: bigint; tappers: bigint; tapCount: bigint; raised: bigint;
  targetRaise: bigint; progressBps: bigint; creatorFeeBps: number;
  // the profile wallet in this round
  bal: bigint; netPaid: bigint; posValue: bigint; claimable: bigint; claimed: bigint; refundable: bigint;
  refunded: boolean; walletTokens: bigint; dexPrice: bigint;
};
type Taps = { b: number; s: number; buyBnb: bigint; sellBnb: bigint; buyTok: bigint; sellTok: bigint; done: boolean; pct: number };

const ROUND_FIELDS = [
  "name", "symbol", "status", "creator", "token", "pool", "launched", "saleDeadline", "tappers", "tapCount",
  "raised", "targetRaise", "progressBps", "creatorFeeBps",
] as const;
const USER_FIELDS = ["balanceOf", "netPaid", "positionValue", "claimable", "claimed", "refundable", "refunded"] as const;

/** Value now, in BNB: curve value while live, pool value after launch, refund if it timed out. */
function valueOf(r: Row) {
  if (r.launched) return ((r.bal - r.claimed + r.walletTokens) * r.dexPrice) / WAD;
  if (r.status === 2n) return r.refundable;
  return r.posValue;
}
const joined = (r: Row) => r.bal > 0n || r.netPaid > 0n || r.claimed > 0n || r.refunded;

export function ProfilePage() {
  const s = useSession();
  useNames();
  const q = new URLSearchParams(location.search).get("a") || "";
  const who = (isAddress(q) ? q : s.address) as Address | null;
  const mine = !!who && !!s.address && who.toLowerCase() === s.address.toLowerCase();
  // Your tap wallet taps; your connected wallet launches rounds and receives creator rewards. Show both.
  const addrs = (mine && s.owner && s.owner.toLowerCase() !== who!.toLowerCase() ? [who!, s.owner] : who ? [who] : []) as Address[];
  const [tab, setTab] = useState<"overview" | "earnings">(new URLSearchParams(location.search).get("tab") === "earnings" ? "earnings" : "overview");

  const [x, setX] = useState<{ handle: string; id: bigint } | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [px, setPx] = useState<bigint | null>(null);
  const [nonce, setNonce] = useState<number | null>(null);
  const [taps, setTaps] = useState<Record<string, Taps>>({});
  const [err, setErr] = useState<string | null>(null);

  // ── contract views ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!who || !FACTORY) return;
    let live = true;
    const F = FACTORY as Address;
    const run = async () => {
      try {
        const head = await pub.multicall({
          contracts: [
            { address: F, abi: factoryAbi, functionName: "xHandleOf", args: [who] },
            { address: F, abi: factoryAbi, functionName: "xIdOf", args: [who] },
            { address: F, abi: factoryAbi, functionName: "bnbUsd" },
            { address: F, abi: factoryAbi, functionName: "launcherCount" },
          ] as any,
          allowFailure: true,
        });
        const v = (i: number, d: any) => (head[i].status === "success" ? head[i].result : d);
        const n = v(3, 0n) as bigint;
        const idx = Array.from({ length: Number(n) }, (_, i) => BigInt(i));
        const lAddrs = idx.length
          ? ((await pub.multicall({
              contracts: idx.map((i) => ({ address: F, abi: factoryAbi, functionName: "launchers", args: [i] })),
              allowFailure: false,
            })) as Address[])
          : [];
        // Positions of every wallet on this profile (tap wallet + the connected wallet), summed.
        const users = addrs.length ? addrs : [who];
        const per = ROUND_FIELDS.length + USER_FIELDS.length * users.length;
        const res = lAddrs.length
          ? await pub.multicall({
              contracts: lAddrs.flatMap((address) => [
                ...ROUND_FIELDS.map((functionName) => ({ address, abi: launcherAbi, functionName })),
                ...users.flatMap((u) => USER_FIELDS.map((functionName) => ({ address, abi: launcherAbi, functionName, args: [u] }))),
              ]) as any,
              allowFailure: true,
            })
          : [];
        const base: Row[] = lAddrs.map((address, i) => {
          const g = (j: number, d: any = 0n) => (res[i * per + j]?.status === "success" ? res[i * per + j].result : d);
          const o: any = { address };
          ROUND_FIELDS.forEach((f, j) => (o[f] = g(j, f === "launched" ? false : f === "creatorFeeBps" ? 0 : f.match(/name|symbol/) ? "" : f.match(/creator|token|pool/) ? ZERO : 0n)));
          o.bal = 0n; o.netPaid = 0n; o.posValue = 0n; o.claimable = 0n; o.claimed = 0n; o.refundable = 0n; o.refunded = false;
          users.forEach((_, k) => {
            const u = ROUND_FIELDS.length + k * USER_FIELDS.length;
            o.bal += g(u); o.netPaid += g(u + 1); o.posValue += g(u + 2); o.claimable += g(u + 3); o.claimed += g(u + 4);
            o.refundable += g(u + 5); o.refunded ||= g(u + 6, false);
          });
          o.walletTokens = 0n; o.dexPrice = 0n;
          return o as Row;
        });
        // after launch: wallet token balance + pool price
        const post = base.filter((r) => r.launched && r.token !== ZERO && joined(r));
        if (post.length) {
          const m = await pub.multicall({
            contracts: post.flatMap((r) => [
              { address: ROUTER, abi: routerAbi, functionName: "getAmountsOut", args: [WAD, [r.token, WBNB]] },
              ...users.map((u) => ({ address: r.token, abi: erc20Abi, functionName: "balanceOf", args: [u] })),
            ]) as any,
            allowFailure: true,
          });
          const k = 1 + users.length;
          post.forEach((r, i) => {
            if (m[k * i].status === "success") r.dexPrice = (m[k * i].result as readonly bigint[])[1];
            users.forEach((_, j) => { if (m[k * i + 1 + j].status === "success") r.walletTokens += m[k * i + 1 + j].result as bigint; });
          });
        }
        const tx = await pub.getTransactionCount({ address: who });
        if (!live) return;
        setX({ handle: v(0, ""), id: v(1, 0n) });
        setPx(v(2, null));
        setRows(base);
        setNonce(tx);
        setErr(null);
      } catch (e: any) {
        if (live) setErr(e?.shortMessage || e?.message || "RPC error");
      }
    };
    run();
    const id = setInterval(run, 10_000);
    return () => { live = false; clearInterval(id); };
  }, [who, addrs.join()]);

  // ── tap history from events, one round at a time ──────────────────────────
  const joinedRows = useMemo(() => (rows ?? []).filter(joined), [rows]);
  useEffect(() => {
    if (!who || !joinedRows.length) return;
    let live = true;
    (async () => {
      for (const r of joinedRows) {
        if (!live) return;
        const fromChain = await tapsFromHistory(addrs.length ? addrs : [who], r).catch(() => null);
        if (fromChain) { if (live) setTaps((m) => ({ ...m, [r.address]: fromChain })); continue; }
        await scanTaps(who, r, (t) => live && setTaps((m) => ({ ...m, [r.address]: t })), () => live);
      }
    })();
    return () => { live = false; };
  }, [who, joinedRows.map((r) => r.address).join()]);

  // ── totals ────────────────────────────────────────────────────────────────
  const tot = useMemo(() => {
    let invested = 0n, value = 0n, pnl = 0n, b = 0, sCount = 0, vol = 0n, wins = 0, counted = 0, allDone = true;
    for (const r of joinedRows) {
      const t = taps[r.address];
      const val = valueOf(r);
      value += val;
      // With the full tap history: realized + unrealized. Before it lands: net BNB in as the cost basis.
      const cost = t?.done ? t.buyBnb - t.sellBnb : r.netPaid;
      const p = val - cost;
      invested += t?.done ? t.buyBnb : r.netPaid;
      pnl += p;
      if (t) { b += t.b; sCount += t.s; vol += t.buyBnb + t.sellBnb; }
      if (!t?.done) allDone = false;
      counted++;
      if (p > 0n) wins++;
    }
    return { invested, value, pnl, b, s: sCount, vol, wins, counted, allDone };
  }, [joinedRows, taps]);
  const launchedByMe = (rows ?? []).filter((r) => addrs.some((a) => r.creator.toLowerCase() === a.toLowerCase()));

  if (!FACTORY) return <Shell><div className="panel notice"><b>No factory configured.</b></div></Shell>;
  if (!who)
    return (
      <Shell>
        <section className="panel">
          <p>Connect a wallet to see your profile, or open someone's with <code>?view=profile&amp;a=0x…</code>.</p>
          <button className="primary" onClick={s.login} disabled={!s.ready}>{s.mode === "privy" ? "Log in" : "Connect wallet"}</button>
        </section>
      </Shell>
    );

  const handle = x?.handle || (mine ? s.xHandle : "") || "";
  const display = nameOf(who) || (mine && s.owner ? nameOf(s.owner) : "");
  const avatar = handle ? `https://unavatar.io/x/${handle}` : null;

  return (
    <Shell>
      <section className="panel profile-head">
        <div className="pf-id">
          {avatar ? <img src={avatar} alt="" /> : <div className="pf-blank">?</div>}
          <div>
            <h1>{display || (handle ? <a href={`https://x.com/${handle}`} target="_blank">@{handle}</a> : short(mine && s.owner ? s.owner : who))}</h1>
            {mine && <NameEditor current={display} />}
            <p className="muted">
              <a href={`${EXPLORER}/address/${who}`} target="_blank">{short(who)}</a>
              {" · "}
              {x?.handle ? <span className="good">X verified on-chain ✓</span> : null}
            </p>
          </div>
        </div>
        {mine && (
          <button className="ghost" onClick={() => navigator.clipboard?.writeText(`${location.origin}/?view=profile&a=${who}`)}>
            Copy profile link
          </button>
        )}
      </section>

      {err && <div className="panel notice">Couldn't reach {CHAIN.name}: {err}</div>}

      <nav className="pf-tabs">
        <button className={tab === "overview" ? "on" : ""} onClick={() => setTab("overview")}>Overview</button>
        <button className={tab === "earnings" ? "on" : ""} onClick={() => setTab("earnings")}>Earnings 💰</button>
      </nav>

      {tab === "earnings" ? (
        <Earnings addrs={addrs} rounds={rows ?? []} px={px} mine={mine} />
      ) : (
      <>
      {mine && <TapWalletPanel />}

      <div className="pf-stats">
        <Tile k="PNL" v={rows ? `${signed(tot.pnl)} BNB` : "…"} sub={usdStr(tot.pnl, px, true)} tone={tot.pnl > 0n ? "good" : tot.pnl < 0n ? "bad" : ""} />
        <Tile k="VALUE NOW" v={rows ? `${num(tot.value)} BNB` : "…"} sub={usdStr(tot.value, px)} />
        <Tile k="PUT IN" v={rows ? `${num(tot.invested)} BNB` : "…"} sub={usdStr(tot.invested, px)} />
        <Tile k="TAPS" v={rows ? `${tot.b + tot.s}` : "…"} sub={`${tot.b} B · ${tot.s} S${tot.allDone ? "" : " · counting…"}`} />
        <Tile k="VOLUME" v={rows ? `${num(tot.vol, 3)} BNB` : "…"} sub={usdStr(tot.vol, px)} />
        <Tile k="ROUNDS" v={rows ? `${tot.counted}` : "…"} sub={tot.counted ? `${tot.wins} in profit` : "none yet"} />
        <Tile k="LAUNCHED" v={rows ? `${launchedByMe.length}` : "…"} sub={`${launchedByMe.filter((r) => r.launched).length} graduated`} />
        <Tile k="CHAIN TXS" v={nonce == null ? "…" : `${nonce}`} sub={`all-time on ${CHAIN.name}`} />
      </div>

      <section className="panel">
        <h2>Rounds tapped</h2>
        {!rows ? <p className="muted">Loading…</p> : joinedRows.length === 0 ? (
          <p className="muted">No taps yet. <a href="/">Find a live round →</a></p>
        ) : (
          <div className="pf-table">
            <table>
              <thead><tr><th>Token</th><th>Status</th><th>Taps</th><th>Put in</th><th>Value now</th><th>PnL</th></tr></thead>
              <tbody>
                {joinedRows.map((r) => {
                  const t = taps[r.address];
                  const val = valueOf(r);
                  const cost = t?.done ? t.buyBnb - t.sellBnb : r.netPaid;
                  const p = val - cost;
                  return (
                    <tr key={r.address}>
                      <td><a href={`/?l=${r.address}`}>${r.symbol || "?"}</a> <small className="muted">{r.name}</small></td>
                      <td>{statusLabel(r)}</td>
                      <td>{t ? `${t.b} B · ${t.s} S${t.done ? "" : ` · ${t.pct}%`}` : "…"}</td>
                      <td>{num(t?.done ? t.buyBnb : r.netPaid)}</td>
                      <td>{num(val)}{r.launched && r.dexPrice === 0n ? <small className="muted"> no pool price</small> : null}</td>
                      <td className={p > 0n ? "good" : p < 0n ? "bad" : ""}>{signed(p)} <small>{usdStr(p, px, true)}</small></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          BNB. PnL = what you took out on S taps + what you hold now − what you put in on B taps. Holdings are valued on the
          curve while live, at the PancakeSwap price after launch, or at the refund if the round closed. Trades made
          directly on PancakeSwap after launch count only through your current token balance.
        </p>
      </section>

      <section className="panel">
        <h2>Tokens launched</h2>
        {!rows ? <p className="muted">Loading…</p> : launchedByMe.length === 0 ? (
          <p className="muted">None yet. {mine && <a href="/?view=create">Launch one →</a>}</p>
        ) : (
          <div className="pf-table">
            <table>
              <thead><tr><th>Token</th><th>Status</th><th>Raised</th><th>Tappers</th><th>Taps</th><th>Creator reward</th></tr></thead>
              <tbody>
                {launchedByMe.map((r) => (
                  <tr key={r.address}>
                    <td><a href={`/?l=${r.address}`}>${r.symbol || "?"}</a> <small className="muted">{r.name}</small></td>
                    <td>{statusLabel(r)}</td>
                    <td>{num(r.raised, 3)} / {num(r.targetRaise, 2)} <small className="muted">({(Number(r.progressBps) / 100).toFixed(0)}%)</small></td>
                    <td>{r.tappers.toString()}</td>
                    <td>{r.tapCount.toString()}</td>
                    <td>
                      {(r.creatorFeeBps / 100).toFixed(0)}% of tax
                      {r.launched && r.token !== ZERO && <> · <a href={`${EXPLORER}/address/${r.creator}#internaltx`} target="_blank">payouts</a></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="page profile"><TopBar />{children}</div>;
}

function Tile({ k, v, sub, tone = "" }: { k: string; v: string; sub?: string; tone?: string }) {
  return (
    <div className={`stat pf-tile ${tone}`}>
      <span>{k}</span>
      <b>{v}</b>
      {sub ? <small>{sub}</small> : <small>&nbsp;</small>}
    </div>
  );
}

function statusLabel(r: Row) {
  if (r.launched) return <span className="pill on">LAUNCHED</span>;
  if (r.status === 2n) return <span className="pill">{r.refunded ? "REFUNDED" : "CLOSED"}</span>;
  return <span className="pill live">LIVE</span>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tap history scanner
// ─────────────────────────────────────────────────────────────────────────────

const MAX_LOOKBACK_SECONDS = 30 * 86400;

/** First block at or after `ts`, by binary search on block timestamps. */
async function blockAt(ts: bigint, head: { number: bigint; timestamp: bigint }) {
  if (ts >= head.timestamp) return head.number;
  let lo = 0n, hi = head.number;
  // narrow the start with an estimate (BSC blocks are under a second)
  const guess = head.number - (head.timestamp - ts) * 3n;
  if (guess > 0n) {
    const g = await pub.getBlock({ blockNumber: guess });
    if (g.timestamp <= ts) lo = guess;
  }
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    const b = await pub.getBlock({ blockNumber: mid });
    if (b.timestamp < ts) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * Walks the round's Tapped events for `user`, newest first, until the history explains the wallet's current
 * position (tokens bought − sold = curve balance) or the lookback runs out. Progress is cached per round.
 */
/** Rounds from the current factory record every tap: read this wallet's straight from the contract. */
async function tapsFromHistory(users: Address[], r: Row): Promise<Taps> {
  const t: Taps = { b: 0, s: 0, buyBnb: 0n, sellBnb: 0n, buyTok: 0n, sellTok: 0n, done: true, pct: 100 };
  for (const u of users) {
    const ids = (await pub.readContract({ address: r.address, abi: launcherAbi, functionName: "userTapIds", args: [u] })) as readonly number[];
    if (!ids.length) continue;
    const res = await pub.multicall({
      contracts: ids.map((id) => ({ address: r.address, abi: launcherAbi, functionName: "getPoints", args: [BigInt(id), 1n] })) as any,
      allowFailure: false,
    });
    for (const page of res as any[]) {
      const p = page[0];
      if (!p) continue;
      if (p.isBuy) { t.b++; t.buyBnb += p.bnb; t.buyTok += p.tokens; } else { t.s++; t.sellBnb += p.bnb; t.sellTok += p.tokens; }
    }
  }
  return t;
}

async function scanTaps(user: Address, r: Row, emit: (t: Taps) => void, alive: () => boolean) {
  const key = `tapfun-taps:${CHAIN.id}:${r.address}:${user}`.toLowerCase();
  type Cache = { from: string; to: string; b: number; s: number; buyBnb: string; sellBnb: string; buyTok: string; sellTok: string; done: boolean };
  let c: Cache | null = null;
  try { c = JSON.parse(localStorage.getItem(key) || "null"); } catch {}

  const head = await pub.getBlock();
  const end = r.status === 0n ? head.number : await blockAt(r.saleDeadline, head).catch(() => head.number);
  const floorTs = (r.saleDeadline < head.timestamp ? r.saleDeadline : head.timestamp) - BigInt(MAX_LOOKBACK_SECONDS);
  const floor = await blockAt(floorTs, head).catch(() => (head.number > 6_000_000n ? head.number - 6_000_000n : 0n));

  const st = {
    b: c?.b ?? 0, s: c?.s ?? 0,
    buyBnb: BigInt(c?.buyBnb ?? 0), sellBnb: BigInt(c?.sellBnb ?? 0),
    buyTok: BigInt(c?.buyTok ?? 0), sellTok: BigInt(c?.sellTok ?? 0),
  };
  const add = (logs: any[]) => {
    for (const l of logs) {
      if (l.args.isBuy) { st.b++; st.buyBnb += l.args.bnb; st.buyTok += l.args.tokens; }
      else { st.s++; st.sellBnb += l.args.bnb; st.sellTok += l.args.tokens; }
    }
  };
  const save = (from: bigint, to: bigint, done: boolean) => {
    const t: Taps = { ...st, done, pct: Math.min(100, Math.round(Number(to - from) / Math.max(1, Number(to - floor)) * 100)) };
    emit(t);
    try {
      localStorage.setItem(key, JSON.stringify({ from: from.toString(), to: to.toString(), b: st.b, s: st.s,
        buyBnb: st.buyBnb.toString(), sellBnb: st.sellBnb.toString(), buyTok: st.buyTok.toString(), sellTok: st.sellTok.toString(), done }));
    } catch {}
  };
  const explained = () => st.b + st.s > 0 && st.buyTok - st.sellTok === r.bal;

  // Public RPCs cap getLogs ranges; start wide and shrink on refusal.
  let span = 50_000n;
  const get = async (from: bigint, to: bigint): Promise<{ logs: any[]; to: bigint } | null> => {
    for (;;) {
      try {
        const logs = await pub.getLogs({ address: r.address, event: tappedEvent, args: { user }, fromBlock: from, toBlock: to });
        return { logs, to };
      } catch {
        if (span <= 1_000n) return null;
        span /= 4n;
        if (to - from + 1n > span) to = from + span - 1n;
      }
    }
  };

  // 1. blocks newer than the cached window
  let hi = c ? BigInt(c.to) : end;
  if (c && hi < end) {
    let a = hi + 1n;
    while (a <= end && alive()) {
      const got = await get(a, a + span - 1n > end ? end : a + span - 1n);
      if (!got) break;
      add(got.logs);
      a = got.to + 1n;
    }
    hi = a - 1n;
  }
  // 2. older blocks, newest first, until the history explains the position or the lookback runs out
  let lo = c ? BigInt(c.from) : end + 1n;
  if (c?.done) return save(lo, hi, true);
  while (lo > floor && alive() && !explained()) {
    const a = lo - span > floor ? lo - span : floor;
    const got = await get(a, lo - 1n);
    if (!got) break;
    add(got.logs);
    // if the span shrank, only [a, got.to] was read: the rest of [got.to + 1, lo - 1] is retried next pass
    if (got.to < lo - 1n) {
      const rest = await get(got.to + 1n, lo - 1n);
      if (!rest) break;
      add(rest.logs);
    }
    lo = a;
    save(lo, hi, false);
  }
  save(lo, hi, explained() || lo <= floor);
}

/** Pick a display name: unique across the site (any case), set by the tap wallet with no popup. */
function NameEditor({ current }: { current: string }) {
  const s = useSession();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(current);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const valid = /^[A-Za-z0-9_.\- ]{3,24}$/.test(v) && !/^ | $/.test(v);
  const save = async () => {
    if (!s.client || !s.address || !FACTORY) return;
    setBusy(true); setMsg(null);
    try {
      const F = FACTORY as Address;
      const holder = (await pub.readContract({ address: F, abi: factoryAbi, functionName: "nameTakenBy", args: [v] })) as string;
      if (holder !== ZERO && holder.toLowerCase() !== s.address.toLowerCase()) throw new Error("That name is taken. Try another.");
      const hash = await s.client.writeContract({ account: s.client.account!, chain: CH, address: F, abi: factoryAbi, functionName: "setName", args: [v], gas: 200_000n } as any);
      await pub.waitForTransactionReceipt({ hash });
      forgetName(s.address);
      setMsg({ t: "Saved." }); setOpen(false);
    } catch (e: any) {
      const m: string = e?.shortMessage || e?.message || "Failed";
      setMsg({ t: /insufficient funds/i.test(m) ? "Your tap wallet needs a little tBNB for gas: top it up." : /NameTaken/.test(m) ? "That name is taken. Try another." : m.split("\n")[0], err: true });
    } finally { setBusy(false); }
  };
  if (!open) return (
    <p className="name-edit">
      <button className="linkish" onClick={() => { setV(current); setOpen(true); }}>{current ? "Change name" : "Set your name"}</button>
      {msg && <span className={`small ${msg.err ? "bad" : "good"}`}> {msg.t}</span>}
    </p>
  );
  return (
    <div className="name-edit row">
      <input autoFocus maxLength={24} placeholder="your name" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && valid && save()} />
      <button className="primary" disabled={!valid || busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
      <button className="ghost" onClick={() => setOpen(false)}>Cancel</button>
      <span className={`small ${msg?.err ? "bad" : "muted"}`}>{msg?.t ?? "3–24 letters, numbers, spaces, _ - . · one per person"}</span>
    </div>
  );
}
