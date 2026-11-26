import { useCallback, useEffect, useRef, useState } from "react";
import { formatEther, type Address } from "viem";
import { useSession } from "./wallet";
import { useTap, pub, type Round } from "./useTap";
import { launcherAbi } from "./abi/launcher";
import { factoryAbi } from "./abi/factory";
import { CHAIN, EXPLORER, FACTORY, FAUCET, FLAP, LAUNCHER, PANCAKE, VIEW, X_PROVER } from "./config";
import { TopBar } from "./TopBar";
import { CreatePage, DeployPage, Rounds, RoundsPage } from "./pages";
import { DocsPage } from "./Docs";
import { VotePage, VaultPanel } from "./Vote";
import { ProfilePage } from "./Profile";
import { House } from "./house/House";
import { TapWalletPanel } from "./TapWallet";
import { TapChart } from "./Chart";
import { nameOf, useNames } from "./names";
import { erc20Abi } from "viem";
import { useTapper, TAPS_PER_SECOND } from "./useTapper";
import { tapNote } from "./intro/music";
import { PixelPortrait } from "./vn/PixelPortrait";
import { Dialogue, LINES, NAMES, pick, type Line } from "./vn/Dialogue";

const SIZES = [10, 25, 50, 100] as const;
const WAD = 10n ** 18n;

