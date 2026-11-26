import { useEffect, useRef, useState } from "react";
import { decodeEventLog, formatEther, parseEther, encodeAbiParameters, type Address, type Hex } from "viem";
import { useSession } from "./wallet";
import { pub } from "./useTap";
import { launcherAbi } from "./abi/launcher";
import { tapRouterAbi, tapRouterBytecode } from "./abi/tapRouter";
import { factoryAbi, factoryBytecode } from "./abi/factory";
import { houseVaultFactoryAbi, houseVaultFactoryBytecode, houseVoteBytecode, houseVoteAbi } from "./abi/house";
import { mineSalt, predictToken, portalAbi, tapConfigParams } from "./launch";
import { TopBar } from "./TopBar";
import { LauncherConfig } from "./flap/launcher/Component";
import launcherMessages from "./flap/launcher/i18n.json";
import { makeLauncherHost } from "./flap/host";
import {
  CHAIN, CHAINLINK_BNB_USD, EXPLORER, FACTORY, FAUCET, GUARDIAN, PORTAL, ROUTER, WBNB, X_VERIFIER,
} from "./config";

const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const fmt = (v?: bigint | null, d = 3) => (v == null ? "—" : Number(formatEther(v)).toFixed(d));

function useFactoryStatus(factory: Address | "") {
  const [state, setState] = useState<{ enabled: boolean | null; fee: bigint | null; deployed: boolean | null }>({
    enabled: null, fee: null, deployed: null,
  });
  useEffect(() => {
    let live = true;
    const run = async () => {
      try {
        const fee = await pub.readContract({ address: PORTAL, abi: portalAbi, functionName: "SALT_LOCK_FEE" });
        if (!factory) return live && setState({ enabled: null, fee, deployed: null });
        const code = await pub.getCode({ address: factory });
        const [enabled] = await pub.readContract({
          address: PORTAL, abi: portalAbi, functionName: "launcherFactoryMultiplier", args: [factory],
        });
        if (live) setState({ enabled, fee, deployed: !!code && code !== "0x" });
      } catch {
        /* keep last state */
      }
    };
    run();
    const id = setInterval(run, 8000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [factory]);
  return state;
}

// ─────────────────────────────────────────────────────────────────────────────
// Home: live rounds
// ─────────────────────────────────────────────────────────────────────────────

type RoundCard = {
  address: Address; name: string; symbol: string; status: bigint; progressBps: bigint;
  raised: bigint; targetRaise: bigint; tappers: bigint; tapCount: bigint;
};

/** The token list: every round on the factory, newest first, with a filter for launched / live. */
export function RoundsPage() {
  const [tab, setTab] = useState<"launched" | "live" | "all">("launched");
  return (
    <div className="page">
      <TopBar />
      <section className="rounds-page">
        <div className="rounds-tabs">
          {(["launched", "live", "all"] as const).map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {t === "launched" ? "Launched" : t === "live" ? "Live rounds" : "All"}
            </button>
          ))}
        </div>
        <Rounds filter={tab} title={tab === "launched" ? "Launched tokens" : tab === "live" ? "Live rounds" : "All tokens"} />
      </section>
    </div>
  );
}

