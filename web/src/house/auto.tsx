import { useEffect, useRef, useState } from "react";
import { fmt } from "./bank";

/** One round at `mult` × the base stake. Resolves with what was staked and paid, or null if it couldn't play. */
export type PlayOnce = (mult: number) => Promise<{ stake: number; paid: number } | null>;

type Cfg = { count: number };

/**
 * Auto bet: repeat a round with the same picks or layout and the same stake, 10, 25, 50 or 100 times, or until
 * the chips run out or Stop is pressed.
 */
export function AutoBet({ play, busy, unit = "BNB", overlap }: { play: PlayOnce; busy: boolean; unit?: string; overlap?: number }) {
  const [open, setOpen] = useState(true);
  const [cfg, setCfg] = useState<Cfg>({ count: 10 });
  const [running, setRunning] = useState(false);
  const [stats, setStats] = useState({ n: 0, profit: 0 });
  const stop = useRef(false);
  const playRef = useRef(play);
  playRef.current = play;
  useEffect(() => () => { stop.current = true; }, []);

  const start = async () => {
    stop.current = false;
    setRunning(true);
    const mult = 1;
    let n = 0, profit = 0;
    setStats({ n: 0, profit: 0 });
    if (overlap) {
      // Games like Plinko: start the next round every `overlap` ms without waiting for the last one to land.
      const live: Promise<unknown>[] = [];
      let started = 0, broke = false;
      while (!stop.current && !broke && started < cfg.count) {
        started++;
        live.push(playRef.current(mult).then((r) => {
          if (!r) { broke = true; return; }
          n++; profit += r.paid - r.stake; setStats({ n, profit });
        }));
        await new Promise((ok) => setTimeout(ok, overlap));
      }
      await Promise.all(live);
      setRunning(false);
      return;
    }
    while (!stop.current && (cfg.count === 0 || n < cfg.count)) {
      const r = await playRef.current(mult);
      if (!r) break;
      n++;
      const net = r.paid - r.stake;
      profit += net;
      setStats({ n, profit });
      await new Promise((ok) => setTimeout(ok, 200));
    }
    setRunning(false);
  };

  return (
    <div className="autobet">
      <div className="row">
        <button className={open ? "on" : ""} disabled={running} onClick={() => setOpen((o) => !o)}>Auto {open ? "▲" : "▼"}</button>
        {running ? (
          <button className="primary" onClick={() => { stop.current = true; }}>Stop auto ({stats.n}{cfg.count ? `/${cfg.count}` : ""})</button>
        ) : open ? (
          <button className="primary" disabled={busy} onClick={start}>Start auto</button>
        ) : null}
        {(running || stats.n > 0) && (
          <span className={`small ${stats.profit >= 0 ? "good" : "bad"}`}>{stats.n} rounds · {stats.profit >= 0 ? "+" : "−"}{fmt(Math.abs(stats.profit))} {unit}</span>
        )}
      </div>
      {open && !running && (
        <div className="auto-grid">
          <label>Bets
            <span className="row">
              {[10, 25, 50, 100].map((n) => (
                <button key={n} className={cfg.count === n ? "on" : ""} onClick={() => setCfg((c) => ({ ...c, count: n }))}>{n}</button>
              ))}
            </span>
          </label>
        </div>
      )}
    </div>
  );
}
