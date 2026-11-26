import { useRef, useState } from "react";
import { bjValue, cmShoeFor, hgAct, hgStart, hgView, type Shoe } from "../math/casino-math.js";
import { nextRound } from "../fair";
import { bank, fmt } from "../bank";
import { BetBox, Card, Dealer, LOSE, Panel, WIN, pick } from "../ui";

/** Blackjack: the casino's own engine (dealer stands on soft 17, doubles, splits; blackjack pays 3:2). */
export function Blackjack() {
  const [bet, setBet] = useState(0.01);
  const [view, setView] = useState<any>(null);
  const [line, setLine] = useState<{ who: "b" | "s"; t: string }>({ who: "b", t: "Take a seat! Beat the dealer without going over 21." });
  const shoe = useRef<Shoe | null>(null);
  const st = useRef<any>(null);
  const stake = useRef(0);
  const units = useRef(1);

  const finish = (v: any) => {
    const paid = (stake.current * v.ret100) / 100;
    if (paid > 0) bank.pay(paid);
    const spent = stake.current * v.units;
    setLine(paid > spent ? { who: "b", t: `${pick(WIN)} +${fmt(paid - spent)} BNB` } : paid === spent ? { who: "b", t: "Push! Your bet's back." } : { who: "s", t: pick(LOSE) });
  };
  const deal = () => {
    if (!bank.take(bet)) return setLine({ who: "s", t: "Not enough chips. Refill up top!" });
    stake.current = bet; units.current = 1;
    shoe.current = cmShoeFor("blackjack", nextRound().rand);
    st.current = hgStart("blackjack", shoe.current);
    const v = hgView("blackjack", st.current);
    setView(v);
    if (v.done) finish(v); else setLine({ who: "b", t: "Hit or stand?" });
  };
  const act = (a: string) => {
    if (!st.current || !shoe.current) return;
    const before = hgView("blackjack", st.current);
    const extraUnits = a === "double" || a === "split" ? 1 : 0;
    if (extraUnits && !bank.take(stake.current * extraUnits)) return setLine({ who: "s", t: "Not enough chips for that." });
    st.current = hgAct("blackjack", st.current, shoe.current, a);
    const v = hgView("blackjack", st.current);
    // settle any stake difference the engine applied (e.g. a split that doubled more than one hand)
    const diff = v.units - before.units - extraUnits;
    if (diff > 0) bank.take(stake.current * diff);
    setView(v);
    if (v.done) finish(v);
  };

  const dealerCards: any[] = view?.d ?? [];
  const dVal = view?.done ? bjValue(dealerCards.filter(Boolean)).t : dealerCards[0] ? bjValue([dealerCards[0]]).t : null;
  const playing = view && !view.done;

  return (
    <Panel title="Blackjack" side={<Dealer who={line.who} text={line.t} />}>
      <div className="bj-table">
        <div className="bj-row">
          <span className="bj-label">Dealer {dVal != null ? `· ${dVal}` : ""}</span>
          <div className="cards">{dealerCards.length ? dealerCards.map((c, i) => <Card key={i} card={c} big />) : <><Card card={null} big /><Card card={null} big /></>}</div>
        </div>
        <div className="bj-hands">
          {(view?.hands ?? [{ c: [] }]).map((h: any, i: number) => {
            const v = h.c?.length ? bjValue(h.c) : null;
            return (
              <div key={i} className={`bj-row ${playing && view.act === i ? "act" : ""}`}>
                <span className="bj-label">
                  You {v ? `· ${v.soft && v.t <= 21 ? "soft " : ""}${v.t}` : ""} {h.mult > 1 ? "· doubled" : ""}
                  {h.done && view?.done ? (h.ret > 100 * (h.mult ?? 1) ? " · WIN" : h.ret === 100 * (h.mult ?? 1) ? " · PUSH" : " · LOSE") : ""}
                </span>
                <div className="cards">{h.c?.length ? h.c.map((c: any, j: number) => <Card key={j} card={c} big />) : <><Card card={null} big /><Card card={null} big /></>}</div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="hcontrols">
        {playing ? (
          <div className="row">
            {(["hit", "stand", "double", "split"] as const).map((a) => (
              <button key={a} className={a === "hit" || a === "stand" ? "primary big" : "big"} disabled={!view.can?.[a]} onClick={() => act(a)}>{a[0]!.toUpperCase() + a.slice(1)}</button>
            ))}
          </div>
        ) : (
          <>
            <BetBox value={bet} onChange={setBet} />
            <button className="primary big" onClick={deal}>Deal</button>
            {view?.done && <span className="muted small">paid {fmt((stake.current * view.ret100) / 100)} BNB on {fmt(stake.current * view.units)} staked</span>}
          </>
        )}
      </div>
    </Panel>
  );
}
