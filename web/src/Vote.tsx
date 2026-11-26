import { useCallback, useEffect, useState } from "react";
import { formatEther, parseEther, type Address } from "viem";
import { TopBar } from "./TopBar";
import { useSession } from "./wallet";
import { pub } from "./useTap";
import { factoryAbi } from "./abi/factory";
import { launcherAbi } from "./abi/launcher";
import { houseVaultAbi, houseVaultFactoryAbi, houseVoteAbi } from "./abi/house";
import { CHAIN, EXPLORER, FACTORY } from "./config";

const ZERO = /^0x0{40}$/i;
const fmt = (v?: bigint | null, d = 3) => (v == null ? "—" : Number(formatEther(v)).toLocaleString(undefined, { maximumFractionDigits: d }));
const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

/** The House Vault factory and House Vote of this site's launcher factory (null when not deployed yet). */
export function useHouse() {
  const [h, setH] = useState<{ vaultFactory: Address; vote: Address } | null | undefined>(undefined);
  useEffect(() => {
    if (!FACTORY) return setH(null);
    (async () => {
      try {
        const vaultFactory = (await pub.readContract({ address: FACTORY as Address, abi: factoryAbi, functionName: "vaultFactory" })) as Address;
        if (ZERO.test(vaultFactory)) return setH(null);
        const vote = (await pub.readContract({ address: vaultFactory, abi: houseVaultFactoryAbi, functionName: "vote" })) as Address;
        setH({ vaultFactory, vote });
      } catch {
        setH(null);
      }
    })();
  }, []);
  return h;
}

type Row = {
  vault: Address; token: Address; launcher: Address; name: string; symbol: string;
  votes: bigint; mine: bigint; burned: bigint; spent: bigint; pool: bigint;
};

type Week = { epoch: bigint; end: bigint; pot: bigint; total: bigint };

