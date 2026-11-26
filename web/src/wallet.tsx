import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { PrivyProvider, usePrivy, useWallets } from "@privy-io/react-auth";
import { createWalletClient, custom, getAddress, http, keccak256, toHex, type WalletClient, type EIP1193Provider, type Hex } from "viem";
import { privateKeyToAccount, nonceManager } from "viem/accounts";

/** Wallets return lower-case or mixed-case addresses; viem wants a valid checksum. */
const norm = (a?: string | null) => (a ? (getAddress(a.toLowerCase()) as `0x${string}`) : null);
import { CHAIN, PRIVY_APP_ID, RPC_URL } from "./config";

/** One shape for both login paths: Privy (X login + embedded wallet) or a browser wallet fallback. */
export type Session = {
  ready: boolean;
  address: `0x${string}` | null;
  xHandle: string | null;
  xSubject: string | null;
  avatar: string | null;
  client: WalletClient | null;
  login(): void;
  logout(): void;
  /** Make sure the wallet is on BSC testnet before a transaction (switches, adding the network if needed). */
  ensureChain(): Promise<void>;
  mode: "privy" | "injected";
  /**
   * The wallet the person connected. With a browser wallet, `address`/`client` are the tap wallet: a key derived
   * from one signature by this wallet, kept in the browser, that signs taps locally with no popups. The owner
   * funds it, launches rounds and deploys. With Privy the embedded wallet is both.
   */
  owner: `0x${string}` | null;
  ownerClient: WalletClient | null;
  ensureOwnerChain(): Promise<void>;
  tapWallet: boolean;
};

/** Signed once by the owner; the hash of the signature is the tap wallet key, so the same wallet comes back on any device. */
export const TAP_WALLET_MESSAGE =
  "Tap Fun Live: create my tap wallet\n\nSigning this makes a wallet in this browser that signs B and S taps without popups. " +
  "Only sign it on tapfun.live. It costs nothing and sends no transaction.\n\nVersion: 1";
const keySlot = (owner: string) => `tapfun-tapkey:${CHAIN.id}:${owner.toLowerCase()}`;
const loadKey = (owner: string | null) => {
  if (!owner) return null;
  try {
    const k = localStorage.getItem(keySlot(owner));
    return k && /^0x[0-9a-f]{64}$/i.test(k) ? (k as Hex) : null;
  } catch {
    return null;
  }
};

const WRONG_NET = `Switch your wallet to ${CHAIN.name} and try again.`;

const Ctx = createContext<Session | null>(null);
export const useSession = () => useContext(Ctx)!;

function PrivySession({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { wallets } = useWallets();
  const wallet = wallets.find((w) => w.walletClientType === "privy") ?? wallets[0];
  const [client, setClient] = useState<WalletClient | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      if (!wallet) return setClient(null);
      await wallet.switchChain(CHAIN.id).catch(() => {});
      const provider = (await wallet.getEthereumProvider()) as EIP1193Provider;
      if (live) {
        setClient(createWalletClient({ account: norm(wallet.address)!, chain: CHAIN, transport: custom(provider) }));
      }
    })();
    return () => {
      live = false;
    };
  }, [wallet?.address]);

  const tw = user?.twitter;
  const value: Session = {
    ready,
    address: authenticated && wallet ? norm(wallet.address) : null,
    xHandle: tw?.username ?? null,
    xSubject: tw?.subject ?? null,
    avatar: tw?.profilePictureUrl?.replace("_normal", "") ?? null,
    client,
    login,
    logout,
    owner: authenticated && wallet ? norm(wallet.address) : null,
    ownerClient: client,
    tapWallet: false,
    async ensureOwnerChain() {
      return value.ensureChain();
    },
    async ensureChain() {
      if (!wallet) return;
      const current = Number(String(wallet.chainId).split(":").pop());
      if (current === CHAIN.id) return;
      await wallet.switchChain(CHAIN.id);
      const provider = (await wallet.getEthereumProvider()) as EIP1193Provider;
      const id = parseInt((await provider.request({ method: "eth_chainId" })) as string, 16);
      if (id !== CHAIN.id) throw new Error(WRONG_NET);
    },
    mode: "privy",
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Switch the browser wallet to BSC testnet, adding the network first if the wallet doesn't know it. */
export async function switchToChain(eth: EIP1193Provider) {
  const chainId = `0x${CHAIN.id.toString(16)}` as `0x${string}`;
  const doSwitch = () => eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  try {
    await doSwitch();
  } catch (e: any) {
    const unknown = e?.code === 4902 || e?.data?.originalError?.code === 4902 || /unrecognized|not added|unknown chain|not been added/i.test(e?.message ?? "");
    if (!unknown) throw e;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId,
        chainName: CHAIN.name,
        nativeCurrency: CHAIN.nativeCurrency,
        rpcUrls: [RPC_URL],
        blockExplorerUrls: CHAIN.blockExplorers ? [CHAIN.blockExplorers.default.url] : [],
      }],
    } as any);
    // Some wallets add the network without switching to it.
    await doSwitch().catch(() => {});
  }
}

