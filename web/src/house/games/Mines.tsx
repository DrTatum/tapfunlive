import { useState } from "react";
import { MINES, minesBoard, minesMult, minesPay } from "../math/stateful";
import { nextRound } from "../fair";
import { bank, fmt, fromU, toU } from "../bank";
import { BetBox, Dealer, LOSE, Panel, WIN, pick } from "../ui";

/** Mines: 25 tiles, pick how many mines, flip gems, cash out before you hit one. */
export function Mines() {
  const [bet, setBet] = useState(0.01);
  const [mines, setMines] = useState(3);
  const [board, setBoard] = useState<number[] | null>(null);
  const [open, setOpen] = useState<number[]>([]);
  const [state, setState] = useState<"idle" | "play" | "bust" | "cashed">("idle");
  const [stake, setStake] = useState(0);
  const [line, setLine] = useState<{ who: "b" | "s"; t: string }>({ who: "b", t: "Find the gems, dodge the bombs. Cash out whenever you like!" });

  const start = () => {
    if (!bank.take(bet)) return setLine({ who: "s", t: "Not enough chips. Refill up top!" });
    setStake(bet);
    setBoard(minesBoard(nextRound().rand, mines));
    setOpen([]);
    setState("play");
    setLine({ who: "b", t: `${mines} mine${mines > 1 ? "s" : ""} hidden. Good luck!` });
  };
  const pay = fromU(minesPay(toU(stake), mines, open.length));
  const flip = (i: number) => {
    if (state !== "play" || !board || open.includes(i)) return;
    if (board.includes(i)) { setOpen((o) => [...o, i]); setState("bust"); setLine({ who: "s", t: pick(LOSE) }); return; }
    const n = [...open, i];
    setOpen(n);
    if (n.length === MINES.tiles - mines) { const p = fromU(minesPay(toU(stake), mines, n.length)); bank.pay(p); setState("cashed"); setLine({ who: "b", t: `Cleared the board! +${fmt(p)} BNB` }); }
    else setLine({ who: "b", t: pick(WIN) });
  };
  const cashOut = () => {
    if (state !== "play" || !open.length) return;
    bank.pay(pay); setState("cashed"); setLine({ who: "b", t: `Cashed out ${fmt(pay)} BNB!` });
  };
  const reveal = state === "bust" || state === "cashed";

  return (
    <Panel title="Mines" side={<Dealer who={line.who} text={line.t} />}>
      <div className="mines-grid">
        {Array.from({ length: MINES.tiles }, (_, i) => {
          const isMine = board?.includes(i), opened = open.includes(i);
          const show = opened || (reveal && board);
          return (
            <button key={i} className={`mt ${opened ? "op" : ""} ${show ? (isMine ? "bomb" : "gem") : ""} ${opened && isMine ? "boom" : ""}`} onClick={() => flip(i)} disabled={state !== "play"}>
              {show ? (isMine ? "💣" : "💎") : ""}
            </button>
          );
        })}
      </div>
      <div className="hcontrols">
        {state !== "play" ? (
          <>
            <BetBox value={bet} onChange={setBet} />
            <div className="betbox">
              <label>Mines</label>
              <select value={mines} onChange={(e) => setMines(Number(e.target.value))}>
                {Array.from({ length: MINES.maxMines }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <button className="primary big" onClick={start}>Bet</button>
          </>
        ) : (
          <div className="row">
            <span className="mines-x">{minesMult(mines, open.length).toFixed(2)}× · next {minesMult(mines, open.length + 1).toFixed(2)}×</span>
            <button className="primary big" disabled={!open.length} onClick={cashOut}>Cash out {fmt(pay)} BNB</button>
          </div>
        )}
      </div>
    </Panel>
  );
}