export function Rounds({ filter = "all", title = "On air" }: { filter?: "launched" | "live" | "all"; title?: string }) {
  const [all, setRounds] = useState<RoundCard[] | null>(null);
  const rounds = all && all.filter((r) => filter === "all" || (filter === "live" ? r.status === 0n : r.status === 1n));
  useEffect(() => {
    if (!FACTORY) return setRounds([]);
    let live = true;
    const run = async () => {
      try {
        const n = await pub.readContract({ address: FACTORY as Address, abi: factoryAbi, functionName: "launcherCount" });
        const from = n > 200n ? n - 200n : 0n;
        const idx = Array.from({ length: Number(n - from) }, (_, i) => from + BigInt(i)).reverse();
        const addrs = (await pub.multicall({
          contracts: idx.map((i) => ({ address: FACTORY as Address, abi: factoryAbi, functionName: "launchers", args: [i] })),
          allowFailure: false,
        })) as Address[];
        const fields = ["name", "symbol", "status", "progressBps", "raised", "targetRaise", "tappers", "tapCount"] as const;
        const res = await pub.multicall({
          contracts: addrs.flatMap((address) => fields.map((functionName) => ({ address, abi: launcherAbi, functionName }) as any)),
          allowFailure: true,
        });
        const cards = addrs.map((address, i) => {
          const o: any = { address };
          fields.forEach((f, j) => (o[f] = res[i * fields.length + j].result));
          return o as RoundCard;
        });
        if (live) setRounds(cards);
      } catch {
        if (live) setRounds((r) => r ?? []);
      }
    };
    run();
    const id = setInterval(run, 5000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  return (
    <section className="rounds">
      <div className="rounds-head">
        <h2 className="tab">{title}</h2>
        <a className="primary" href="/?view=create">+ Launch a token</a>
      </div>
      {rounds === null ? (
        <p className="muted">Loading rounds…</p>
      ) : rounds.length === 0 ? (
        <div className="panel empty">
          <p>{filter === "launched" ? "No tokens have launched yet. Rounds launch when they hit their target." : filter === "live" ? "No live rounds right now." : "No rounds yet. Be the first to launch one."}</p>
          {!FACTORY && <p className="muted small">The factory isn't configured on this site yet.</p>}
        </div>
      ) : (
        <div className="cards">
          {rounds.map((r) => (
            <a key={r.address} className="card" href={`/?l=${r.address}`}>
              <div className="card-top">
                <b>${r.symbol}</b>
                <span className={`pill ${r.status === 0n ? "live" : r.status === 1n ? "on" : ""}`}>
                  {r.status === 0n ? "LIVE" : r.status === 1n ? "LAUNCHED" : "CLOSED"}
                </span>
              </div>
              <span className="muted">{r.name}</span>
              <div className="bar"><div style={{ width: `${Number(r.progressBps ?? 0n) / 100}%` }} /></div>
              <span className="mono small">
                {fmt(r.raised, 2)} / {fmt(r.targetRaise, 2)} BNB · {String(r.tappers ?? 0n)} tappers · {String(r.tapCount ?? 0n)} taps
              </span>
            </a>
          ))}
        </div>
      )}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Create a round
// ─────────────────────────────────────────────────────────────────────────────

export function CreatePage() {
  const s = useSession();
  const status = useFactoryStatus(FACTORY);
  const navigate = (path: string) => {
    window.history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  const host = makeLauncherHost(s, undefined, navigate);
  return (
    <div className="page">
      <TopBar />
      <FactoryBanner status={status} />
      <div className="flap-ui">
        <LauncherConfig
          context={{ identity: { chainId: CHAIN.id, factoryAddress: (FACTORY || "0x0000000000000000000000000000000000000000") as string }, locale: "en", previewOnly: !FACTORY }}
          messages={launcherMessages.en}
          host={host}
        />
      </div>
      <p className="muted small">
        This is the same Launcher UI Flap shows for Tap Fun Live at flap.sh/create/launcher. Need testnet BNB?{" "}
        <a href={FAUCET} target="_blank">BNB Chain faucet</a>.
      </p>
    </div>
  );
}

function FactoryBanner({ status }: { status: ReturnType<typeof useFactoryStatus> }) {
  if (!FACTORY)
    return (
      <div className="panel notice">
        <b>No factory configured.</b> Deploy the Tap Fun factory first on the <a href="/?view=deploy">setup page</a>.
      </div>
    );
  if (status.deployed === false)
    return <div className="panel notice"><b>Factory {short(FACTORY)} isn't deployed on {CHAIN.name}.</b></div>;
  if (status.enabled === false && CHAIN.testnet)
    return (
      <div className="panel ok">
        <b>Ready on testnet ✓</b> Factory <code>{short(FACTORY)}</code> isn't flagged as enabled on the Flap Portal yet, but the
        testnet Portal doesn't require it, so you can launch now.
      </div>
    );
  if (status.enabled === false)
    return (
      <div className="panel notice">
        <b>Waiting for Flap.</b> Factory <code>{FACTORY}</code> is deployed but not yet enabled on the Flap Portal. Send the
        address to the Flap team to open it. This page unlocks by itself once they do.
      </div>
    );
  if (status.enabled === true)
    return <div className="panel ok"><b>Factory enabled on Flap ✓</b> <code>{short(FACTORY)}</code></div>;
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Setup: deploy the factory from your wallet
// ─────────────────────────────────────────────────────────────────────────────

export function DeployPage() {
  const s = useSession();
  const [usd, setUsd] = useState("");
  const [priceSrc, setPriceSrc] = useState<string>("fetching…");
  const [advanced, setAdvanced] = useState(false);
  // Fetch the live BNB price so nobody has to type it. Binance first, CoinGecko as a backup.
  useEffect(() => {
    let live = true;
    (async () => {
      const sources: [string, () => Promise<number>][] = [
        ["Binance", async () => Number((await (await fetch("https://api.binance.com/api/v3/ticker/price?symbol=BNBUSDT")).json()).price)],
        ["CoinGecko", async () => Number((await (await fetch("https://api.coingecko.com/api/v3/simple/price?ids=binancecoin&vs_currencies=usd")).json()).binancecoin.usd)],
      ];
      for (const [name, get] of sources) {
        try {
          const p = await get();
          if (p > 1 && live) {
            setUsd(String(Math.round(p)));
            setPriceSrc(`live from ${name}`);
            return;
          }
        } catch {}
      }
      if (live) {
        setUsd("600");
        setPriceSrc("couldn't fetch a live price, using $600");
        setAdvanced(true);
      }
    })();
    return () => { live = false; };
  }, []);
  const [step, setStep] = useState<"idle" | "signing" | "confirming" | "done" | "error">("idle");
  const [addr, setAddr] = useState<Address | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const status = useFactoryStatus((addr ?? FACTORY) as Address | "");

  async function deploy() {
    if (!s.ownerClient || !s.owner) return s.login();
    setMsg(null);
    try {
      setStep("signing");
      await s.ensureOwnerChain();
      const hash = await s.ownerClient.deployContract({
        abi: factoryAbi,
        bytecode: factoryBytecode,
        account: s.owner,
        chain: CHAIN,
        args: [PORTAL, GUARDIAN, CHAINLINK_BNB_USD, parseEther(String(Math.round(Number(usd) || 600))), 3600n, X_VERIFIER],
      } as any);
      setStep("confirming");
      const r = await pub.waitForTransactionReceipt({ hash });
      if (!r.contractAddress) throw new Error("No contract address in receipt");
      setAddr(r.contractAddress);
      try { localStorage.setItem("tapfun-factory", r.contractAddress); } catch {}
      // Second confirmation: the site router for post-launch B/S (0.5% to referrers or creators).
      await deployRouter(r.contractAddress);
      // Third and fourth: the House Vault factory (tax share → House + buybacks) and the House Vote.
      await deployHouse(r.contractAddress);
      setStep("done");
    } catch (e: any) {
      setStep("error");
      setMsg((e?.shortMessage || e?.message || "Failed").split("\n")[0]);
    }
  }

  async function deployRouter(factory: Address) {
    setStep("confirming");
    setMsg("Factory deployed. Confirm the second transaction to deploy the post-launch router.");
    const hash = await s.ownerClient!.deployContract({
      abi: tapRouterAbi, bytecode: tapRouterBytecode, account: s.owner!, chain: CHAIN, args: [factory, ROUTER, WBNB],
    } as any);
    await pub.waitForTransactionReceipt({ hash });
    setMsg(null);
  }
  async function deployHouse(factory: Address) {
    setStep("confirming");
    let vf = (await pub.readContract({ address: factory, abi: factoryAbi, functionName: "vaultFactory" })) as Address;
    if (/^0x0{40}$/i.test(vf)) {
      setMsg("Confirm the next transaction to deploy the House Vault factory.");
      const hash = await s.ownerClient!.deployContract({
        abi: houseVaultFactoryAbi, bytecode: houseVaultFactoryBytecode, account: s.owner!, chain: CHAIN,
        args: [factory, ROUTER, WBNB, PORTAL, GUARDIAN],
      } as any);
      const r = await pub.waitForTransactionReceipt({ hash });
      vf = r.contractAddress as Address;
    }
    const vote = (await pub.readContract({ address: vf, abi: houseVaultFactoryAbi, functionName: "vote" })) as Address;
    if (/^0x0{40}$/i.test(vote)) {
      setMsg("Last one: confirm the transaction to deploy the House Vote.");
      const hash = await s.ownerClient!.deployContract({
        abi: houseVoteAbi, bytecode: houseVoteBytecode, account: s.owner!, chain: CHAIN, args: [vf],
      } as any);
      await pub.waitForTransactionReceipt({ hash });
    }
    setMsg(null);
    setHouseTick((t) => t + 1);
  }
  const [houseTick, setHouseTick] = useState(0);
  const [house, setHouse] = useState<{ vault: Address; vote: Address } | null>(null);
  useEffect(() => {
    const f = (addr ?? FACTORY) as Address | "";
    if (!f) return;
    (async () => {
      try {
        const vault = (await pub.readContract({ address: f, abi: factoryAbi, functionName: "vaultFactory" })) as Address;
        const vote = /^0x0{40}$/i.test(vault) ? vault : ((await pub.readContract({ address: vault, abi: houseVaultFactoryAbi, functionName: "vote" })) as Address);
        setHouse({ vault, vote });
      } catch {
        setHouse(null);
      }
    })();
  }, [addr, step, houseTick]);
  const [routerAddr, setRouterAddr] = useState<Address | null>(null);
  useEffect(() => {
    const f = (addr ?? FACTORY) as Address | "";
    if (!f) return;
    pub.readContract({ address: f, abi: factoryAbi, functionName: "tapRouter" }).then((a) => setRouterAddr(a as Address)).catch(() => setRouterAddr(null));
  }, [addr, step]);

  const shown = addr ?? (FACTORY || null);
  return (
    <div className="page">
      <TopBar />
      <section className="hero">
        <div className="title">
          <span className="eyebrow">SETUP</span>
          <h1 className="h1-sm">Deploy the factory</h1>
          <p>One-time setup. Deploys the Tap Fun Live launcher factory to {CHAIN.name} from your connected wallet.</p>
        </div>
      </section>

      <section className="panel">
        <h2>Constructor</h2>
        <dl>
          <dt>Portal</dt><dd>{PORTAL}</dd>
          <dt>Guardian (Flap)</dt><dd>{GUARDIAN}</dd>
          <dt>X Verifier (Flap)</dt><dd>{X_VERIFIER}</dd>
          <dt>BNB price</dt>
          <dd>
            {CHAINLINK_BNB_USD === "0x0000000000000000000000000000000000000000"
              ? <>${usd || "…"} · {priceSrc}</>
              : <>Chainlink BNB/USD, live on every tap (backup ${usd || "…"})</>}
          </dd>
        </dl>
        <p className="muted small">
          Sets what $100 and $20 are in BNB.
          {CHAINLINK_BNB_USD === "0x0000000000000000000000000000000000000000" && " Testnet has no live on-chain BNB price, so this is fixed when the factory is deployed."}
          {" "}<a href="#" onClick={(e) => { e.preventDefault(); setAdvanced((a) => !a); }}>{advanced ? "Hide advanced" : "Advanced"}</a>
        </p>
        {advanced && (
          <div className="row" style={{ marginTop: 10 }}>
            <label className="inline">Override BNB price (USD)
              <input value={usd} onChange={(e) => setUsd(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" style={{ maxWidth: 140 }} />
            </label>
          </div>
        )}
        <div className="row" style={{ marginTop: 14 }}>
          <button className="primary big" onClick={deploy} disabled={step === "signing" || step === "confirming" || !usd}>
            {!s.owner ? "Connect wallet" : step === "signing" ? "Confirm in your wallet…" : step === "confirming" ? "Deploying…" : "Deploy factory"}
          </button>
        </div>
        {msg && <p className="warn">{msg}</p>}
      </section>

      {shown && (
        <section className="panel">
          <h2>Your factory</h2>
          <p><code>{shown}</code> · <a href={`${EXPLORER}/address/${shown}`} target="_blank">explorer</a></p>
          <p>
            Post-launch router:{" "}
            {routerAddr && routerAddr !== "0x0000000000000000000000000000000000000000" ? (
              <><code>{short(routerAddr)}</code> <b className="good">✓</b></>
            ) : routerAddr ? (
              <button className="primary" onClick={() => deployRouter(shown as Address).catch((e) => setMsg((e?.shortMessage || e?.message || "Failed").split("\n")[0]))}>Deploy router</button>
            ) : "checking…"}
          </p>
          <p>
            House Vault + Vote:{" "}
            {house && !/^0x0{40}$/i.test(house.vault) && !/^0x0{40}$/i.test(house.vote) ? (
              <>vault factory <code>{short(house.vault)}</code> · vote <code>{short(house.vote)}</code> <b className="good">✓</b></>
            ) : house ? (
              <button className="primary" onClick={() => deployHouse(shown as Address).catch((e) => setMsg((e?.shortMessage || e?.message || "Failed").split("\n")[0]))}>Deploy House Vault + Vote</button>
            ) : "checking…"}
          </p>
          <p>
            Flap status:{" "}
            {status.enabled === true ? <b className="good">enabled ✓ — you can launch rounds</b> : status.enabled === false ? (CHAIN.testnet ? <b className="good">not flagged by Flap yet — testnet launches still work</b> : <b>waiting for Flap to enable it</b>) : "checking…"}
          </p>
          <p className="muted">
            Send this address to the Flap team (Mr. David) and ask them to enable it on the Pool Launch Portal on BSC testnet.
            This browser remembers it, so <a href="/?view=create">Launch</a> works right away. For everyone else, set it as
            <code> VITE_FACTORY</code> and rebuild, or share links with <code>?factory={short(shown)}</code>.
          </p>
        </section>
      )}
    </div>
  );
}
