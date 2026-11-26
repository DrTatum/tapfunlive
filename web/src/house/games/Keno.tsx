import { useEffect, useRef, useState } from "react";
import { KENO_MATH, kenoDraw, kenoEvaluate } from "../math/math.js";
import { nextRound } from "../fair";
import { bank, fmt } from "../bank";
import { BetBox, Dealer, LOSE, Panel, WIN, pick } from "../ui";
import { AutoBet } from "../auto";

const SCALE = 1000; // keno pays have at most one decimal, as on the server
type Result = { drawn: number[]; hits: number[]; win: number; bonus: boolean; catBall: boolean; x: number };

/** Kimmy Keno: pick up to 10 of 80, 20 balls drop, the 20th is Kimmy the poodle. */
export function Keno() {
  const [picks, setPicks] = useState<number[]>([]);
  const [bet, setBet] = useState(0.01);
  const [shown, setShown] = useState<number[]>([]);
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [free, setFree] = useState(0);
  /** the big Kimmy screens: the bonus starting, and the total when the free games end */
  const [stage, setStage] = useState<{ kind: "bonus" | "win"; amount?: number; bought?: boolean } | null>(() => {
    // ?demo=bonus / ?demo=win previews the Kimmy screens
    const d = new URLSearchParams(location.search).get("demo");
    return d === "bonus" ? { kind: "bonus" } : d === "win" ? { kind: "win", amount: 0.4321 } : null;
  });
  const [line, setLine] = useState<{ who: "b" | "s"; t: string }>({ who: "b", t: "Pick up to 10 numbers. If Kimmy's ball lands on one of yours, she brings free games!" });
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const toggle = (n: number) => {
    if (busy) return;
    setRes(null); setShown([]);
    setPicks((p) => (p.includes(n) ? p.filter((x) => x !== n) : p.length >= KENO_MATH.maxPicks ? p : [...p, n]));
  };
  const quick = () => {
    if (busy) return;
    const s = new Set<number>(); const k = picks.length || 8;
    while (s.size < k) s.add(1 + Math.floor(Math.random() * 80));
    setPicks([...s]); setRes(null); setShown([]);
  };

  const round = (mult: number, stake: number): Result => {
    const { rand } = nextRound();
    const drawn = kenoDraw(rand);
    const ev = kenoEvaluate(picks, drawn, SCALE, mult);
    return { drawn, hits: ev.hits, win: (stake * ev.win) / SCALE, bonus: ev.bonus, catBall: ev.catBall, x: ev.x };
  };

  const animate = (r: Result) =>
    new Promise<void>((ok) => {
      setShown([]);
      r.drawn.forEach((n, i) => timers.current.push(window.setTimeout(() => setShown((s) => [...s, n]), 90 * (i + 1))));
      timers.current.push(window.setTimeout(ok, 90 * r.drawn.length + 250));
    });
  const wait = (ms: number) => new Promise<void>((ok) => timers.current.push(window.setTimeout(ok, ms)));

  /**
   * One paid game plus any free games it triggers, or (buy) the bonus straight away: pay bet × buyX for the picked
   * count and go directly to the free games, as on the live casino. Resolves with what was staked and paid.
   */
  const playOnce = async (mult: number, buy = false): Promise<{ stake: number; paid: number } | null> => {
    if (!picks.length) { setLine({ who: "s", t: "Pick at least one number first~" }); return null; }
    const stake = Math.round(bet * mult * 1e8) / 1e8;
    const cost = buy ? Math.round(stake * (KENO_MATH.buyX[picks.length] ?? 0) * 1e8) / 1e8 : stake;
    if (!cost || !bank.take(cost)) { setLine({ who: "s", t: "Not enough chips. Refill up top!" }); return null; }
    setBusy(true);
    let paid = 0, left = 0, first = !buy, bonusPaid = 0, inBonus = false;
    if (buy) {
      left = KENO_MATH.freeGames; inBonus = true;
      setLine({ who: "b", t: `Bonus bought! ${KENO_MATH.freeGames} free games at ${KENO_MATH.fgMult}×!` });
      setStage({ kind: "bonus", bought: true }); setFree(left);
      await wait(3200);
      setStage(null);
    }
    do {
      const isFree = !first;
      const r = round(isFree ? KENO_MATH.fgMult : 1, stake);
      setRes(null);
      await animate(r);
      setRes(r);
      if (r.win > 0) { bank.pay(r.win); paid += r.win; if (inBonus || (first && r.bonus)) bonusPaid += r.win; }
      if (first && r.bonus) {
        left = KENO_MATH.freeGames; inBonus = true;
        setLine({ who: "b", t: `Kimmy's ball! ${KENO_MATH.freeGames} free games at ${KENO_MATH.fgMult}×!` });
        setStage({ kind: "bonus" });
        await wait(3200);
        setStage(null);
      } else { if (isFree) left--; setLine(r.win > 0 ? { who: "b", t: `${pick(WIN)} +${fmt(r.win)} BNB` } : { who: "s", t: pick(LOSE) }); }
      setFree(left);
      first = false;
      if (left > 0) await wait(700);
    } while (left > 0);
    if (inBonus) {
      setStage({ kind: "win", amount: bonusPaid });
      await wait(3800);
      setStage(null);
    }
    setBusy(false);
    return { stake: cost, paid };
  };

  const payTable = picks.length ? KENO_MATH.pays[picks.length] ?? {} : {};
  const dogBall = shown.length === KENO_MATH.draw ? shown[shown.length - 1] : null;

  return (
    <Panel
      title="Kimmy Keno"
      side={
        <>
          <Dealer who={line.who} text={line.t} />
          {free > 0 && <div className="keno-free">FREE GAMES LEFT: {free}</div>}
          <div className="paytable">
            <b>Pays for {picks.length || "—"} picks</b>
            {Object.entries(payTable).filter(([, x]) => Number(x) > 0).reverse().map(([hits, x]) => (
              <div key={hits} className={res && res.hits.length === Number(hits) ? "hit" : ""}><span>{hits} hits</span><span>{x}×</span></div>
            ))}
          </div>
        </>
      }
    >
      <div className="keno-wrap">
      {stage && (
        <div className={`keno-stage ${stage.kind}`} onClick={() => setStage(null)}>
          <div className="ks-rays" />
          <img src={stage.kind === "bonus" ? "/house/dog-bonus.jpg" : "/house/poodle-win.webp"} alt="Kimmy" />
          <div className="ks-words">
            {stage.kind === "bonus" ? (
              <>
                <b>BONUS!</b>
                <span>{stage.bought ? "Bonus bought. Kimmy's on her way!" : "Kimmy's ball landed on your number"}</span>
                <em>{KENO_MATH.freeGames} FREE GAMES · {KENO_MATH.fgMult}× PAYS</em>
              </>
            ) : (
              <>
                <b>YOU WIN!</b>
                <em>+{fmt(stage.amount ?? 0)} BNB</em>
                <span>from Kimmy's bonus</span>
              </>
            )}
          </div>
        </div>
      )}
      <div className="keno-board">
        {Array.from({ length: 80 }, (_, i) => i + 1).map((n) => {
          const picked = picks.includes(n), drawn = shown.includes(n);
          return [
            n === 41 ? <div key="divider" className="kn-divider" aria-hidden /> : null,
            <button key={n} className={`kn ${picked ? "pk" : ""} ${drawn ? "dr" : ""} ${picked && drawn ? "hit" : ""} ${n === dogBall ? "dog" : ""}`} onClick={() => toggle(n)}>
              {n === dogBall ? <img src="/house/dog-ball.jpg" alt="" /> : n}
            </button>,
          ];
        })}
      </div>
      </div>
      <div className="hcontrols">
        <BetBox value={bet} onChange={setBet} disabled={busy} />
        <div className="row">
          <button disabled={busy} onClick={quick}>Quick pick</button>
          <button disabled={busy} onClick={() => { setPicks([]); setRes(null); setShown([]); }}>Clear</button>
          <button className="primary big" disabled={busy || !picks.length} onClick={() => playOnce(1)}>{busy ? "Drawing…" : "Play"}</button>
          <button className="buybonus" disabled={busy || !picks.length} onClick={() => playOnce(1, true)} title={`${KENO_MATH.freeGames} free games at ${KENO_MATH.fgMult}×`}>
            Buy bonus{picks.length ? ` · ${fmt(bet * (KENO_MATH.buyX[picks.length] ?? 0), 3)} BNB` : ""}
          </button>
        </div>
        <AutoBet play={playOnce} busy={busy || !picks.length} />
        <p className="muted small">{picks.length}/{KENO_MATH.maxPicks} picked · {res ? `${res.hits.length} hits · ${res.win > 0 ? `won ${fmt(res.win)} BNB` : "no win"}` : "20 balls per game"}</p>
      </div>
    </Panel>
  );
}