const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const bnb = (v?: bigint | null, d = 4) => (v == null ? "—" : Number(formatEther(v)).toFixed(d));
const usd = (wei?: bigint | null, px?: bigint | null) =>
  wei == null || !px ? "—" : `$${(Number(formatEther((wei * px) / WAD))).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const tok = (v?: bigint | null) =>
  v == null ? "—" : Number(formatEther(v)).toLocaleString(undefined, { maximumFractionDigits: 0 });
const fdv = (pricePerToken?: bigint | null, px?: bigint | null) =>
  pricePerToken == null || !px ? "—" : usd(pricePerToken * 1_000_000_000n, px);

const ERRORS: Record<string, string> = {
  RateLimited: "8 taps a second is the max.",
  BuyTooBig: "Over the $100 cap.",
  NotVerified: "Verify your X account to tap.",
  WalletCap: "Wallet cap reached for this round.",
  NotLive: "Round is not live.",
  NothingToSell: "Nothing to sell.",
  NoContracts: "Taps must come from a wallet, not a contract.",
  XAlreadyBound: "That X account or wallet is already bound.",
  XTextMismatch: "The tweet text doesn't match exactly.",
  XProofInvalid: "Proof rejected.",
};
function explain(e: any): string {
  const name = e?.cause?.data?.errorName || e?.data?.errorName || e?.cause?.cause?.data?.errorName;
  if (name && ERRORS[name]) return ERRORS[name];
  const msg: string = e?.shortMessage || e?.message || "Transaction failed";
  for (const k of Object.keys(ERRORS)) if (msg.includes(k)) return ERRORS[k];
  if (/insufficient funds/i.test(msg)) return "Not enough tBNB in your tap wallet: top it up.";
  return msg.split("\n")[0];
}

export default function App() {
  if (VIEW === "create") return <CreatePage />;
  if (VIEW === "deploy") return <DeployPage />;
  if (VIEW === "x") return <XPage />;
  if (VIEW === "profile") return <ProfilePage />;
  if (VIEW === "house") return <House />;
  if (VIEW === "rounds") return <RoundsPage />;
  if (VIEW === "docs") return <DocsPage />;
  if (VIEW === "vote") return <VotePage />;
  if (!LAUNCHER) return <Landing />;
  return <RoundView />;
}

function RoundView() {
  const s = useSession();
  useNames();
  const { round, me, tape, error, refresh, launcher, points, mainPos } = useTap(s.address, s.owner);
  const [busy, setBusy] = useState<"b" | "s" | "x" | "c" | null>(null);
  const [size, setSize] = useState<(typeof SIZES)[number]>(100);
  const [flash, setFlash] = useState<"b" | "s" | null>(null);
  const [bursts, setBursts] = useState<{ id: number; k: "b" | "s"; x: number; y: number; word: string }[]>([]);
  const burstId = useRef(0);
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 500);
    return () => clearInterval(id);
  }, []);

  const [line, setLine] = useState<Line | null>(null);
  const [speaker, setSpeaker] = useState<"b" | "s">("b");
  const lineId = useRef(0);
  const lastLineAt = useRef(0);
  const speak = useCallback((who: Line["who"], text: string, force = false) => {
    const t = Date.now();
    if (!force && t - lastLineAt.current < 1400) return;
    lastLineAt.current = t;
    if (who !== "sys") setSpeaker(who);
    setLine({ id: ++lineId.current, who, text });
  }, []);
  const say = (text: string, kind: "ok" | "err" = "ok") => speak(kind === "err" ? "s" : "b", kind === "err" ? `Hmm? ${text}` : text, true);

  const send = useCallback(
    async (key: "b" | "s" | "c", fn: "tapBuy" | "tapSell" | "claim" | "refund", value?: bigint) => {
      if (!s.client || !s.address) return s.login();
      setBusy(key);
      try {
        await s.ensureChain();
        const { request } = await pub.simulateContract({
          account: s.address, address: launcher, abi: launcherAbi, functionName: fn, value,
        } as any);
        const hash = await s.client.writeContract({ ...(request as any), account: s.client.account!, chain: CHAIN });
        await pub.waitForTransactionReceipt({ hash, timeout: 30_000 });
        say(fn === "tapBuy" ? "B ✓" : fn === "tapSell" ? "S ✓" : fn === "claim" ? "Claimed" : "Refunded");
        refresh();
      } catch (e) {
        say(explain(e), "err");
      } finally {
        setBusy(null);
      }
    },
    [s.client, s.address, s.ensureChain, launcher, refresh],
  );

  /** Claim with the tap wallet, then forward the tokens to the connected wallet so they show up in MetaMask. */
  const claimToMain = useCallback(async () => {
    if (!s.client || !s.address) return s.login();
    setBusy("c");
    try {
      const token = round!.token as Address;
      const before = (await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [s.address] })) as bigint;
      if ((me?.claimable ?? 0n) > 0n) {
        const h = await s.client.writeContract({ account: s.client.account!, chain: CHAIN, address: launcher, abi: launcherAbi, functionName: "claim", gas: 300_000n } as any);
        await pub.waitForTransactionReceipt({ hash: h });
      }
      const bal = (await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [s.address] })) as bigint;
      if (s.tapWallet && s.owner && bal > 0n) {
        const h2 = await s.client.writeContract({ account: s.client.account!, chain: CHAIN, address: token, abi: erc20Abi, functionName: "transfer", args: [s.owner, bal], gas: 200_000n } as any);
        await pub.waitForTransactionReceipt({ hash: h2 });
        say(`Sent ${tok(bal)} $${round!.symbol} to ${short(s.owner)}`);
      } else say(`Claimed ${tok(bal - before)} $${round!.symbol}`);
      refresh();
    } catch (e) {
      say(explain(e), "err");
    } finally {
      setBusy(null);
    }
  }, [s.client, s.address, s.owner, s.tapWallet, round, me, launcher, refresh]);

  /** Positions the connected wallet took before the tap wallet: claimed or refunded from that wallet (popup). */
  const mainAct = useCallback(async (fn: "claim" | "refund") => {
    if (!s.ownerClient || !s.owner) return s.login();
    setBusy("c");
    try {
      await s.ensureOwnerChain();
      const { request } = await pub.simulateContract({ account: s.owner, address: launcher, abi: launcherAbi, functionName: fn } as any);
      const h = await s.ownerClient.writeContract({ ...(request as any), account: s.owner, chain: CHAIN });
      await pub.waitForTransactionReceipt({ hash: h });
      say(fn === "claim" ? "Claimed to your wallet" : "Refunded to your wallet");
      refresh();
    } catch (e) {
      say(explain(e), "err");
    } finally {
      setBusy(null);
    }
  }, [s.ownerClient, s.owner, launcher, refresh]);

  const tapper = useTapper(s, launcher, round, me, refresh);
  useEffect(() => {
    if (tapper.lastError) {
      say(tapper.lastError, "err");
      tapper.clearError();
    }
  }, [tapper.lastError]);
  const live = round?.status === 0n;
  const graduated = round?.status === 1n;
  const trading = live || graduated;
  const buyValue = round?.maxBuyBnb ? (round.maxBuyBnb * BigInt(size) * 995n) / 100_000n : 0n;
  const inflightB = tapper.pending.filter((p) => p.key === "b").length;
  const inflightS = tapper.pending.filter((p) => p.key === "s").length;
  const verified = !round?.requireX || (me && me.xId > 0n);
  const canSell = graduated ? !!me && me.tokenBal > 0n : live && !!verified && !!me && me.balance > 0n;

  const press = useCallback(
    (k: "b" | "s") => {
      if (!trading) return;
      setFlash(k);
      setTimeout(() => setFlash(null), 90);
      tapNote(k === "b");
      const words = k === "b" ? ["BUY!!", "BAM!", "TAP!", "GO!!"] : ["SELL!", "POP!", "BYE!", "OUT!"];
      const id = ++burstId.current;
      const b = { id, k, x: 10 + Math.random() * 70, y: 5 + Math.random() * 50, word: words[id % words.length] };
      setBursts((xs) => [...xs.slice(-10), b]);
      setTimeout(() => setBursts((xs) => xs.filter((z) => z.id !== id)), 700);
      tapper.tap(k, k === "b" ? buyValue : undefined);
      speak(k, pick(graduated ? (k === "b" ? LINES.postBuy : LINES.postSell) : k === "b" ? LINES.buy : LINES.sell, id));
    },
    [trading, graduated, tapper, buyValue, speak],
  );

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      const k = e.key.toLowerCase();
      if (k === "b" || k === "s") {
        e.preventDefault();
        press(k);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [press]);

  useEffect(() => {
    speak("b", pick(LINES.hello, Date.now()), true);
  }, []);
  const seenTap = useRef<string | null>(null);
  useEffect(() => {
    const t = tape[0];
    if (!t || t.hash === seenTap.current) return;
    const first = seenTap.current === null;
    seenTap.current = t.hash;
    if (first || (s.address && t.user.toLowerCase() === s.address.toLowerCase())) return;
    speak(t.isBuy ? "b" : "s", LINES.other(short(t.user), t.isBuy, usd(t.bnb, t.usd)));
  }, [tape[0]?.hash]);
  const lastStatus = useRef<bigint | null>(null);
  useEffect(() => {
    const st = round?.status ?? null;
    if (st == null || st === lastStatus.current) return;
    const prev = lastStatus.current;
    lastStatus.current = st;
    if (st === 1n) speak("b", LINES.launched(round?.symbol ?? ""), true);
    else if (st === 2n && prev !== null) speak("s", LINES.closed, true);
  }, [round?.status]);

  const px: bigint | null = round?.bnbUsd ?? null;
  const progress = round?.sold && round?.CURVE_SUPPLY ? Number((round.sold * 10_000n) / round.CURVE_SUPPLY) / 100 : 0;
  const left = round?.saleDeadline ? Number(round.saleDeadline) - now : 0;

  const sym = round?.symbol ?? "…";
  const hours = Math.max(0, left);
  return (
    <div className="page">
      <TopBar live={live} />
      {error && <div className="banner">RPC: {error}</div>}

      <div className="frame">
        <div className="frame-strip">
          <span className="leds"><i /><i /><i /></span>
          <span>TAP FUN LIVE ── ROUND ${sym}</span>
          <StatusPill round={round} left={hours} />
        </div>
        <div className="frame-body">
          <section className="scene win">
            <div className="scene-head">
              <div>
                <span className="eyebrow">EPISODE 1 · ON AIR</span>
                <h1>${sym}</h1>
                <p>{round?.name}</p>
                {round?.creator && (
                  <p className="creator-line">
                    by <a href={`${EXPLORER}/address/${round.creator}`} target="_blank">{short(round.creator)}</a>
                     · earns 0.5% of every tap{Number(round.creatorFeeBps ?? 0) > 0 && <>, then {Number(round.creatorFeeBps) / 100}% of trading tax after launch</>}
                  </p>
                )}
              </div>
              <div className="scene-stats">
                {graduated ? (
                  <>
                    <Stat k="PRICE · PANCAKESWAP" v={fdv(round?.dexPrice, px)} sub="FDV, live" />
                    <Stat k="LAUNCH PRICE" v={fdv(round?.launchPrice, px)} sub={round?.dexPrice && round?.launchPrice ? `${Number(round.dexPrice) >= Number(round.launchPrice) ? "+" : ""}${((Number(round.dexPrice) / Number(round.launchPrice) - 1) * 100).toFixed(1)}% since launch` : ""} />
                  </>
                ) : (
                  <>
                    <Stat k="PRICE" v={fdv(round?.price, px)} sub="FDV" />
                    <Stat k="POOL OPENS" v={fdv(round?.launchPrice, px)} sub={round?.price && round?.launchPrice ? `+${((Number(round.launchPrice) / Number(round.price) - 1) * 100).toFixed(1)}% vs now` : ""} />
                  </>
                )}
                <Stat k="TAPS" v={round?.tapCount?.toString() ?? "—"} sub={`${round?.buyTaps ?? 0} B · ${round?.sellTaps ?? 0} S`} />
                <Stat k="TAPPERS" v={round?.tappers?.toString() ?? "—"} sub={round?.requireX ? "X-verified only" : "open"} />
              </div>
            </div>

            <div className="meter">
              <div className="bar"><div style={{ width: `${progress}%` }} /></div>
              <div className="meterline">
                <span><b>{progress.toFixed(2)}%</b> of curve sold</span>
                <span>{bnb(round?.raised, 3)} / {bnb(round?.targetRaise, 2)} BNB · {usd(round?.raised, px)}</span>
              </div>
            </div>

            {round?.status === 1n && <Launched round={round} me={me} busy={busy} onClaim={claimToMain} px={px} />}
            {round?.status === 2n ? (
              <div className="closed">
                <p>The curve didn't sell out in time. Every holder takes a pro-rata share of the BNB the curve holds.</p>
                <button className="primary big" disabled={!me || me.refundable === 0n || !!busy} onClick={() => send("c", "refund")}>
                  Refund {bnb(me?.refundable)} BNB
                </button>
              </div>
            ) : (
              <>
                <div className="keys">
                  <div className="bursts" aria-hidden>
                    {bursts.map((b) => (
                      <span key={b.id} className={`burst ${b.k}`} style={{ left: `${b.x}%`, top: `${b.y}%` }}>{b.word}</span>
                    ))}
                  </div>
                  <button className={`key buy ${flash === "b" ? "down" : ""}`} disabled={!trading || (live && !verified)} onPointerDown={(e) => { e.preventDefault(); press("b"); }}>
                    <kbd>B</kbd>
                    <strong>Buy ${size}</strong>
                    <small>{bnb(buyValue)} BNB{graduated ? " · on PancakeSwap" : ""}{inflightB ? ` · ${inflightB} in flight` : ""}</small>
                  </button>
                  <button className={`key sell ${flash === "s" ? "down" : ""}`} disabled={!canSell} onPointerDown={(e) => { e.preventDefault(); press("s"); }}>
                    <kbd>S</kbd>
                    <strong>Sell ≤ $20</strong>
                    <small>
                      {graduated
                        ? me?.tokenBal ? `${tok(me.tokenBal)} in wallet · on PancakeSwap` : me?.claimable ? "claim first, then sell" : "nothing to sell"
                        : me?.sellNet ? `next pays ${bnb(me.sellNet)} BNB` : "nothing to sell"}
                      {inflightS ? ` · ${inflightS} in flight` : ""}
                    </small>
                  </button>
                </div>
                <div className="sizes">
                  {SIZES.map((v) => (
                    <button key={v} className={v === size ? "on" : ""} onClick={() => setSize(v)}>${v}</button>
                  ))}
                  <span className="rate">
                    {Array.from({ length: TAPS_PER_SECOND }, (_, i) => <i key={i} className={i < tapper.rate ? "on" : ""} />)}
                    <b>{tapper.rate}/{Number(round?.tapsPerSecond ?? TAPS_PER_SECOND)} per sec</b>
                  </span>
                </div>
              </>
            )}
          </section>

          <aside className="portrait win">
            <PixelPortrait variant={speaker} className="pix" />
            <div className="nameplate">{NAMES[speaker]}</div>
            <dl className="vn-stats">
              <dt>On air until</dt><dd>{round?.saleDeadline ? ymd(Number(round.saleDeadline)) : "—"}</dd>
              <dt>Star sign</dt><dd>{round?.saleDeadline ? zodiac(Number(round.saleDeadline)) : "—"}</dd>
              <dt>Blood type</dt><dd>{speaker === "b" ? "Type B" : "Type S"}</dd>
              <dt>Holdings</dt><dd>{me ? (graduated ? (round?.dexPrice ? usd((me.tokenBal * round.dexPrice) / WAD, px) : "—") : usd(me.value, px)) : "—"}</dd>
            </dl>
          </aside>

          <Dialogue line={line} />

          <div className="cmd">
            <button title="Buy (B)" disabled={!trading || (live && !verified)} onPointerDown={(e) => { e.preventDefault(); press("b"); }}><b>B</b><small>BUY</small></button>
            <button title="Sell (S)" disabled={!canSell} onPointerDown={(e) => { e.preventDefault(); press("s"); }}><b>S</b><small>SELL</small></button>
            <button title="Claim" disabled={round?.status !== 1n || !me || me.claimable === 0n || !!busy} onClick={() => send("c", "claim")}><b>⬇</b><small>CLAIM</small></button>
            <a className="cmd-house" href="/?view=house" title="The House"><b>♠</b><small>HOUSE</small></a>
          </div>
        </div>
      </div>

      {round && <TapChart round={round} points={points} mine={[s.address, s.owner].filter(Boolean) as Address[]} pending={tapper.pending.length} />}

      {round && s.address && (
        <MyTokens round={round} me={me} mainPos={mainPos} busy={!!busy} onClaim={claimToMain} onMain={mainAct}
          onRefund={() => send("c", "refund")} />
      )}

      {round && round.launched && round.token && <VaultPanel token={round.token} symbol={round.symbol} />}

      {s.tapWallet && s.address && round && round.status !== 2n && (
        <TapWalletPanel maxBuy={round.maxBuyBnb} token={round.launched ? round.token : null} symbol={round.symbol} />
      )}
      {!verified && s.address && live && (
        <div className="panel notice">This round was launched for X-verified tappers only, and X verification is switched off on the site for now. Try a round launched without it.</div>
      )}

      <section className="split">
        <div className="panel">
          <h2>STATUS</h2>
          {s.address ? (
            <dl>
              <dt>Wallet</dt><dd><a href={`${EXPLORER}/address/${s.address}`} target="_blank">{short(s.address)}</a></dd>
              {graduated ? (
                <>
                  <dt>In wallet</dt><dd>{tok(me?.tokenBal)} {round?.symbol}</dd>
                  <dt>Wallet value</dt><dd>{me && round?.dexPrice ? usd((me.tokenBal * round.dexPrice) / WAD, px) : "—"}</dd>
                  <dt>Claimable now</dt><dd>{tok(me?.claimable)}</dd>
                  <dt>Round allocation</dt><dd>{tok(me?.balance)} (claimed {tok(me?.claimed)})</dd>
                </>
              ) : (
                <>
                  <dt>Holding</dt><dd>{tok(me?.balance)} {round?.symbol}</dd>
                  <dt>Curve value</dt><dd>{bnb(me?.value)} BNB · {usd(me?.value, px)}</dd>
                  <dt>At pool open</dt><dd>{me && round?.launchPrice ? usd((me.balance * round.launchPrice) / WAD, px) : "—"}</dd>
                  <dt>Taps to exit</dt><dd>{me && me.value > 0n && round?.maxSellBnb ? Math.ceil(Number(me.value) / Number(round.maxSellBnb)) : 0}</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="muted">Log in to get a wallet and start tapping. Fund it with tBNB from the <a href={FAUCET} target="_blank">faucet</a>.</p>
          )}
        </div>
        <div className="panel tape">
          <h2>LIVE LOG</h2>
          <ul>
            {tapper.pending.map((p) => (
              <li key={`p${p.id}`} className={`${p.key} pending`}>
                <kbd>{p.key.toUpperCase()}</kbd>
                <span>you</span>
                <span>{p.hash ? "sent" : "signing"}</span>
                <span>…</span>
              </li>
            ))}
            {tape.length === 0 && tapper.pending.length === 0 && <li className="muted">Waiting for the first tap…</li>}
            {tape.map((t) => (
              <li key={t.key} className={t.isBuy ? "b" : "s"}>
                <kbd>{t.isBuy ? "B" : "S"}</kbd>
                <a href={`/?view=profile&a=${t.user}`}>{nameOf(t.user) || short(t.user)}</a>
                <span>{usd(t.bnb, t.usd)}</span>
                <a href={`${EXPLORER}/tx/${t.hash}`} target="_blank">{tok(t.tokens)}</a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <footer>
        <a href={`${EXPLORER}/address/${launcher}`} target="_blank">Launcher {short(launcher)}</a>
        <a href={`${FLAP}/launcher/${launcher}`} target="_blank">on Flap</a>
        <span>Built on Flap Pool Launch · BNB Chain {CHAIN.id === 97 ? "testnet" : ""}</span>
      </footer>
    </div>
  );
}

const ZODIAC = ["Capricorn", "Aquarius", "Pisces", "Aries", "Taurus", "Gemini", "Cancer", "Leo", "Virgo", "Libra", "Scorpio", "Sagittarius"];
const ZCUT = [20, 19, 21, 20, 21, 22, 23, 23, 23, 24, 23, 22];
function zodiac(ts: number) {
  const d = new Date(ts * 1000), m = d.getUTCMonth(), day = d.getUTCDate();
  return day < ZCUT[m] ? ZODIAC[m] : ZODIAC[(m + 1) % 12];
}
function ymd(ts: number) {
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
}

function StatusPill({ round, left }: { round: Round | null; left: number }) {
  if (!round || round.status == null) return <span className="pill">connecting…</span>;
  if (round.status === 1n) return <span className="pill on">LAUNCHED</span>;
  if (round.status === 2n) return <span className="pill">CLOSED</span>;
  const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), sec = left % 60;
  return <span className="pill live">LIVE · {h}h {m}m {sec}s</span>;
}

function Stat({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="stat">
      <span>{k}</span>
      <b>{v}</b>
      {sub && <small>{sub}</small>}
    </div>
  );
}

function MyTokens({ round, me, mainPos, busy, onClaim, onMain, onRefund }: {
  round: Round; me: any; mainPos: any; busy: boolean; onClaim(): void; onMain(fn: "claim" | "refund"): void; onRefund(): void;
}) {
  const s = useSession();
  const sym = `$${round.symbol}`;
  const launchedNow = round.status === 1n;
  const closed = round.status === 2n;
  const addToWallet = async () => {
    const eth = (window as any).ethereum;
    if (!eth || !round.token) return;
    await eth.request({ method: "wallet_watchAsset", params: { type: "ERC20", options: { address: round.token, symbol: String(round.symbol).slice(0, 11), decimals: 18 } } }).catch(() => {});
  };
  const rows = [
    { who: "Tap wallet", pos: me ? { balance: me.balance, claimable: me.claimable, claimed: me.claimed, refundable: me.refundable, tokenBal: me.tokenBal } : null, main: false },
    ...(mainPos && (mainPos.balance > 0n || mainPos.tokenBal > 0n) ? [{ who: "Main wallet", pos: mainPos, main: true }] : []),
  ];
  return (
    <section className="panel mytokens">
      <h2>Your {sym}</h2>
      <p className="muted small">
        {launchedNow
          ? `Launched. Claim what has unlocked and it's sent to your wallet ${short(s.owner ?? s.address)}; the rest unlocks over the vesting period.`
          : closed
            ? "This round closed without selling out: take your BNB back as a refund."
            : `Tokens bought on the curve are held by the round until it sells out (${(Number(round.progressBps ?? 0n) / 100).toFixed(1)}% so far). At launch you claim them and they show up in your wallet.`}
      </p>
      <div className="pf-table">
        <table>
          <thead><tr><th></th><th>Bought in round</th>{launchedNow && <><th>Claimable</th><th>Claimed</th><th>In wallet</th></>}{closed && <th>Refund</th>}<th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.who}>
                <td>{r.who}</td>
                <td>{tok(r.pos?.balance)} {sym}</td>
                {launchedNow && <><td>{tok(r.pos?.claimable)}</td><td>{tok(r.pos?.claimed)}</td><td>{tok(r.pos?.tokenBal)}</td></>}
                {closed && <td>{bnb(r.pos?.refundable)} BNB</td>}
                <td>
                  {launchedNow && (r.main
                    ? <button className="primary" disabled={busy || !r.pos?.claimable} onClick={() => onMain("claim")}>Claim</button>
                    : <button className="primary" disabled={busy || (!r.pos?.claimable && !r.pos?.tokenBal)} onClick={onClaim}>{s.tapWallet ? "Claim to my wallet" : "Claim"}</button>)}
                  {closed && (r.main
                    ? <button className="primary" disabled={busy || !r.pos?.refundable} onClick={() => onMain("refund")}>Refund</button>
                    : <button className="primary" disabled={busy || !r.pos?.refundable} onClick={onRefund}>Refund</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {launchedNow && <button className="ghost" onClick={addToWallet}>Add {sym} to MetaMask</button>}
    </section>
  );
}

