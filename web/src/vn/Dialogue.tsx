import { useEffect, useState } from "react";

export type Line = { id: number; who: "b" | "s" | "sys"; text: string };

export const NAMES = { b: "B-chan", s: "S-chan", sys: "SYSTEM" } as const;

/** The black visual-novel text box, with a typewriter reveal and a blinking ▼ when the line is done. */
export function Dialogue({ line }: { line: Line | null }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    if (!line) return;
    const id = setInterval(() => setN((k) => (k >= line.text.length ? (clearInterval(id), k) : k + 1)), 28);
    return () => clearInterval(id);
  }, [line?.id]);
  if (!line) return <div className="dialogue" />;
  const done = n >= line.text.length;
  return (
    <div className="dialogue" onClick={() => setN(line.text.length)}>
      <div className="speaker">【{NAMES[line.who]}】</div>
      <p>
        {line.text.slice(0, n)}
        {done && <span className="caret">▼</span>}
      </p>
    </div>
  );
}

/** Small line bank so the girls don't repeat themselves every tap. */
export const LINES = {
  hello: [
    "Welcome to the round~ Press B to buy, S to sell. Up to 8 taps a second!",
    "Ready? B buys up to $100 a tap, S sells up to $20. Let's go!",
  ],
  buy: ["Bam!! Keep pressing!", "Bought! More, more!", "Nice tap! The curve climbs~", "B-B-B-B! That's the spirit!", "We're not done yet!"],
  sell: ["Bye-bye~ sold a little slice!", "S tap! Max $20, 3% goes to the pool.", "Taking profit? So careful~", "Sold a slice. Still holding?"],
  other: (who: string, buy: boolean, usd: string) => (buy ? `${who} pressed B! (${usd})` : `${who} sold ${usd} with S...`),
  launched: (sym: string) => `Liftoff!! $${sym} is live on PancakeSwap! Claim your bag, and keep tapping~`,
  closed: "Time's up... The round ended. Refunds are open.",
  postBuy: ["Bought on PancakeSwap! Bam!", "Straight from the pool~", "B on the DEX! Nice!"],
  postSell: ["Sold a slice on PancakeSwap~", "S on the DEX! Bye-bye!", "Little profit, little sell~"],
  approve: "First S after launch: approving your tokens for the router once...",
};

export const pick = <T,>(xs: T[], seed: number) => xs[Math.abs(seed) % xs.length];
