import { useMemo, useState } from "react";
import { MACAU_MATH, macauClasses, macauDeal, macauReturn, macauSpots, type MacauGame } from "../math/macau-math.js";
import { csClasses, csDeal, csDen, csReturn, csSpotMax, csSpots } from "../math/casino-math.js";
import { nextRound } from "../fair";
import { bank, fmt } from "../bank";
import { Card, Dealer, Die, LOSE, Panel, WIN, pick } from "../ui";
import { AutoBet } from "../auto";

export type TableId = MacauGame | "fishprawncrab" | "threecard";
export const MACAU_TABLES: { id: TableId; name: string; zh: string }[] = [
  { id: "baccarat", name: "Baccarat", zh: "百家乐" },
  { id: "sicbo", name: "Sic Bo", zh: "骰宝" },
  { id: "dragontiger", name: "Dragon Tiger", zh: "龙虎" },
  { id: "fantan", name: "Fan-Tan", zh: "番摊" },
  { id: "fishprawncrab", name: "Fish-Prawn-Crab", zh: "鱼虾蟹" },
  { id: "threecard", name: "Three Card Baccarat", zh: "三公" },
];
const FPC = ["", "🐟", "🦐", "🦀", "🐓", "🎃", "🪙"];
const isMacau = (g: TableId): g is MacauGame => g in MACAU_MATH.games;

/** One interface over both math files, exactly as the server's macau.ts does it. */
function fam(g: TableId) {
  if (isMacau(g)) return { spots: macauSpots(g), deal: (r: () => number) => macauDeal(g, r), ret: (s: string, o: any) => macauReturn(g, s, o), den: 100, classes: macauClasses(g) as any[] | null, max: (_s: string) => 0 };
  return { spots: csSpots(g), deal: (r: () => number) => csDeal(g, r), ret: (s: string, o: any) => csReturn(g, s, o), den: csDen(g), classes: csClasses(g), max: (s: string) => csSpotMax(g, s) };
}

const NAMES: Record<string, string> = {
  player: "Player", banker: "Banker", tie: "Tie", ppair: "Player pair", bpair: "Banker pair", either: "Either pair", perfect: "Perfect pair",
  dragon7: "Dragon 7", panda8: "Panda 8", lucky6: "Lucky 6", big: "Big", small: "Small", pbonus: "Player bonus", bbonus: "Banker bonus",
  odd: "Odd", even: "Even", anytriple: "Any triple", dragon: "Dragon", tiger: "Tiger", stie: "Suited tie", pfaces: "Player 3 faces",
};
function label(g: TableId, s: string) {
  if (NAMES[s]) return NAMES[s]!;
  let m;
  if ((m = s.match(/^total(\d+)$/))) return `Total ${m[1]}`;
  if ((m = s.match(/^triple(\d)$/))) return `Triple ${m[1]}`;
  if ((m = s.match(/^double(\d)$/))) return `Double ${m[1]}`;
  if ((m = s.match(/^single(\d)$/))) return `Single ${m[1]}`;
  if ((m = s.match(/^combo(\d)(\d)$/))) return `${m[1]} + ${m[2]}`;
  if ((m = s.match(/^fan(\d)$/))) return `Fan ${m[1]}`;
  if ((m = s.match(/^kwok(\d)(\d)$/))) return `Kwok ${m[1]}·${m[2]}`;
  if ((m = s.match(/^nim(\d)(\d)$/))) return `Nim ${m[1]}/${m[2]}`;
  if (g === "fishprawncrab") {
    if ((m = s.match(/^s(\d)$/))) return `${FPC[+m[1]!]} single`;
    if ((m = s.match(/^t(\d)$/))) return `${FPC[+m[1]!]} triple`;
    if ((m = s.match(/^pr(\d)(\d)$/))) return `${FPC[+m[1]!]}${FPC[+m[2]!]} pair`;
  }
  return s;
}

