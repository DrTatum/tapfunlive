import { bscTestnet, bsc } from "viem/chains";

const env = import.meta.env;
const q = new URLSearchParams(window.location.search);

export const CHAIN = env.VITE_CHAIN === "56" ? bsc : bscTestnet;
export const RPC_URL: string =
  env.VITE_RPC_URL || (CHAIN.id === 56 ? "https://bsc-dataseed.bnbchain.org" : "https://bsc-testnet-dataseed.bnbchain.org");
export const PRIVY_APP_ID: string = env.VITE_PRIVY_APP_ID || "";
function stored(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
/** Factory: ?factory= → the one you deployed from this browser → build-time VITE_FACTORY. */
export const FACTORY = (q.get("factory") || stored("tapfun-factory") || env.VITE_FACTORY || "") as `0x${string}` | "";
// VIEW and LAUNCHER are live: in-site links change the page without reloading (so the music keeps playing),
// and syncRoute() updates them from the new URL before the app re-renders.
export let VIEW = q.get("view") || "";
/** Referral: a ?ref=0x… link is remembered in this browser until the tap wallet records it on-chain. */
const refParam = q.get("ref") || "";
if (/^0x[0-9a-fA-F]{40}$/.test(refParam)) {
  try {
    if (!localStorage.getItem("tapfun-ref-done")) localStorage.setItem("tapfun-ref", refParam);
  } catch {}
}
export const pendingRef = () => stored("tapfun-ref") as `0x${string}` | "";
export let LAUNCHER = (q.get("l") || env.VITE_LAUNCHER || "") as `0x${string}` | "";
export function syncRoute() {
  const p = new URLSearchParams(window.location.search);
  VIEW = p.get("view") || "";
  LAUNCHER = (p.get("l") || env.VITE_LAUNCHER || "") as `0x${string}` | "";
}
export const PORTAL = "0x000042108465206185A077Edc3F3fd2b49060000" as const;
export const X_PROVER = "https://verifyx.taxed.fun/prove";
export const EXPLORER = CHAIN.id === 56 ? "https://bscscan.com" : "https://testnet.bscscan.com";
export const FLAP = CHAIN.id === 56 ? "https://flap.sh/bnb" : "https://flap.sh/bnb-testnet";
export const PANCAKE = (token: string) =>
  `https://pancakeswap.finance/swap?chain=${CHAIN.id === 56 ? "bsc" : "bscTestnet"}&outputCurrency=${token}`;
export const FAUCET = "https://www.bnbchain.org/en/testnet-faucet";
export const TOKEN_IMPL = "0x7777c57ff7dc441c1715b2e36fa581c48B782222" as const;
export const GUARDIAN = (CHAIN.id === 56 ? "0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b" : "0x00004d58290854c5E9880F4b5B1993c6Ad8b0000") as `0x${string}`;
export const X_VERIFIER = (CHAIN.id === 56 ? "0xcA8DBE6CAC4BFDc41226b0BaF2359fd99989b3E4" : "0x236C4AF8e0674fB22a139DDE4C2A518CBA819932") as `0x${string}`;
export const CHAINLINK_BNB_USD = (CHAIN.id === 56 ? "0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE" : "0x0000000000000000000000000000000000000000") as `0x${string}`;
/** The V2 router and wrapped BNB the Flap Pool Launch pool trades through (DEX0). */
export const ROUTER = (env.VITE_ROUTER || (CHAIN.id === 56 ? "0x10ED43C718714eb63d5aA57B78B54704E256024E" : "0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3")) as `0x${string}`;
export const WBNB = (env.VITE_WBNB || (CHAIN.id === 56 ? "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" : "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd")) as `0x${string}`;