function InjectedSession({ children }: { children: ReactNode }) {
  const eth = (window as unknown as { ethereum?: EIP1193Provider }).ethereum;
  const [owner, setOwner] = useState<`0x${string}` | null>(null);
  const [key, setKey] = useState<Hex | null>(null);
  useEffect(() => {
    if (!eth) return;
    const pick = (a: any) => {
      const o = norm(a?.[0]);
      setOwner(o);
      setKey(loadKey(o));
    };
    eth.request({ method: "eth_accounts" }).then(pick).catch(() => {});
    (eth as any).on?.("accountsChanged", pick);
    return () => (eth as any).removeListener?.("accountsChanged", pick);
  }, [eth]);
  const ownerClient = useMemo(
    () => (eth && owner ? createWalletClient({ account: owner, chain: CHAIN, transport: custom(eth) }) : null),
    [eth, owner],
  );
  // The tap wallet signs locally and sends straight to the RPC: no wallet popup, no network switching.
  // nonceManager: taps, referrals, claims and withdrawals can all be in flight at once without nonce clashes.
  const tap = useMemo(() => (key ? privateKeyToAccount(key, { nonceManager }) : null), [key]);
  const client = useMemo(
    () => (tap ? createWalletClient({ account: tap, chain: CHAIN, transport: http(RPC_URL) }) : null),
    [tap],
  );
  const ensureOwnerChain = async () => {
    if (!eth) return;
    const current = parseInt((await eth.request({ method: "eth_chainId" })) as string, 16);
    if (current === CHAIN.id) return;
    await switchToChain(eth);
    const after = parseInt((await eth.request({ method: "eth_chainId" })) as string, 16);
    if (after !== CHAIN.id) throw new Error(WRONG_NET);
  };
  const value: Session = {
    ready: true,
    address: tap ? tap.address : null,
    xHandle: null,
    xSubject: null,
    avatar: null,
    client,
    mode: "injected",
    owner,
    ownerClient,
    tapWallet: true,
    ensureOwnerChain,
    async ensureChain() {},
    async login() {
      if (!eth) return alert("Install a wallet, or set VITE_PRIVY_APP_ID for X login.");
      const [a] = (await eth.request({ method: "eth_requestAccounts" })) as `0x${string}`[];
      const o = norm(a)!;
      await switchToChain(eth).catch(() => {});
      setOwner(o);
      let k = loadKey(o);
      if (!k) {
        // One signature, once per browser. Wallets sign deterministically, so the same owner gets the same tap wallet.
        const sig = (await eth.request({ method: "personal_sign", params: [toHex(TAP_WALLET_MESSAGE), o] } as any)) as Hex;
        k = keccak256(sig);
        try { localStorage.setItem(keySlot(o), k); } catch {}
      }
      setKey(k);
    },
    logout() {
      setOwner(null);
      setKey(null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  if (!PRIVY_APP_ID) return <InjectedSession>{children}</InjectedSession>;
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["twitter", "wallet"],
        appearance: { theme: "dark", accentColor: "#FF3B1F", walletChainType: "ethereum-only" },
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" },
          // Taps are tiny, capped and frequent: sign without a modal so B and S feel instant.
          showWalletUIs: false,
        },
        defaultChain: CHAIN,
        supportedChains: [CHAIN],
      }}
    >
      <PrivySession>{children}</PrivySession>
    </PrivyProvider>
  );
}
