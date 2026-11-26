import { useEffect, useMemo, useRef, useState } from "react";
import { formatEther, type Address } from "viem";
import type { Point, Round } from "./useTap";

const WAD = 10n ** 18n;
const SUPPLY = 1_000_000_000n;
const f = (v: bigint) => Number(formatEther(v));
const money = (x: number) =>
  x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}K` : `$${x.toFixed(x < 10 ? 2 : 0)}`;
const amount = (x: number) =>
  x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}K` : x.toFixed(0);

type Mark = { x: number; y: number; p: Point; mine: boolean };

/**
 * Market-cap chart of the round, tap by tap: the curve while live, site trades and the pool price after launch.
 * Your own B and S taps are marked on the line, and the band underneath is how much you hold over time.
 */
export function TapChart({ round, points, mine, pending }: { round: Round; points: Point[]; mine: Address[]; pending?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(760);
  const [hover, setHover] = useState<Mark | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver((e) => setW(Math.max(320, Math.floor(e[0].contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const px = round.bnbUsd ? f(round.bnbUsd) : 0;
  const me = useMemo(() => new Set(mine.map((a) => a.toLowerCase())), [mine.join()]);
  const H = 300, PAD_L = 8, PAD_R = 64, TOP = 14, PRICE_H = 200, BAND_TOP = 226, BAND_H = 54;

  const data = useMemo(() => {
    const pts = [...points].sort((a, b) => a.time - b.time || Number(!!a.post) - Number(!!b.post) || a.i - b.i);
    // opening price of the curve: p(0) = 2T / 3S per whole token
    const T = (round.targetRaise ?? 0n) as bigint;
    const S = (round.CURVE_SUPPLY ?? 600_000_000n * WAD) as bigint;
    const p0 = S > 0n ? (2n * T * WAD) / (3n * S) : 0n;
    const series = [{ price: p0, p: null as Point | null }, ...pts.map((p) => ({ price: p.price, p }))];
    if (round.launched && round.dexPrice) series.push({ price: round.dexPrice as bigint, p: null });
    const mcap = series.map((s) => f(s.price * SUPPLY) * px);
    let held = 0n;
    const holdings = series.map((s) => {
      if (s.p && me.has(s.p.user.toLowerCase())) held += s.p.isBuy ? s.p.tokens : -s.p.tokens;
      return held < 0n ? 0n : held;
    });
    return { series, mcap, holdings };
  }, [points, round.bnbUsd, round.dexPrice, round.launched, me]);

  const n = data.series.length;
  const innerW = w - PAD_L - PAD_R;
  const X = (i: number) => PAD_L + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const lo = Math.min(...data.mcap), hi = Math.max(...data.mcap);
  const span = hi - lo || hi * 0.1 || 1;
  const Y = (v: number) => TOP + PRICE_H - ((v - (lo - span * 0.08)) / (span * 1.16)) * PRICE_H;
  const maxHeld = data.holdings.reduce((a, b) => (b > a ? b : a), 0n);
  const HY = (v: bigint) => BAND_TOP + BAND_H - (maxHeld === 0n ? 0 : (f(v) / f(maxHeld)) * BAND_H);

  const line = data.mcap.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${X(n - 1).toFixed(1)},${TOP + PRICE_H} L${X(0).toFixed(1)},${TOP + PRICE_H} Z`;
  const band = data.holdings.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${HY(v).toFixed(1)}`).join(" ") +
    ` L${X(n - 1).toFixed(1)},${BAND_TOP + BAND_H} L${X(0).toFixed(1)},${BAND_TOP + BAND_H} Z`;
  const marks: Mark[] = data.series.flatMap((s, i) =>
    s.p && (me.has(s.p.user.toLowerCase()) || !onlyMine) ? [{ x: X(i), y: Y(data.mcap[i]), p: s.p, mine: me.has(s.p.user.toLowerCase()) }] : [],
  );
  const ticks = [lo, (lo + hi) / 2, hi];

  // your stats
  const my = useMemo(() => {
    let bIn = 0, sOut = 0, b = 0, s = 0, bought = 0n;
    for (const p of points) {
      if (!me.has(p.user.toLowerCase())) continue;
      if (p.isBuy) { b++; bIn += f(p.bnb); bought += p.tokens; } else { s++; sOut += f(p.bnb); }
    }
    const heldNow = data.holdings[data.holdings.length - 1] ?? 0n;
    const nowPrice = f(data.series[n - 1]?.price ?? 0n);
    const value = f(heldNow) * nowPrice;
    const avg = bought > 0n ? (bIn / f(bought)) * Number(SUPPLY) * px : 0;
    return { b, s, held: f(heldNow), valueUsd: value * px, pnlUsd: (value + sOut - bIn) * px, avg };
  }, [points, me, data, px]);

  const last = data.mcap[n - 1] ?? 0;
  const first = data.mcap[0] ?? 0;
  const change = first ? ((last - first) / first) * 100 : 0;

  return (
    <section className="panel chart">
      <h2>Chart · ${round.symbol}</h2>
      <div className="chart-head">
        <div className="chart-big">
          <span>MARKET CAP</span>
          <b>{money(last)}</b>
          <em className={change >= 0 ? "good" : "bad"}>{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(1)}% since open</em>
        </div>
        <div className="chart-you">
          <div><span>You hold</span><b>{amount(my.held)}</b><small>{money(my.valueUsd)}</small></div>
          <div><span>Your PnL</span><b className={my.pnlUsd >= 0 ? "good" : "bad"}>{my.pnlUsd >= 0 ? "+" : "−"}{money(Math.abs(my.pnlUsd))}</b><small>{my.b} B · {my.s} S{pending ? ` · ${pending} sending` : ""}</small></div>
          <div><span>Avg entry</span><b>{my.avg ? money(my.avg) : "—"}</b><small>market cap</small></div>
        </div>
      </div>
      <div className="chart-tools">
        <label className="check"><input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> only my taps</label>
        <span className="legend"><i className="lb" /> your B <i className="ls" /> your S <i className="lo" /> others <i className="lh" /> your holdings</span>
      </div>
      <div className="chart-box" ref={box} onMouseLeave={() => setHover(null)}>
        <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`}>
          <defs>
            <linearGradient id="mcapFill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#ff6fa6" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#ff6fa6" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((t, k) => (
            <g key={k}>
              <line x1={PAD_L} x2={w - PAD_R} y1={Y(t)} y2={Y(t)} className="grid" />
              <text x={w - PAD_R + 6} y={Y(t) + 4} className="axis">{money(t)}</text>
            </g>
          ))}
          <path d={area} fill="url(#mcapFill)" />
          <path d={line} className="mcap" />
          {round.launched && n > 1 && <text x={X(n - 1) - 4} y={Y(last) - 10} className="axis end">pool</text>}
          {marks.map((m, k) =>
            m.mine ? (
              m.p.isBuy ? (
                <path key={k} d={`M${m.x},${m.y + 6} l-6,10 h12 z`} className="mk-b" onMouseEnter={() => setHover(m)} />
              ) : (
                <path key={k} d={`M${m.x},${m.y - 6} l-6,-10 h12 z`} className="mk-s" onMouseEnter={() => setHover(m)} />
              )
            ) : (
              <circle key={k} cx={m.x} cy={m.y} r={2.2} className={m.p.isBuy ? "dot-b" : "dot-s"} onMouseEnter={() => setHover(m)} />
            ),
          )}
          <line x1={PAD_L} x2={w - PAD_R} y1={BAND_TOP - 6} y2={BAND_TOP - 6} className="grid" />
          <path d={band} className="held" />
          <text x={w - PAD_R + 6} y={BAND_TOP + 12} className="axis">you</text>
          <text x={w - PAD_R + 6} y={BAND_TOP + 26} className="axis">{amount(my.held)}</text>
          {hover && <line x1={hover.x} x2={hover.x} y1={TOP} y2={BAND_TOP + BAND_H} className="cross" />}
        </svg>
        {hover && (
          <div className="chart-tip" style={{ left: Math.min(hover.x + 10, w - 190), top: Math.max(hover.y - 70, 0) }}>
            <b className={hover.p.isBuy ? "tb" : "ts"}>{hover.p.isBuy ? "B" : "S"}{hover.mine ? " · you" : ""}{hover.p.post ? " · after launch" : ""}</b>
            <span>{amount(f(hover.p.tokens))} ${round.symbol}</span>
            <span>{f(hover.p.bnb).toFixed(4)} BNB · {money(f(hover.p.bnb) * px)}</span>
            <span>mcap {money(f(hover.p.price * SUPPLY) * px)}</span>
            <small>{new Date(hover.p.time * 1000).toLocaleTimeString()}</small>
          </div>
        )}
        {points.length === 0 && <div className="chart-empty">No trades yet. The line starts at the opening price.</div>}
      </div>
    </section>
  );
}
