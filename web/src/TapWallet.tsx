import { useEffect, useState } from "react";
import { erc20Abi, formatEther, parseEther, type Address } from "viem";
import { useSession } from "./wallet";
import { pub } from "./useTap";
import { CHAIN, EXPLORER } from "./config";

const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const TOP_UPS = ["0.05", "0.2", "0.5"] as const;

/** Polls the tap wallet's BNB balance. */
export function useTapBalance() {
  const s = useSession();
  const [bal, setBal] = useState<bigint | null>(null);
  useEffect(() => {
    if (!s.address || !s.tapWallet) return setBal(null);
    let live = true;
    const run = () => pub.getBalance({ address: s.address! }).then((b) => live && setBal(b)).catch(() => {});
    run();
    const id = setInterval(run, 4000);
    return () => { live = false; clearInterval(id); };
  }, [s.address, s.tapWallet]);
  return bal;
}

/**
 * The tap wallet lives in this browser and signs B and S taps itself, so spamming the keys never opens a popup.
 * The connected wallet tops it up (one confirmation) and gets everything back with Withdraw.
 */
export function TapWalletPanel({ maxBuy, token, symbol }: { maxBuy?: bigint | null; token?: Address | null; symbol?: string }) {
  const s = useSession();
  const bal = useTapBalance();
  const [tokBal, setTokBal] = useState<bigint>(0n);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ t: string; err?: boolean } | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [custom, setCustom] = useState("");

  useEffect(() => {
    if (!token || !s.address) return setTokBal(0n);
    let live = true;
    const run = () => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [s.address!] })
      .then((b) => live && setTokBal(b)).catch(() => {});
    run();
    const id = setInterval(run, 5000);
    return () => { live = false; clearInterval(id); };
  }, [token, s.address]);

  if (!s.tapWallet || !s.address || !s.owner) return null;

  const act = async (label: string, fn: () => Promise<`0x${string}`>, done: string) => {
    setBusy(label);
    setNote(null);
    try {
      const hash = await fn();
      await pub.waitForTransactionReceipt({ hash });
      setNote({ t: done });
    } catch (e: any) {
      const m: string = e?.shortMessage || e?.message || "Failed";
      setNote({ t: /rejected|denied/i.test(m) ? "Cancelled." : m.split("\n")[0], err: true });
    } finally {
      setBusy(null);
    }
  };

  const topUp = (amt: string) =>
    act(`top${amt}`, async () => {
      await s.ensureOwnerChain();
      const value = parseEther(amt);
      // Price the transfer ourselves (a plain transfer is always 21,000 gas), so the wallet never shows
      // "network fee unavailable" when its own RPC is slow, and check the balance before it asks.
      const [have, gp] = await Promise.all([pub.getBalance({ address: s.owner! }), pub.getGasPrice()]);
      const gasPrice = gp > 0n ? gp : 1_000_000_000n;
      const fee = gasPrice * 21_000n;
      if (have < value + fee) {
        throw new Error(`Your wallet has ${Number(formatEther(have)).toFixed(4)} tBNB, not enough for ${amt} plus gas. Get more from the BNB Chain faucet.`);
      }
      return s.ownerClient!.sendTransaction({ account: s.owner!, chain: CHAIN, to: s.address!, value, gas: 21_000n, gasPrice } as any);
    }, `Added ${amt} tBNB. Tap away.`);

  const withdraw = () =>
    act("withdraw", async () => {
      const [b, gp] = await Promise.all([pub.getBalance({ address: s.address! }), pub.getGasPrice()]);
      const fee = gp * 21_000n * 2n;
      if (b <= fee) throw new Error("Nothing to withdraw.");
      return s.client!.sendTransaction({ account: s.client!.account!, chain: CHAIN, to: s.owner!, value: b - fee, gas: 21_000n, gasPrice: gp * 2n } as any);
    }, `Sent the tap wallet's tBNB to ${short(s.owner)}.`);

  const sendTokens = () =>
    act("tokens", () =>
      s.client!.writeContract({ account: s.client!.account!, chain: CHAIN, address: token!, abi: erc20Abi, functionName: "transfer", args: [s.owner!, tokBal] } as any),
    `Sent your $${symbol ?? "tokens"} to ${short(s.owner)}.`);

  const key = (() => {
    try { return localStorage.getItem(`tapfun-tapkey:${CHAIN.id}:${s.owner!.toLowerCase()}`); } catch { return null; }
  })();
  const low = bal != null && maxBuy != null && bal < maxBuy;
  const taps = bal != null && maxBuy ? Number(bal / maxBuy) : null;

  return (
    <section className="panel tapwallet">
      <h2>⚡ Tap wallet · no popups</h2>
      <div className="tw-row">
        <div className="tw-bal">
          <b className={low ? "bad" : ""}>{bal == null ? "…" : Number(formatEther(bal)).toFixed(4)} tBNB</b>
          <small className="muted">
            <a href={`${EXPLORER}/address/${s.address}`} target="_blank">{short(s.address)}</a>
            {taps != null && ` · about ${taps} full B taps`}
            {" · funded by "}{short(s.owner)}
          </small>
        </div>
        <div className="tw-actions">
          {TOP_UPS.map((a) => (
            <button key={a} className="primary" disabled={!!busy} onClick={() => topUp(a)}>{busy === `top${a}` ? "…" : `+${a}`}</button>
          ))}
          <input className="tw-custom" placeholder="other" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^0-9.]/g, ""))} />
          <button disabled={!!busy || !(Number(custom) > 0)} onClick={() => topUp(custom)}>Top up</button>
          <button className="ghost" disabled={!!busy || !bal} onClick={withdraw}>{busy === "withdraw" ? "…" : "Withdraw all"}</button>
          {token && tokBal > 0n && (
            <button className="ghost" disabled={!!busy} onClick={sendTokens}>{busy === "tokens" ? "…" : `Send $${symbol ?? "tokens"} to my wallet`}</button>
          )}
        </div>
      </div>
      {low && <p className="bad small">Low balance: top up to keep tapping B.</p>}
      {note && <p className={`small ${note.err ? "bad" : "good"}`}>{note.t}</p>}
      <p className="muted small">
        Your connected wallet approves the top-up once. After that, B and S are signed here in the browser, up to 8 a
        second, with no confirmations. Positions, claims and your X link belong to this tap wallet. It's the same
        wallet on any device where you sign in with {short(s.owner)}. Keep only what you're tapping with in it.{" "}
        <button className="linkish" onClick={() => setShowKey((v) => !v)}>{showKey ? "Hide key" : "Export key"}</button>
      </p>
      {showKey && key && (
        <p className="tw-key">
          <code>{key}</code>
          <small className="bad">Anyone with this key controls the tap wallet. Import it into MetaMask only if you need to.</small>
        </p>
      )}
    </section>
  );
}
