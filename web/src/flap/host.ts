import { decodeEventLog, encodeAbiParameters, type Address, type Hex } from "viem";
import { pub } from "../useTap";
import { factoryAbi } from "../abi/factory";
import { mineSalt, portalAbi } from "../launch";
import { CHAIN, FACTORY, PORTAL } from "../config";
import type { Session } from "../wallet";

type Submission = { status: "success" | "pending" | "reverted" | "unverified"; hash: string; launcherAddress?: string };

/** Find the new Launcher in a creation receipt. */
function launcherFrom(logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[]) {
  for (const log of logs) {
    if (log.address.toLowerCase() !== (FACTORY as string).toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: factoryAbi, data: log.data, topics: log.topics as any });
      if (ev.eventName === "TapLauncherCreated") return (ev.args as any).launcher as string;
    } catch {}
  }
  return undefined;
}

async function receiptOf(hash: Hex): Promise<Submission> {
  try {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (r.status !== "success") return { status: "reverted", hash };
    return { status: "success", hash, launcherAddress: launcherFrom(r.logs as any) };
  } catch {
    return { status: "pending", hash };
  }
}

/**
 * The Flap Launcher host contract, implemented by tapfun.live, so the same `LauncherConfig` component that runs on
 * flap.sh runs here: the owner (MetaMask) wallet signs, the Portal call is the same `newLauncher(factory, data)`.
 */
export function makeLauncherHost(s: Session, onSalt?: (tries: number) => void, navigate?: (path: string) => void) {
  return {
    wallet: {
      account: s.owner ?? null,
      chainId: CHAIN.id,
      connect: () => void s.login(),
      switchChain: () => s.ensureOwnerChain(),
    },
    async quote() {
      const fee = await pub.readContract({ address: PORTAL, abi: portalAbi, functionName: "SALT_LOCK_FEE" });
      return fee.toString();
    },
    encode(parameters: readonly any[], values: readonly unknown[]) {
      return encodeAbiParameters(parameters as any, values as any);
    },
    findSalt() {
      return mineSalt(onSalt);
    },
    async submit(input: { kind: "create"; configuration: string; valueWei: string } | { kind: "action" }) {
      if (input.kind !== "create") throw new Error("invalidTransaction");
      if (!s.ownerClient || !s.owner) throw new Error("connectWallet");
      await s.ensureOwnerChain();
      let request: any;
      try {
        ({ request } = await pub.simulateContract({
          account: s.owner, address: PORTAL, abi: portalAbi, functionName: "newLauncher",
          args: [FACTORY as Address, input.configuration as Hex], value: BigInt(input.valueWei),
        }));
      } catch {
        throw new Error("simulationFailed");
      }
      let hash: Hex;
      try {
        hash = await s.ownerClient.writeContract({ ...request, account: s.owner, chain: CHAIN });
      } catch {
        throw new Error("walletRejected");
      }
      return receiptOf(hash);
    },
    checkReceipt(hash: string) {
      return receiptOf(hash as Hex);
    },
    openLauncher(address: string) {
      navigate?.(`/?l=${address}`);
    },
    redirect(path: string) {
      if (!path.startsWith("/")) return false;
      navigate?.(path);
      return true;
    },
  };
}
