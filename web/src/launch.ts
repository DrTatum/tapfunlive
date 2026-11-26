import { concat, getContractAddress, keccak256, toHex, encodeAbiParameters, type Hex } from "viem";
import { PORTAL, TOKEN_IMPL } from "./config";

/** EIP-1167 minimal-proxy init code the Portal clones every tax token from (OpenZeppelin Clones layout). */
const INIT_HASH = keccak256(
  concat(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", TOKEN_IMPL, "0x5af43d82803e903d91602b57fd5bf3"]),
);

export function predictToken(salt: Hex) {
  return getContractAddress({ opcode: "CREATE2", from: PORTAL, salt, bytecodeHash: INIT_HASH });
}

/**
 * Find a salt whose token address ends in 7777 (the Portal rejects anything else). About 65k hashes on
 * average; runs in small batches so the page stays responsive.
 */
export async function mineSalt(onProgress?: (tries: number) => void, signal?: { cancelled: boolean }): Promise<Hex> {
  const seed = toHex(crypto.getRandomValues(new Uint8Array(32)));
  let i = 0;
  for (;;) {
    for (let k = 0; k < 3000; k++, i++) {
      const salt = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [seed, BigInt(i)]));
      if (predictToken(salt).toLowerCase().endsWith("7777")) return salt;
    }
    onProgress?.(i);
    if (signal?.cancelled) throw new Error("cancelled");
    await new Promise((r) => setTimeout(r, 0));
  }
}

export const portalAbi = [
  { type: "function", name: "SALT_LOCK_FEE", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function", name: "newLauncher", stateMutability: "payable",
    inputs: [{ name: "launcherFactory", type: "address" }, { name: "data", type: "bytes" }],
    outputs: [{ name: "launcher", type: "address" }],
  },
  {
    type: "function", name: "launcherFactoryMultiplier", stateMutability: "view",
    inputs: [{ name: "factory", type: "address" }],
    outputs: [{ name: "enabled", type: "bool" }, { name: "multiplierBps", type: "uint16" }],
  },
] as const;

export const tapConfigParams = [
  {
    type: "tuple",
    components: [
      { name: "name", type: "string" },
      { name: "symbol", type: "string" },
      { name: "meta", type: "string" },
      { name: "salt", type: "bytes32" },
      { name: "targetRaise", type: "uint256" },
      { name: "saleDuration", type: "uint256" },
      { name: "tapsPerSecond", type: "uint8" },
      { name: "maxWalletUsd", type: "uint256" },
      { name: "requireX", type: "bool" },
      { name: "tgeBps", type: "uint16" },
      { name: "vestDuration", type: "uint32" },
      { name: "creatorFeeBps", type: "uint16" },
    ],
  },
] as const;
