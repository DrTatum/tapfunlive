import { useEffect, useMemo, useRef, useState } from "react";
import { formatEther, type Address } from "viem";
import { useSession } from "./wallet";
import { pub } from "./useTap";
import { launcherAbi } from "./abi/launcher";
import { factoryAbi } from "./abi/factory";
import { tapRouterAbi } from "./abi/tapRouter";
import { CHAIN, EXPLORER, FACTORY, pendingRef } from "./config";

const ZERO = "0x0000000000000000000000000000000000000000";
const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const num = (v: bigint, d = 5) => Number(formatEther(v)).toLocaleString(undefined, { maximumFractionDigits: d });
const usd = (v: bigint, px: bigint | null) =>
  px ? `$${Number(formatEther((v * px) / 10n ** 18n)).toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "";

/**
 * Records a ?ref= link on-chain from the tap wallet, once it has gas. No popup: the tap wallet signs it.
 */
export function useAutoReferrer(balance: bigint | null) {
  const s = useSession();
  const tried = useRef(false);
  useEffect(() => {
    const ref = pendingRef();
    if (!ref || !FACTORY || !s.client || !s.address || tried.current) return;
    if (balance == null || balance < 10n ** 15n) return; // wait for gas
    const me = [s.address.toLowerCase(), s.owner?.toLowerCase()];
    const done = () => { try { localStorage.removeItem("tapfun-ref"); localStorage.setItem("tapfun-ref-done", "1"); } catch {} };
    if (me.includes(ref.toLowerCase())) return done();
    tried.current = true;
    (async () => {
      const current = await pub.readContract({ address: FACTORY as Address, abi: factoryAbi, functionName: "referrerOf", args: [s.address!] });
      if (current !== ZERO) return done();
      const hash = await s.client!.writeContract({
        account: s.client!.account!, chain: CHAIN, address: FACTORY as Address, abi: factoryAbi, functionName: "setReferrer", args: [ref],
      } as any);
      await pub.waitForTransactionReceipt({ hash });
      done();
    })().catch(() => { tried.current = false; });
  }, [s.client, s.address, s.owner, balance]);
}

export type EarnRound = { address: Address; symbol: string; name: string; creator: Address; launched: boolean; token: Address };
type Line = { round: EarnRound; role: string; earned: bigint; unclaimed: bigint; holders: Address[] };

/** Earnings tab: creator and referral rewards across every round of this factory, plus the post-launch router. */
export function Earnings({ addrs, rounds, px, mine }: { addrs: Address[]; rounds: EarnRound[]; px: bigint | null; mine: boolean }) {
  const s = useSession();
  const [lines, setLines] = useState<Line[] | null>(null);
  const [router, setRouter] = useState<{ addr: Address; earned: bigint; unclaimed: bigint; holders: Address[] } | null>(null);
  const [refs, setRefs] = useState<{ count: bigint; referrer: Address | null }>({ count: 0n, referrer: null });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ t: string; err?: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  const key = addrs.join() + rounds.map((r) => r.address).join();

  useEffect(() => {
    if (!FACTORY || !addrs.length) return;
    let live = true;
    const run = async () => {
      const F = FACTORY as Address;
      const head = await pub.multicall({
        contracts: [
          { address: F, abi: factoryAbi, functionName: "tapRouter" },
          ...addrs.map((a) => ({ address: F, abi: factoryAbi, functionName: "referralCount", args: [a] })),
          { address: F, abi: factoryAbi, functionName: "referrerOf", args: [addrs[0]] },
        ] as any,
        allowFailure: true,
      });
      const ok = (i: number, d: any) => (head[i]?.status === "success" ? head[i].result : d);
      const tr = ok(0, ZERO) as Address;
      const count = addrs.reduce((acc, _, i) => acc + (ok(1 + i, 0n) as bigint), 0n);
      const referrer = ok(1 + addrs.length, ZERO) as Address;

      const per = addrs.length * 2;
      const res = rounds.length
        ? await pub.multicall({
            contracts: rounds.flatMap((r) => addrs.flatMap((a) => [
              { address: r.address, abi: launcherAbi, functionName: "rewardsEarned", args: [a] },
              { address: r.address, abi: launcherAbi, functionName: "rewards", args: [a] },
            ])) as any,
            allowFailure: true,
          })
        : [];
      const out: Line[] = [];
      rounds.forEach((r, i) => {
        let earned = 0n, unclaimed = 0n;
        const holders: Address[] = [];
        addrs.forEach((a, j) => {
          const e = res[i * per + j * 2]?.status === "success" ? (res[i * per + j * 2].result as bigint) : 0n;
          const u = res[i * per + j * 2 + 1]?.status === "success" ? (res[i * per + j * 2 + 1].result as bigint) : 0n;
          earned += e; unclaimed += u;
          if (u > 0n) holders.push(a);
        });
        if (earned === 0n) return;
        const isCreator = addrs.some((a) => a.toLowerCase() === r.creator.toLowerCase());
        out.push({ round: r, role: isCreator ? "Creator" : "Referrals", earned, unclaimed, holders });
      });

      let rt = null as typeof router;
      if (tr !== ZERO) {
        const m = await pub.multicall({
          contracts: addrs.flatMap((a) => [
            { address: tr, abi: tapRouterAbi, functionName: "rewardsEarned", args: [a] },
            { address: tr, abi: tapRouterAbi, functionName: "rewards", args: [a] },
          ]) as any,
          allowFailure: true,
        });
        let earned = 0n, unclaimed = 0n;
        const holders: Address[] = [];
        addrs.forEach((a, j) => {
          const e = m[j * 2]?.status === "success" ? (m[j * 2].result as bigint) : 0n;
          const u = m[j * 2 + 1]?.status === "success" ? (m[j * 2 + 1].result as bigint) : 0n;
          earned += e; unclaimed += u;
          if (u > 0n) holders.push(a);
        });
        rt = { addr: tr, earned, unclaimed, holders };
      }
      if (!live) return;
      setLines(out);
      setRouter(rt);
      setRefs({ count, referrer: referrer === ZERO ? null : referrer });
    };
    run().catch(() => live && setLines((l) => l ?? []));
    const id = setInterval(() => run().catch(() => {}), 10_000);
    return () => { live = false; clearInterval(id); };
  }, [key, tick]);

  const tot = useMemo(() => {
    let creator = 0n, referral = 0n, unclaimed = 0n;
    for (const l of lines ?? []) {
      if (l.role === "Creator") creator += l.earned;
      else referral += l.earned;
      unclaimed += l.unclaimed;
    }
    if (router) { referral += router.earned; unclaimed += router.unclaimed; }
    return { creator, referral, unclaimed, total: creator + referral };
  }, [lines, router]);

  async function claimAll() {
    if (!s.client || !s.address) return s.login();
    setBusy(true);
    setNote(null);
    try {
      // The tap wallet pays the gas for every payout; the BNB goes to the address that earned it. No popups.
      const jobs: { address: `0x${string}`; abi: any; who: Address }[] = [];
      for (const l of lines ?? []) for (const h of l.holders) jobs.push({ address: l.round.address, abi: launcherAbi, who: h });
      if (router) for (const h of router.holders) jobs.push({ address: router.addr, abi: tapRouterAbi, who: h });
      if (!jobs.length) throw new Error("Nothing to claim yet.");
      const hashes: `0x${string}`[] = [];
      for (const j of jobs) {
        hashes.push(await s.client.writeContract({
          account: s.client.account!, chain: CHAIN, address: j.address, abi: j.abi, functionName: "claimRewards", args: [j.who],
        } as any));
      }
      await Promise.all(hashes.map((hash) => pub.waitForTransactionReceipt({ hash })));
      setNote({ t: `Claimed ${num(tot.unclaimed)} BNB.` });
      setTick((t) => t + 1);
    } catch (e: any) {
      const m: string = e?.shortMessage || e?.message || "Failed";
      setNote({ t: /insufficient funds/i.test(m) ? "Your tap wallet needs a little tBNB for gas: top it up." : m.split("\n")[0], err: true });
    } finally {
      setBusy(false);
    }
  }

  const link = `${location.origin}/?ref=${s.owner ?? addrs[0]}`;

  return (
    <>
      <section className="panel earn-hero">
        <div className="earn-total">
          <span>TOTAL EARNED</span>
          <b>{lines ? num(tot.total, 4) : "…"} <small>BNB</small></b>
          <em>{usd(tot.total, px)}</em>
        </div>
        <div className="earn-split">
          <div><span>Creator rewards</span><b>{num(tot.creator, 4)}</b><small>{usd(tot.creator, px)}</small></div>
          <div><span>Referral rewards</span><b>{num(tot.referral, 4)}</b><small>{usd(tot.referral, px)}</small></div>
          <div className="hot"><span>Ready to claim</span><b>{num(tot.unclaimed, 4)}</b><small>{usd(tot.unclaimed, px)}</small></div>
        </div>
        {mine && (
          <div className="earn-claim">
            <button className="primary big" disabled={busy || tot.unclaimed === 0n} onClick={claimAll}>
              {busy ? "Claiming…" : tot.unclaimed === 0n ? "Nothing to claim yet" : `Claim ${num(tot.unclaimed, 4)} BNB`}
            </button>
            {note && <p className={`small ${note.err ? "bad" : "good"}`}>{note.t}</p>}
          </div>
        )}
      </section>

      {mine && (
        <section className="panel">
          <h2>Your referral link</h2>
          <div className="ref-row">
            <code className="ref-link">{link}</code>
            <button className="primary" onClick={() => { navigator.clipboard?.writeText(link); setNote({ t: "Link copied." }); }}>Copy link</button>
            <a className="ghost button" target="_blank" href={`https://x.com/intent/post?text=${encodeURIComponent(`Two keys, one launch. B to buy, S to sell ⌨️\n\n${link}`)}`}>Share on X</a>
          </div>
          <p className="muted small">
            {refs.count.toString()} wallet{refs.count === 1n ? "" : "s"} joined with your link. You earn 0.5% of their taps in
            every round, and 0.25% of their B/S through tapfun.live after launch. Rewards go to {short(s.owner ?? addrs[0])}.
            {refs.referrer && <> You were referred by <a href={`/?view=profile&a=${refs.referrer}`}>{short(refs.referrer)}</a>.</>}
          </p>
        </section>
      )}

      <section className="panel">
        <h2>Earnings by token</h2>
        {!lines ? <p className="muted">Loading…</p> : lines.length === 0 && !router?.earned ? (
          <p className="muted">No rewards yet. Creators earn 0.5% of every tap in their rounds; referrers earn on the wallets they bring.</p>
        ) : (
          <div className="pf-table">
            <table>
              <thead><tr><th>Token</th><th>From</th><th>Earned</th><th>Unclaimed</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.round.address}>
                    <td><a href={`/?l=${l.round.address}`}>${l.round.symbol || "?"}</a> <small className="muted">{l.round.name}</small></td>
                    <td>{l.role === "Creator" ? "Tap fees · creator" : "Tap fees · referrals"}</td>
                    <td>{num(l.earned)} <small className="muted">{usd(l.earned, px)}</small></td>
                    <td className={l.unclaimed > 0n ? "good" : ""}>{num(l.unclaimed)}</td>
                  </tr>
                ))}
                {router && router.earned > 0n && (
                  <tr>
                    <td>All launched tokens</td>
                    <td>Site fee after launch</td>
                    <td>{num(router.earned)} <small className="muted">{usd(router.earned, px)}</small></td>
                    <td className={router.unclaimed > 0n ? "good" : ""}>{num(router.unclaimed)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          Plus, after a token graduates, its creator's share of the 3%/5% trading tax is paid by Flap straight to the
          launching wallet in BNB (not claimable here). See it on{" "}
          <a href={`${EXPLORER}/address/${s.owner ?? addrs[0]}#internaltx`} target="_blank">BscScan</a>.
        </p>
      </section>
    </>
  );
}
