import { useState, type ReactNode } from "react";
import { bank, fmt, useBalance } from "./bank";

const RANKS = ["", "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS = ["♠", "♥", "♦", "♣"];

/** A playing card. `r` 1..13 (A..K), `s` 0..3. Face-down when `card` is null. */
export function Card({ card, big }: { card: { r: number; s: number } | null | undefined; big?: boolean }) {
  if (!card) return <span className={`pc back ${big ? "big" : ""}`}><i /></span>;
  const red = card.s === 1 || card.s === 2;
  return (
    <span className={`pc ${red ? "red" : ""} ${big ? "big" : ""}`}>
      <b>{RANKS[card.r]}</b>
      <i>{SUITS[card.s]}</i>
    </span>
  );
}

export function Die({ n }: { n: number }) {
  const pips: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  return <span className="die">{Array.from({ length: 9 }, (_, i) => <i key={i} className={pips[n]?.includes(i) ? "on" : ""} />)}</span>;
}

/** B-chan (wins) or S-chan (busts) behind the table, with a line of dialogue. */
export function Dealer({ who, text }: { who: "b" | "s"; text: string }) {
  return (
    <div className={`dealer ${who}`}>
      <div className="dealer-say">
        <p key={text}>{text}</p>
      </div>
      <div className="dealer-face">
        <img src={`/mascots/${who}-bust.webp`} alt="" />
        <span>{who === "b" ? "B-chan" : "S-chan"}</span>
      </div>
    </div>
  );
}

/** Stake input with ½ / ×2 / max. */
export function BetBox({ value, onChange, disabled }: { value: number; onChange(v: number): void; disabled?: boolean }) {
  const bal = useBalance();
  const [txt, setTxt] = useState(String(value));
  const set = (v: number) => { const x = Math.max(0.001, Math.min(Math.round(v * 1e6) / 1e6, Math.max(0.001, bal))); onChange(x); setTxt(String(x)); };
  return (
    <div className="betbox">
      <label>Bet (BNB)</label>
      <div className="row">
        <input value={txt} disabled={disabled} onChange={(e) => { setTxt(e.target.value); const n = Number(e.target.value); if (n > 0) onChange(n); }} />
        <button disabled={disabled} onClick={() => set(value / 2)}>½</button>
        <button disabled={disabled} onClick={() => set(value * 2)}>×2</button>
        <button disabled={disabled} onClick={() => set(bal)}>Max</button>
      </div>
    </div>
  );
}

export function Wallet() {
  const bal = useBalance();
  return (
    <div className="hwallet">
      <span>Practice chips</span>
      <b>{fmt(bal)} BNB</b>
      {bal < 0.01 && <button className="primary" onClick={() => bank.refill()}>Refill 10 BNB</button>}
    </div>
  );
}

const SFX = ["ドン!", "バーン!", "キラッ", "ジャーン!", "ズキュン!"];

export function Panel({ title, children, side }: { title: string; children: ReactNode; side?: ReactNode }) {
  return (
    <section className="panel hgame">
      <h2><span>{title}</span><i aria-hidden>{SFX[title.length % SFX.length]}</i></h2>
      <div className="hgame-body">
        <div className="hgame-main">{children}</div>
        {side && <div className="hgame-side">{side}</div>}
      </div>
    </section>
  );
}

/** Dealer lines */
export const WIN = ["Nice one! ☆", "Pay the player!", "The house blushes…", "Lucky lucky!", "Again, again!"];
export const LOSE = ["The house thanks you ♡", "Ehehe, mine now.", "So close~", "Try again, cutie.", "S-chan wins this one!"];
export const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)]!;
