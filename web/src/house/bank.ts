import { useEffect, useState } from "react";

/** Practice chips in BNB, kept in this browser. Live mode swaps this for the House API balance. */
const KEY = "tapfun-house-practice";
export const START = 10;
const listeners = new Set<(b: number) => void>();
let bal = (() => { try { const v = Number(localStorage.getItem(KEY)); return Number.isFinite(v) && localStorage.getItem(KEY) !== null ? v : START; } catch { return START; } })();
const set = (v: number) => { bal = Math.max(0, Math.round(v * 1e8) / 1e8); try { localStorage.setItem(KEY, String(bal)); } catch {} listeners.forEach((f) => f(bal)); };

export const bank = {
  get: () => bal,
  /** take a stake; false if it doesn't fit */
  take(x: number) { if (!(x > 0) || x > bal + 1e-12) return false; set(bal - x); return true; },
  pay(x: number) { if (x > 0) set(bal + x); },
  refill() { set(START); },
};
export function useBalance() {
  const [b, setB] = useState(bal);
  useEffect(() => { listeners.add(setB); return () => { listeners.delete(setB); }; }, []);
  return b;
}
export const fmt = (x: number, d = 4) => x.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) });
/** stakes to bigint "units" (1e8 per BNB) so the backend's integer math runs unchanged */
export const U = 100_000_000;
export const toU = (x: number) => BigInt(Math.round(x * U));
export const fromU = (u: bigint) => Number(u) / U;