/** Macau room: every table shares one chip layout UI; the outcome is drawn with the casino's own math. */
export function MacauTable({ game }: { game: TableId }) {
  const F = useMemo(() => fam(game), [game]);
  const [chip, setChip] = useState(0.01);
  const [bets, setBets] = useState<Record<string, number>>({});
  const [out, setOut] = useState<any>(null);
  const [won, setWon] = useState<Record<string, number>>({});
  const [line, setLine] = useState<{ who: "b" | "s"; t: string }>({ who: "b", t: "Place your chips, then deal!" });
  const stake = Object.values(bets).reduce((a, b) => a + b, 0);

  const best = useMemo(() => {
    const m: Record<string, number> = {};
    for (const s of F.spots) {
      let x = F.max(s);
      if (F.classes) for (const o of F.classes) x = Math.max(x, F.ret(s, o));
      m[s] = x / F.den;
    }
    return m;
  }, [F]);

  const place = (s: string) => { setOut(null); setWon({}); setBets((b) => ({ ...b, [s]: Math.round(((b[s] ?? 0) + chip) * 1e6) / 1e6 })); };
  /** One hand with the whole layout scaled by `mult`. */
  const playOnce = async (mult: number): Promise<{ stake: number; paid: number } | null> => {
    if (!stake) { setLine({ who: "s", t: "No chips on the table yet~" }); return null; }
    const layout = Object.fromEntries(Object.entries(bets).map(([k, v]) => [k, Math.round(v * mult * 1e8) / 1e8]));
    const total = Object.values(layout).reduce((a, b) => a + b, 0);
    if (!bank.take(total)) { setLine({ who: "s", t: "Not enough chips. Refill up top!" }); return null; }
    const o = F.deal(nextRound().rand);
    const per: Record<string, number> = {}; let paid = 0;
    for (const [s, v] of Object.entries(layout)) { const p = (v * F.ret(s, o)) / F.den; if (p > 0) per[s] = p; paid += p; }
    bank.pay(paid);
    setOut(o); setWon(per);
    setLine(paid > total ? { who: "b", t: `${pick(WIN)} +${fmt(paid - total)} BNB` } : paid > 0 ? { who: "b", t: `Paid ${fmt(paid)} BNB back.` } : { who: "s", t: pick(LOSE) });
    await new Promise((ok) => setTimeout(ok, 500));
    return { stake: total, paid };
  };
  const deal = () => { void playOnce(1); };
  const name = MACAU_TABLES.find((t) => t.id === game)!;

  return (
    <Panel title={`${name.name} · ${name.zh}`} side={<Dealer who={line.who} text={line.t} />}>
      <div className="mc-outcome">{out ? <Outcome game={game} o={out} /> : <span className="muted">The table is open.</span>}</div>
      <div className={`mc-spots g-${game}`}>
        {F.spots.map((s) => (
          <button key={s} className={`mc-spot ${bets[s] ? "on" : ""} ${won[s] ? "won" : ""}`} onClick={() => place(s)}>
            <b>{label(game, s)}</b>
            <small>{best[s] ? `${+(best[s]! - 1).toFixed(2)}:1` : ""}</small>
            {bets[s] ? <i>{fmt(bets[s]!, 3)}</i> : null}
          </button>
        ))}
      </div>
      <div className="hcontrols">
        <div className="betbox">
          <label>Chip (BNB)</label>
          <div className="row">
            {[0.001, 0.005, 0.01, 0.05, 0.1].map((c) => <button key={c} className={chip === c ? "on" : ""} onClick={() => setChip(c)}>{c}</button>)}
          </div>
        </div>
        <button onClick={() => { setBets({}); setOut(null); setWon({}); }}>Clear</button>
        <button className="primary big" disabled={!stake} onClick={deal}>Deal · {fmt(stake, 3)} BNB</button>
        <AutoBet play={playOnce} busy={!stake} />
      </div>
    </Panel>
  );
}

function Outcome({ game, o }: { game: TableId; o: any }) {
  if (game === "baccarat" || game === "threecard")
    return (
      <div className="mc-hands">
        <div className={o.w === "player" ? "mcwin" : ""}><span>Player {o.pt ?? ""}</span><div className="cards">{o.player.map((c: any, i: number) => <Card key={i} card={c} />)}</div></div>
        <div className={o.w === "banker" ? "mcwin" : ""}><span>Banker {o.bt ?? ""}</span><div className="cards">{o.banker.map((c: any, i: number) => <Card key={i} card={c} />)}</div></div>
        <b className="mc-w">{String(o.w).toUpperCase()} WINS</b>
      </div>
    );
  if (game === "dragontiger")
    return (
      <div className="mc-hands">
        <div className={o.w === "dragon" ? "mcwin" : ""}><span>Dragon 龙</span><div className="cards"><Card card={o.dragon} big /></div></div>
        <div className={o.w === "tiger" ? "mcwin" : ""}><span>Tiger 虎</span><div className="cards"><Card card={o.tiger} big /></div></div>
        <b className="mc-w">{String(o.w).toUpperCase()}{o.suited ? " · SUITED" : ""}</b>
      </div>
    );
  if (game === "sicbo")
    return <div className="mc-dice">{o.dice.map((d: number, i: number) => <Die key={i} n={d} />)}<b>Total {o.dice.reduce((a: number, b: number) => a + b, 0)}</b></div>;
  if (game === "fishprawncrab")
    return <div className="mc-dice fpc">{o.dice.map((d: number, i: number) => <span key={i} className="fpc-die">{FPC[d]}</span>)}</div>;
  if (game === "fantan")
    return <div className="mc-dice"><span className="beads">{"●".repeat(o.beads)}</span><b>{o.beads} beads · Fan {o.n}</b></div>;
  return <pre>{JSON.stringify(o)}</pre>;
}