export function VotePage() {
  const s = useSession();
  const house = useHouse();
  const [week, setWeek] = useState<Week | null>(null);
  const [last, setLast] = useState<(Week & { unpaid: Address[] }) | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [potAdd, setPotAdd] = useState("0.1");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));
  const me = s.address;

  const load = useCallback(async () => {
    if (!house) return;
    const { vaultFactory, vote } = house;
    const e = (await pub.readContract({ address: vote, abi: houseVoteAbi, functionName: "epoch" })) as bigint;
    const [end, pot, total] = (await pub.multicall({
      contracts: [
        { address: vote, abi: houseVoteAbi, functionName: "epochEnd", args: [e] },
        { address: vote, abi: houseVoteAbi, functionName: "pot", args: [e] },
        { address: vote, abi: houseVoteAbi, functionName: "totalVotes", args: [e] },
      ],
      allowFailure: false,
    })) as [bigint, bigint, bigint];
    setWeek({ epoch: e, end, pot, total });

    if (e > 0n) {
      const p = e - 1n;
      const [lend, lpot, ltotal, standing] = (await pub.multicall({
        contracts: [
          { address: vote, abi: houseVoteAbi, functionName: "epochEnd", args: [p] },
          { address: vote, abi: houseVoteAbi, functionName: "pot", args: [p] },
          { address: vote, abi: houseVoteAbi, functionName: "totalVotes", args: [p] },
          { address: vote, abi: houseVoteAbi, functionName: "standings", args: [p] },
        ],
        allowFailure: false,
      })) as [bigint, bigint, bigint, [Address[], bigint[]]];
      const voted = standing[0];
      const paid = voted.length
        ? ((await pub.multicall({
            contracts: voted.map((v) => ({ address: vote, abi: houseVoteAbi, functionName: "paid", args: [p, v] }) as const),
            allowFailure: false,
          })) as boolean[])
        : [];
      setLast({ epoch: p, end: lend, pot: lpot, total: ltotal, unpaid: voted.filter((_, i) => !paid[i]) });
    } else setLast(null);

    const n = (await pub.readContract({ address: vaultFactory, abi: houseVaultFactoryAbi, functionName: "vaultCount" })) as bigint;
    const from = n > 200n ? n - 200n : 0n;
    const [vaults, tokens] = (await pub.readContract({
      address: vaultFactory, abi: houseVaultFactoryAbi, functionName: "getVaults", args: [from, n - from],
    })) as [Address[], Address[]];
    if (!vaults.length) return setRows([]);
    const per = 6;
    const calls = vaults.flatMap((v) => [
      { address: v, abi: houseVaultAbi, functionName: "launcher" },
      { address: vote, abi: houseVoteAbi, functionName: "votes", args: [e, v] },
      { address: vote, abi: houseVoteAbi, functionName: "votesBy", args: [e, me ?? "0x0000000000000000000000000000000000000000", v] },
      { address: v, abi: houseVaultAbi, functionName: "tokensBurned" },
      { address: v, abi: houseVaultAbi, functionName: "buybackSpent" },
      { address: v, abi: houseVaultAbi, functionName: "buybackPool" },
    ]) as any[];
    const r = await pub.multicall({ contracts: calls, allowFailure: true });
    const val = (i: number) => (r[i]?.status === "success" ? (r[i].result as any) : null);
    const launchers = vaults.map((_, i) => val(i * per) as Address);
    const names = await pub.multicall({
      contracts: launchers.flatMap((l) => [
        { address: l, abi: launcherAbi, functionName: "name" },
        { address: l, abi: launcherAbi, functionName: "symbol" },
      ]) as any[],
      allowFailure: true,
    });
    setRows(
      vaults.map((v, i) => ({
        vault: v, token: tokens[i], launcher: launchers[i],
        name: (names[i * 2]?.result as string) ?? "", symbol: (names[i * 2 + 1]?.result as string) ?? "?",
        votes: (val(i * per + 1) as bigint) ?? 0n, mine: me ? ((val(i * per + 2) as bigint) ?? 0n) : 0n,
        burned: (val(i * per + 3) as bigint) ?? 0n, spent: (val(i * per + 4) as bigint) ?? 0n, pool: (val(i * per + 5) as bigint) ?? 0n,
      })).sort((a, b) => (b.votes > a.votes ? 1 : b.votes < a.votes ? -1 : 0)),
    );
  }, [house, me]);

  useEffect(() => {
    void load().catch(() => {});
    const id = setInterval(() => { void load().catch(() => {}); setNow(Math.floor(Date.now() / 1000)); }, 8000);
    return () => clearInterval(id);
  }, [load]);

  async function send(key: string, fn: "vote" | "deposit" | "payoutAll" | "rollover", args: any[], value?: bigint) {
    if (!house) return;
    if (!s.client || !s.address) return s.login();
    setBusy(key);
    setMsg(null);
    try {
      const { request } = await pub.simulateContract({
        account: s.address, address: house.vote, abi: houseVoteAbi, functionName: fn, args, value,
      } as any);
      const hash = await s.client.writeContract({ ...(request as any), account: s.client.account!, chain: CHAIN });
      await pub.waitForTransactionReceipt({ hash, timeout: 30_000 });
      setMsg({ ok: true, text: fn === "vote" ? "Vote counted. Your BNB went into that token's buybacks." : fn === "deposit" ? "Added to this week's pot." : "Done." });
      await load();
    } catch (e: any) {
      const t = (e?.shortMessage || e?.message || "Failed").split("\n")[0];
      setMsg({ ok: false, text: /insufficient funds/i.test(t) ? "Not enough tBNB in your tap wallet: top it up." : /VoteTooSmall/.test(t) ? "The smallest vote is 0.001 BNB." : t });
    } finally {
      setBusy(null);
    }
  }

  const left = week ? Math.max(0, Number(week.end) - now) : 0;
  const days = Math.floor(left / 86400), hrs = Math.floor((left % 86400) / 3600), mins = Math.floor((left % 3600) / 60);

  return (
    <div className="page vote">
      <TopBar />
      <section className="vote-hero">
        <span className="eyebrow">HOUSE VOTE · 投票</span>
        <h1>Which tokens does the House buy back?</h1>
        <p>
          Every week, half of the House's table profit goes into the pot. When the week ends, the pot is split between
          tokens by their votes and spent on buybacks that are burned. You vote with BNB: every vote also goes straight
          into that token's buybacks.
        </p>
      </section>

      {house === undefined ? (
        <p className="muted">Loading…</p>
      ) : house === null ? (
        <div className="panel notice">The House Vote isn't deployed on this factory yet. It's set up from the <a href="/?view=deploy">setup page</a>.</div>
      ) : (
        <>
          <div className="vote-stats">
            <div className="vstat"><span>Week</span><b>{week ? String(week.epoch + 1n) : "—"}</b><small>{week ? `ends in ${days}d ${hrs}h ${mins}m` : ""}</small></div>
            <div className="vstat pot"><span>This week's pot</span><b>{fmt(week?.pot)} BNB</b><small>split by votes when the week ends</small></div>
            <div className="vstat"><span>Votes cast</span><b>{fmt(week?.total)} BNB</b><small>every vote buys its token</small></div>
          </div>

          {msg && <p className={msg.ok ? "good" : "warn"}>{msg.text}</p>}

          {last && (last.unpaid.length > 0 || (last.total === 0n && last.pot > 0n)) && (
            <div className="panel notice">
              Week {String(last.epoch + 1n)} has ended with {fmt(last.pot)} BNB in the pot.{" "}
              {last.total === 0n ? (
                <button className="primary" disabled={!!busy} onClick={() => send("roll", "rollover", [last.epoch])}>Roll it into this week</button>
              ) : (
                <button className="primary" disabled={!!busy} onClick={() => send("pay", "payoutAll", [last.epoch])}>Pay it out to {last.unpaid.length} token{last.unpaid.length === 1 ? "" : "s"}</button>
              )}{" "}
              <span className="muted small">Anyone can do this.</span>
            </div>
          )}

          <section className="panel vote-board">
            <h2>Standings</h2>
            {rows === null ? (
              <p className="muted">Loading tokens…</p>
            ) : rows.length === 0 ? (
              <p className="muted">No launched tokens have a House Vault yet. Tokens launched on this factory get one automatically.</p>
            ) : (
              <table className="vote-table">
                <thead>
                  <tr><th>#</th><th>Token</th><th>Votes</th><th>Share</th><th>Pot share now</th><th>Burned</th><th>Vote</th></tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const share = week && week.total > 0n ? Number((r.votes * 10000n) / week.total) / 100 : 0;
                    const potShare = week && week.total > 0n ? (week.pot * r.votes) / week.total : 0n;
                    const a = amount[r.vault] ?? "0.01";
                    let wei: bigint | null = null;
                    try { wei = parseEther(a); } catch {}
                    return (
                      <tr key={r.vault} className={r.mine > 0n ? "mine" : ""}>
                        <td>{i + 1}</td>
                        <td>
                          <a href={`/?l=${r.launcher}`}><b>${r.symbol}</b></a> <span className="muted small">{r.name}</span>
                          {r.mine > 0n && <div className="small good">you voted {fmt(r.mine)} BNB</div>}
                        </td>
                        <td>{fmt(r.votes)} BNB</td>
                        <td>
                          <div className="vbar"><div style={{ width: `${share}%` }} /></div>
                          {share.toFixed(1)}%
                        </td>
                        <td>{fmt(potShare)} BNB</td>
                        <td>{Number(formatEther(r.burned)).toLocaleString(undefined, { maximumFractionDigits: 0 })}</td>
                        <td>
                          <div className="vote-act">
                            <input value={a} inputMode="decimal" onChange={(e) => setAmount((m) => ({ ...m, [r.vault]: e.target.value }))} />
                            <button className="primary" disabled={!!busy || !wei || wei < parseEther("0.001")} onClick={() => send(r.vault, "vote", [r.vault], wei!)}>
                              {busy === r.vault ? "…" : "Vote"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <p className="muted small">
              Votes are sent from your tap wallet. The smallest vote is 0.001 BNB. A week with no votes rolls its pot into
              the next one. Contract: <a href={`${EXPLORER}/address/${house.vote}`} target="_blank">{short(house.vote)}</a>
            </p>
          </section>

          <section className="panel">
            <h2>Add to the pot</h2>
            <p className="muted">The House adds half of its table profit here each week. Anyone can add more.</p>
            <div className="row">
              <input value={potAdd} inputMode="decimal" onChange={(e) => setPotAdd(e.target.value)} style={{ maxWidth: 160 }} />
              <button className="primary" disabled={!!busy} onClick={() => { try { void send("pot", "deposit", [], parseEther(potAdd)); } catch {} }}>
                {busy === "pot" ? "…" : "Add BNB"}
              </button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

/** The token's House Vault on its round page: tax in, House and creator shares, buybacks and burns. */
export function VaultPanel({ token, symbol }: { token: Address; symbol: string }) {
  const s = useSession();
  const house = useHouse();
  const [v, setV] = useState<Address | null | undefined>(undefined);
  const [st, setSt] = useState<Record<string, bigint> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!house) return;
    const vault = (await pub.readContract({ address: house.vaultFactory, abi: houseVaultFactoryAbi, functionName: "vaultOf", args: [token] })) as Address;
    if (ZERO.test(vault)) return setV(null);
    setV(vault);
    const names = ["taxReceived", "unsplit", "houseOwed", "creatorOwed", "buybackPool", "buybackSpent", "tokensBurned", "nextBuybackAt", "houseSent", "creatorPaid"] as const;
    const r = (await pub.multicall({
      contracts: names.map((functionName) => ({ address: vault, abi: houseVaultAbi, functionName }) as any),
      allowFailure: false,
    })) as bigint[];
    setSt(Object.fromEntries(names.map((n, i) => [n, r[i]])));
  }, [house, token]);

  useEffect(() => {
    if (house === null) setV(null);
    void load().catch(() => {});
    const id = setInterval(() => void load().catch(() => {}), 10000);
    return () => clearInterval(id);
  }, [load, house]);

  if (!v) return null;

  async function act(fn: "buyback" | "sweep" | "payCreator") {
    if (!s.client || !s.address) return s.login();
    setBusy(fn);
    setMsg(null);
    try {
      const { request } = await pub.simulateContract({ account: s.address, address: v!, abi: houseVaultAbi, functionName: fn } as any);
      const hash = await s.client.writeContract({ ...(request as any), account: s.client.account!, chain: CHAIN });
      await pub.waitForTransactionReceipt({ hash, timeout: 30_000 });
      setMsg(fn === "buyback" ? "Bought back and burned." : "Sent.");
      await load();
    } catch (e: any) {
      const t = (e?.shortMessage || e?.message || "Failed").split("\n")[0];
      setMsg(/TooSoon/.test(t) ? "One buyback every 10 minutes: try again shortly." : /NothingToSend/.test(t) ? "Nothing waiting yet." : t);
    } finally {
      setBusy(null);
    }
  }

  const waitLeft = st ? Math.max(0, Number(st.nextBuybackAt) - Math.floor(Date.now() / 1000)) : 0;
  return (
    <section className="panel vault-panel">
      <h2>House Vault · ${symbol}</h2>
      <div className="vote-stats small3">
        <div className="vstat"><span>Tax received</span><b>{fmt(st ? st.taxReceived + st.unsplit : null, 4)} BNB</b><small>creator + House share</small></div>
        <div className="vstat"><span>Waiting for buybacks</span><b>{fmt(st?.buybackPool, 4)} BNB</b><small>from the House Vote</small></div>
        <div className="vstat pot"><span>Burned</span><b>{st ? Number(formatEther(st.tokensBurned)).toLocaleString(undefined, { maximumFractionDigits: 0 }) : "—"}</b><small>${symbol} bought back</small></div>
      </div>
      <div className="row">
        <button className="primary" disabled={!!busy || !st || st.buybackPool === 0n || waitLeft > 0} onClick={() => act("buyback")}>
          {busy === "buyback" ? "…" : waitLeft > 0 ? `Next buyback in ${Math.ceil(waitLeft / 60)} min` : "Run a buyback"}
        </button>
        <button className="ghost" disabled={!!busy || !st || st.houseOwed + st.unsplit === 0n} onClick={() => act("sweep")}>Send House share</button>
        <button className="ghost" disabled={!!busy || !st || st.creatorOwed + st.unsplit === 0n} onClick={() => act("payCreator")}>Pay the creator</button>
        <a className="primary" href="/?view=vote">Vote for ${symbol} →</a>
      </div>
      {msg && <p className="muted">{msg}</p>}
      <p className="muted small">
        Sent to the House {fmt(st?.houseSent, 4)} BNB · paid to the creator {fmt(st?.creatorPaid, 4)} BNB · vault{" "}
        <a href={`${EXPLORER}/address/${v}`} target="_blank">{short(v)}</a>. Anyone can press these: the BNB only ever goes to the House, the creator, or buys ${symbol} to burn.
      </p>
    </section>
  );
}
