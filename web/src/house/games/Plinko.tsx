import { useEffect, useRef, useState } from "react";
import { PLINKO_X100, plinkoRound, type PlinkoRisk } from "../math/plinko";
import { nextRound } from "../fair";
import { bank, fmt, fromU, toU } from "../bank";
import { BetBox, Dealer, LOSE, Panel, WIN, pick } from "../ui";
import { AutoBet } from "../auto";

type Ball = { id: number; path: number[]; t0: number; slot: number; x100: number };
const W = 560, H = 460, TOP = 30;

/** Plinko: drop a ball through the pins. 99% return, Stake's tables. */
export function Plinko() {
  const [bet, setBet] = useState(0.01);
  const [rows, setRows] = useState(12);
  const [risk, setRisk] = useState<PlinkoRisk>("medium");
  const [balls, setBalls] = useState<Ball[]>([]);
  const [hit, setHit] = useState<number | null>(null);
  const [line, setLine] = useState<{ who: "b" | "s"; t: string }>({ who: "b", t: "Drop as many balls as you like. Edges pay big!" });
  const [, tick] = useState(0);
  const id = useRef(0);
  useEffect(() => {
    let raf = 0;
    const loop = () => { tick((t) => t + 1); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const gap = (W - 60) / (rows + 1), rowH = (H - TOP - 60) / rows;
  const table = PLINKO_X100[risk][rows]!;
  const STEP = 70;

  /** Drop one ball at `mult` × the bet; resolves when it lands. */
  const playOnce = (mult: number) =>
    new Promise<{ stake: number; paid: number } | null>((ok) => {
      const stake = Math.round(bet * mult * 1e8) / 1e8;
      if (!bank.take(stake)) { setLine({ who: "s", t: "Not enough chips. Refill up top!" }); return ok(null); }
      const r = plinkoRound(nextRound().rand, risk, rows, toU(stake));
      const b: Ball = { id: ++id.current, path: r.path, t0: performance.now(), slot: r.slot, x100: r.x100 };
      setBalls((xs) => [...xs.slice(-60), b]);
      window.setTimeout(() => {
        const paid = fromU(r.pay);
        bank.pay(paid);
        setHit(r.slot);
        window.setTimeout(() => setHit((h) => (h === r.slot ? null : h)), 400);
        setLine(r.x100 >= 100 ? { who: "b", t: `${(r.x100 / 100).toFixed(2)}×! ${pick(WIN)}` } : { who: "s", t: `${(r.x100 / 100).toFixed(2)}×. ${pick(LOSE)}` });
        setBalls((xs) => xs.filter((x) => x.id !== b.id));
        ok({ stake, paid });
      }, STEP * rows + 80);
    });
  const drop = () => { void playOnce(1); };

  const pos = (b: Ball) => {
    const t = (performance.now() - b.t0) / STEP;
    const k = Math.min(rows, Math.floor(t)), f = Math.min(1, t - k);
    const rightsBefore = b.path.slice(0, k).reduce((a, x) => a + x, 0);
    const x0 = W / 2 + (rightsBefore - k / 2) * gap;
    const x1 = k < rows ? W / 2 + (rightsBefore + b.path[k]! - (k + 1) / 2) * gap : x0;
    const y0 = TOP + k * rowH, y1 = TOP + (k + 1) * rowH;
    return { x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f - Math.sin(f * Math.PI) * rowH * 0.35 };
  };

  return (
    <Panel title="Plinko" side={<Dealer who={line.who} text={line.t} />}>
      <svg className="plinko" viewBox={`0 0 ${W} ${H}`}>
        {Array.from({ length: rows }, (_, r) =>
          Array.from({ length: r + 3 }, (_, c) => (
            <circle key={`${r}-${c}`} cx={W / 2 + (c - (r + 2) / 2) * gap} cy={TOP + (r + 1) * rowH} r={3.2} className="pin" />
          )),
        )}
        {table.map((x, i) => {
          const cx = W / 2 + (i - rows / 2) * gap;
          const hot = x >= 1000 ? "x3" : x >= 200 ? "x2" : x >= 100 ? "x1" : "x0";
          return (
            <g key={i} className={`slot ${hot} ${hit === i ? "hit" : ""}`}>
              <rect x={cx - gap / 2 + 1} y={H - 44} width={gap - 2} height={30} rx={4} />
              <text x={cx} y={H - 24} textAnchor="middle">{x >= 10000 ? `${x / 100 | 0}` : (x / 100).toString()}</text>
            </g>
          );
        })}
        {balls.map((b) => { const p = pos(b); return <circle key={b.id} cx={p.x} cy={p.y} r={7} className="ball" />; })}
      </svg>
      <div className="hcontrols">
        <BetBox value={bet} onChange={setBet} />
        <div className="betbox">
          <label>Risk</label>
          <select value={risk} onChange={(e) => setRisk(e.target.value as PlinkoRisk)}>
            <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
          </select>
        </div>
        <div className="betbox">
          <label>Rows</label>
          <select value={rows} onChange={(e) => setRows(Number(e.target.value))}>
            {[8, 9, 10, 11, 12, 13, 14, 15, 16].map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <button className="primary big" onClick={drop}>Drop ball</button>
        <AutoBet play={playOnce} busy={false} overlap={150} />
        <span className="muted small">bet {fmt(bet)} BNB · top {(Math.max(...table) / 100).toLocaleString()}×</span>
      </div>
    </Panel>
  );
}
