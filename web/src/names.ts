import { useEffect, useState } from "react";
import type { Address } from "viem";
import { pub } from "./useTap";
import { factoryAbi } from "./abi/factory";
import { FACTORY } from "./config";

/** Display names from the factory (`nameOf`), cached in memory and shared by every component that asks. */
const cache = new Map<string, string>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
let timer: number | null = null;

function flush() {
  timer = null;
  const want = [...pending];
  pending.clear();
  if (!want.length || !FACTORY) return;
  pub.multicall({
    contracts: want.map((a) => ({ address: FACTORY as Address, abi: factoryAbi, functionName: "nameOf", args: [a] })) as any,
    allowFailure: true,
  }).then((res) => {
    want.forEach((a, i) => cache.set(a, res[i]?.status === "success" ? String(res[i].result) : ""));
    listeners.forEach((f) => f());
  }).catch(() => want.forEach((a) => cache.set(a, "")));
}

export function nameOf(a?: string | null) {
  if (!a) return "";
  const k = a.toLowerCase();
  if (!cache.has(k) && !pending.has(k)) {
    pending.add(k);
    if (timer == null) timer = window.setTimeout(flush, 60);
  }
  return cache.get(k) ?? "";
}
/** After a rename, drop the cached value and refetch. */
export function forgetName(a: string) { cache.delete(a.toLowerCase()); nameOf(a); }

/** Re-render when names arrive. Use with `nameOf(addr)` in render. */
export function useNames() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((t) => t + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
}
