import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

/**
 * Provably fair stream, byte for byte the same as the casino backend's fair.ts:
 * HMAC-SHA256(serverSeed, `${clientSeed}:${nonce}:${cursor}`), each 4 bytes -> one float in [0, 1).
 * In practice mode the seeds live in this browser; in live mode the server holds the server seed and shows its hash.
 */
export function floats(serverSeed: string, clientSeed: string, nonce: number): () => number {
  let cursor = 0, buf: Uint8Array | null = null, pos = 0;
  const key = utf8ToBytes(serverSeed);
  return () => {
    if (!buf || pos >= 32) {
      buf = hmac(sha256, key, utf8ToBytes(`${clientSeed}:${nonce}:${cursor++}`));
      pos = 0;
    }
    let f = 0;
    for (let k = 0; k < 4; k++) f += buf[pos + k]! / Math.pow(256, k + 1);
    pos += 4;
    return f;
  };
}
export const hashSeed = (s: string) => bytesToHex(sha256(utf8ToBytes(s)));
const rnd = (n: number) => bytesToHex(crypto.getRandomValues(new Uint8Array(n)));

type Seeds = { server: string; client: string; nonce: number; prevServer?: string; prevClient?: string; prevNonce?: number };
const KEY = "tapfun-house-seeds";
function load(): Seeds {
  try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s?.server) return s; } catch {}
  return { server: rnd(32), client: rnd(8), nonce: 0 };
}
let seeds = typeof localStorage === "undefined" ? { server: "x", client: "y", nonce: 0 } : load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(seeds)); } catch {} };

/** The next round's random stream (one nonce per round, as on the server). */
export function nextRound(): { rand: () => number; nonce: number } {
  const nonce = seeds.nonce++;
  save();
  return { rand: floats(seeds.server, seeds.client, nonce), nonce };
}
export function seedInfo() {
  return { serverHash: hashSeed(seeds.server), client: seeds.client, nonce: seeds.nonce, prevServer: seeds.prevServer, prevClient: seeds.prevClient, prevNonce: seeds.prevNonce };
}
/** Reveal the current server seed (so every past round can be checked) and start a new pair. */
export function rotateSeeds(client?: string) {
  seeds = { server: rnd(32), client: client || rnd(8), nonce: 0, prevServer: seeds.server, prevClient: seeds.client, prevNonce: seeds.nonce };
  save();
}