function Launched({ round, me, busy, onClaim, px }: { round: Round; me: any; busy: any; onClaim(): void; px: bigint | null }) {
  const vestEnd = Number(round.launchedAt) + Number(round.vestDuration);
  const mainnet = CHAIN.id === 56;
  return (
    <section className="panel launched">
      <h2>Graduated · live on PancakeSwap</h2>
      <p className="muted">
        Token <a href={`${EXPLORER}/token/${round.token}`} target="_blank">{round.token}</a>. {Number(round.tgeBps) / 100}% unlocked at
        launch, the rest vests until {new Date(vestEnd * 1000).toLocaleString()}.
      </p>
      <div className="row">
        <button className="primary big" disabled={!me || me.claimable === 0n || !!busy} onClick={onClaim}>
          Claim {tok(me?.claimable)} {round.symbol}
        </button>
        <a className="ghost big" href={PANCAKE(round.token)} target="_blank">Trade on PancakeSwap</a>
        <a className="ghost big" href={`${FLAP}/${round.token}/taxinfo`} target="_blank">Tax info</a>
      </div>
      <dl className="pool-info">
        <dt>Pool</dt>
        <dd>
          <a href={`${EXPLORER}/address/${round.pool}`} target="_blank">{short(round.pool)}</a>
          {mainnet && <> · <a href={`https://dexscreener.com/bsc/${round.pool}`} target="_blank">chart</a></>}
          {" · "}<a href={PANCAKE(round.token)} target="_blank">PancakeSwap</a>
        </dd>
        <dt>Creator</dt>
        <dd><a href={`${EXPLORER}/address/${round.creator}`} target="_blank">{short(round.creator)}</a> earns {Number(round.creatorFeeBps ?? 0) / 100}% of the trading tax</dd>
        <dt>Claimed so far</dt><dd>{tok(me?.claimed)} · launch FDV {fdv(round.launchPrice, px)}</dd>
      </dl>
    </section>
  );
}

