import { useRef, useState } from "react";
import { HILO, hiloCard, hiloChoices, hiloPay, type Card as C } from "../math/stateful";
import { nextRound } from "../fair";
import { bank, fmt, fromU, toU } from "../bank";
import { BetBox, Card, Dealer, LOSE, Panel, WIN, pick } from "../ui";

const LABEL = { hi: "Higher or same", lo: "Lower or same", eq: "Same" } as const;

/** Hi-Lo: call the next card, keep going or cash out. 97% return on any strategy. */
export function HiLo() {
  const [bet, setBet] = useState(0.01);
  const [cards, setCards] = useState<C[]>([]);
  const [counts, setCounts] = useState<number[]>([]);
  const [state, setState] = useState<"idle" | "play" | "bust" | "cashed">("idle");
  const [line, setLine] = useState<{ who: "b" | "s"; t: string }>({ who: "b", t: "Higher or lower? Every right call grows your multiplier." });
  const rand = useRef<(() => number) | null>(null);
  const stake = useRef(0);

  const start = () => {
    if (!bank.take(bet)) return setLine({ who: "s", t: "Not enough chips. Refill up top!" });
    stake.current = bet;
    rand.current = nextRound().rand;
    setCards([hiloCard(rand.current)]);
    setCounts([]);
    setState("play");
    setLine({ who: "b", t: "First card's out. Make your call!" });
  };
  const cur = cards[cards.length - 1];
  const payNow = fromU(hiloPay(toU(stake.current), counts));
  const call = (k: "hi" | "lo" | "eq" | "skip") => {
    if (state !== "play" || !rand.current || !cur) return;
    const next = hiloCard(rand.current);
    setCards((c) => [...c, next].slice(-HILO.maxCards));
    if (k === "skip") return setLine({ who: "b", t: "Skipped. New card." });
    const ch = hiloChoices(cur.r).find((c) => c.k === k)!;
    if (!ch.win(next.r)) { setState("bust"); setLine({ who: "s", t: pick(LOSE) }); return; }
    setCounts((c) => [...c, ch.count]);
    setLine({ who: "b", t: pick(WIN) });
  };
  const cashOut = () => {
    if (state !== "play" || !counts.length) return;
    bank.pay(payNow);
    setState("cashed");
    setLine({ who: "b", t: `Cashed out ${fmt(payNow)} BNB!` });
  };
  const mult = stake.current ? payNow / stake.current : 1;
  const nextX = (k: "hi" | "lo" | "eq") => {
    if (!cur) return "—";
    const ch = hiloChoices(cur.r).find((c) => c.k === k);
    return ch ? `${(0.97 * 13 / ch.count * (counts.reduce((a, c) => a * 13 / c, 1))).toFixed(2)}×` : null;
  };

  return (
    <Panel title="Hi-Lo" side={<Dealer who={line.who} text={line.t} />}>
      <div className="hilo-table">
        <div className="hilo-cur">{cur ? <Card card={cur} big /> : <Card card={null} big />}</div>
        <div className="hilo-mult">
          <span>Multiplier</span>
          <b>{state === "idle" ? "—" : `${mult.toFixed(2)}×`}</b>
          <small>{state === "play" ? `cash out: ${fmt(payNow)} BNB` : state === "bust" ? "busted" : state === "cashed" ? `paid ${fmt(payNow)} BNB` : " "}</small>
        </div>
      </div>
      <div className="hilo-trail">{cards.slice(-14).map((c, i) => <Card key={i} card={c} />)}</div>
      <div className="hcontrols">
        {state !== "play" ? (
          <>
            <BetBox value={bet} onChange={setBet} />
            <button className="primary big" onClick={start}>Deal</button>
          </>
        ) : (
          <div className="row wrap">
            {cur && hiloChoices(cur.r).map((ch) => (
              <button key={ch.k} className={`primary big ${ch.k}`} onClick={() => call(ch.k)}>
                {ch.k === "hi" ? "▲" : ch.k === "lo" ? "▼" : "="} {LABEL[ch.k]} <small>{nextX(ch.k)}</small>
              </button>
            ))}
            <button onClick={() => call("skip")}>Skip</button>
            <button className="ghost big" disabled={!counts.length} onClick={cashOut}>Cash out {fmt(payNow)}</button>
          </div>
        )}
      </div>
    </Panel>
  );
}
