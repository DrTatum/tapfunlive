/* Mines, Hi-Lo and Kimmy Krash: the "keep going or cash out" games.
   The same rules as the site's practice mode (MINES_MATH, HILO_MATH, CRASH_MATH), with every payout computed exactly in
   integers. Each round uses ONE nonce of the player's seed pair; its random stream is
     floats(serverSeed, clientSeed, nonce)   (see fair.ts)
   - Mines: Fisher-Yates over tiles 0..24 (for j = 24..1, swap j with floor(f*(j+1))); the first `mines` tiles are mines.
   - Hi-Lo: card i of the round is the i-th float: idx = floor(f*52), rank = idx % 13 + 1 (A=1 … K=13), suit = floor(idx / 13).
   - Krash: the first float f gives the crash point floor(97 * 2^32 / (2^32 - f*2^32)) / 100, clamped to 1.00 … 10,000×.
   The house edge (3%) is taken once per round, so every strategy returns 97%. */

export const MINES = { version: "msft95-mines-v1", tiles: 25, minMines: 1, maxMines: 24, rtp: 0.97, maxWinX: 10000 };
export const HILO = { version: "msft95-hilo-v1", ranks: 13, rtp: 0.97, maxWinX: 10000, maxCards: 500 };
export const CRASH = { version: "msft95-crash-v1", rtp: 0.97, maxX: 10000, launchMs: 1100, k: Math.LN2 / 7 };   // doubles every 7 s

const RTP_NUM = 97n, RTP_DEN = 100n;
const cap = (bet: bigint, x: number) => bet * BigInt(x);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

// ---------------------------------------------------------------- Mines
export function minesBoard(rand: () => number, mines: number): number[] {
  const a = Array.from({ length: MINES.tiles }, (_, i) => i);
  for (let j = MINES.tiles - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); const t = a[j]!; a[j] = a[r]!; a[r] = t; }
  return a.slice(0, mines).sort((x, y) => x - y);
}
/** bet x 0.97 x C(25,k)/C(25-m,k), rounded down, capped at maxWinX */
export function minesPay(bet: bigint, mines: number, gems: number): bigint {
  let num = RTP_NUM, den = RTP_DEN;
  for (let i = 0; i < gems; i++) { num *= BigInt(MINES.tiles - i); den *= BigInt(MINES.tiles - mines - i); }
  return min((bet * num) / den, cap(bet, MINES.maxWinX));
}
export const minesMult = (mines: number, gems: number) => { let x = MINES.rtp; for (let i = 0; i < gems; i++) x *= (25 - i) / (25 - mines - i); return x; };

// ---------------------------------------------------------------- Hi-Lo
export interface Card { r: number; s: number }
export function hiloCard(rand: () => number): Card { const idx = Math.floor(rand() * 52); return { r: (idx % 13) + 1, s: Math.floor(idx / 13) }; }
/** the i-th card of a round (i = 0 is the first card turned at Bet) */
export function hiloCardAt(stream: () => () => number, i: number): Card { const f = stream(); let c: Card = hiloCard(f); for (let k = 0; k < i; k++) c = hiloCard(f); return c; }
export type HiloChoice = "hi" | "lo" | "eq";
/** the two calls on a card and how many of the 13 ranks win each (ace and king: Higher/Lower or Same) */
export function hiloChoices(r: number): { k: HiloChoice; count: number; win: (n: number) => boolean }[] {
  if (r === 1) return [{ k: "hi", count: 12, win: (n) => n > 1 }, { k: "eq", count: 1, win: (n) => n === 1 }];
  if (r === 13) return [{ k: "lo", count: 12, win: (n) => n < 13 }, { k: "eq", count: 1, win: (n) => n === 13 }];
  return [{ k: "hi", count: 14 - r, win: (n) => n >= r }, { k: "lo", count: r, win: (n) => n <= r }];
}
/** bet x 0.97 x product(13 / winning ranks) over the right calls, rounded down, capped at maxWinX */
export function hiloPay(bet: bigint, counts: number[]): bigint {
  if (!counts.length) return bet;
  let num = RTP_NUM, den = RTP_DEN;
  for (const c of counts) { num *= 13n; den *= BigInt(c); }
  return min((bet * num) / den, cap(bet, HILO.maxWinX));
}

// ---------------------------------------------------------------- Kimmy Krash (multipliers in hundredths: 100 = 1.00x)
export function crashPoint(rand: () => number): number {
  const R = BigInt(Math.round(rand() * 2 ** 32)), D = 2n ** 32n;
  const h = Number((97n * D) / (D - R));
  return Math.max(100, Math.min(CRASH.maxX * 100, h));
}
/** the multiplier (hundredths, rounded down) after ms of flight */
export function crashMultAt(ms: number): number { return ms <= 0 ? 100 : Math.max(100, Math.floor(Math.exp((CRASH.k * ms) / 1000) * 100 + 1e-9)); }
/** ms of flight until the multiplier reaches h hundredths */
export function crashTimeOf(h: number): number { return h <= 100 ? 0 : Math.ceil((Math.log(h / 100) / CRASH.k) * 1000); }
export const crashPay = (bet: bigint, h: number) => (bet * BigInt(h)) / 100n;