function VerifyX({ factory, onDone, say }: { factory?: Address; onDone(): void; say(t: string, k?: "ok" | "err"): void }) {
  const s = useSession();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  // The exact text comes from the factory, so the site and the contract can never disagree. It has no domain in it:
  // X rewrites links to t.co in the text the verifier reads, which would break the exact match.
  const [text, setText] = useState("");
  useEffect(() => {
    if (!s.address || !factory) return setText("");
    pub.readContract({ address: factory, abi: factoryAbi, functionName: "xBindText", args: [s.address] })
      .then(setText)
      .catch(() => setText(`Tapping on Tap Fun Live ${s.address!.toLowerCase()}`));
  }, [s.address, factory]);
  const linky = /[a-z0-9-]+\.(live|fun|com|io|xyz|app|net|org)\b/i.test(text);
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text + "\n\n⌨️ B to buy, S to sell")}`;
  const ref = useRef<HTMLInputElement>(null);

  async function verify() {
    const id = url.match(/status\/(\d+)/)?.[1] ?? (/^\d+$/.test(url) ? url : null);
    if (!id || !factory || !s.client || !s.address) return say("Paste the link to your post.", "err");
    setBusy(true);
    try {
      const r = await fetch(`${X_PROVER}?chain_id=${CHAIN.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tweet_id: id, substring: text }),
      });
      if (!r.ok) {
        const body = (await r.text().catch(() => "")).slice(0, 160);
        throw new Error(
          /not found|substring/i.test(body) || !body
            ? "The verifier couldn't find the exact text in that post. Post it again with the button above, without editing it."
            : `Verifier: ${body}`,
        );
      }
      const j = await r.json();
      if (s.xSubject && j.x_id !== s.xSubject) throw new Error("That post is from a different X account than your login.");
      await s.ensureChain();
      const proof = { tweetId: BigInt(j.tweet_id), xHandle: j.x_handle, xId: BigInt(j.x_id), substring: j.substring };
      const { request } = await pub.simulateContract({
        account: s.address, address: factory, abi: factoryAbi, functionName: "bindX", args: [proof, j.signature],
      });
      const hash = await s.client.writeContract({ ...(request as any), account: s.client.account!, chain: CHAIN });
      await pub.waitForTransactionReceipt({ hash });
      say(`@${j.x_handle} bound on-chain`);
      onDone();
    } catch (e: any) {
      say(explain(e), "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel verify" id="verify">
      <h2>One X account, one wallet</h2>
      <p className="muted">This round is for verified humans. Post once, paste the link, and your X account is bound to this wallet on-chain (Flap X Verifier). It covers every Tap Fun Live round.</p>
      <ol>
        <li><a className="primary" href={intent} target="_blank" onClick={() => setTimeout(() => ref.current?.focus(), 400)}>1 · Post on X</a></li>
        <li className="row">
          <input ref={ref} placeholder="2 · paste the post link" value={url} onChange={(e) => setUrl(e.target.value.trim())} />
          <button className="primary" disabled={busy} onClick={verify}>{busy ? "Verifying…" : "Verify"}</button>
        </li>
      </ol>
      <code>{text}</code>
      {linky && (
        <p className="muted">
          This factory's text contains a web address, which X turns into a t.co link, so verification can't match it.
          Deploy the updated factory from the setup page.
        </p>
      )}
    </section>
  );
}

/** Standalone X verification: one X account per wallet, bound once on the factory and good for every round. */
function XPage() {
  const s = useSession();
  const [handle, setHandle] = useState<string | null>(null);
  const [note, setNote] = useState<{ t: string; k: "ok" | "err" } | null>(null);
  const load = useCallback(async () => {
    if (!s.address || !FACTORY) return setHandle(null);
    try {
      const h = await pub.readContract({ address: FACTORY as Address, abi: factoryAbi, functionName: "xHandleOf", args: [s.address] });
      setHandle(h || "");
    } catch { setHandle(""); }
  }, [s.address]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="page">
      <TopBar />
      <h1>Verify your X</h1>
      {!FACTORY ? (
        <div className="panel notice"><b>No factory configured.</b></div>
      ) : !s.address ? (
        <section className="panel">
          <p>Connect the wallet you'll tap with. Your X account gets bound to it on-chain, once, for every Tap Fun Live round.</p>
          <button className="primary" onClick={s.login} disabled={!s.ready}>{s.mode === "privy" ? "Log in" : "Connect wallet"}</button>
        </section>
      ) : handle ? (
        <div className="panel ok"><b>@{handle} ✓ verified</b> and bound to <code>{short(s.address)}</code>. You can tap in any X-only round. <a href="/?view=profile">Your profile →</a> · <a href="/">See rounds →</a></div>
      ) : handle === "" ? (
        <VerifyX factory={FACTORY as Address} onDone={load} say={(t, k = "ok") => setNote({ t, k })} />
      ) : (
        <p className="muted">Checking…</p>
      )}
      {note && <div className={`panel ${note.k === "err" ? "notice" : "ok"}`}>{note.t}</div>}
    </div>
  );
}

function Landing() {
  return (
    <div className="page landing">
      <TopBar />
      <span className="eyebrow">EPISODE 1 · NOW ON BNB CHAIN TESTNET</span>
      <h1>Two keys.<br />One launch.</h1>
      <div className="keys static">
        <div className="key buy"><kbd>B</kbd><strong>Buy up to $100</strong></div>
        <div className="key sell"><kbd>S</kbd><strong>Sell up to $20</strong></div>
      </div>
      <p className="muted">8 taps a second. One X account, one wallet. Built on Flap Pool Launch. · <a href="/?intro">replay intro</a></p>
      <section className="panel cast">
        <h2>CAST</h2>
        <div className="cast-body">
          <img src="/mascots/pair.webp" alt="B-chan and S-chan" />
          <dl>
            <dt>B-chan</dt><dd>Presses B. Buys up to $100 a tap. Never sits still.</dd>
            <dt>S-chan</dt><dd>Presses S. Sells up to $20 a tap, 3% to the pool. Winks a lot.</dd>
          </dl>
        </div>
      </section>
      <Rounds />
    </div>
  );
}
