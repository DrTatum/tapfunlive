import { useRef, useState, type CSSProperties, type ReactNode } from "react";

/*
 * Tap Fun Live: Flap Launcher UI (launcher-config-preview/v1).
 *
 *   LauncherConfig  → /create/launcher   the round settings form, review and creation
 *   Launcher        → /launcher/{addr}   the round: progress, B / S taps, claim and refund
 *
 * One file, React only, inline styles, so the same component runs on flap.sh (Flap's host) and on
 * tapfun.live (the site's own host shim).
 */

type Messages = Record<string, string>;
type Identity = Readonly<{ chainId: number; factoryAddress: string }>;
type Wallet = Readonly<{
  account: string | null;
  chainId: number | null;
  pendingHash?: string | null;
  connect(): void;
  switchChain(): Promise<void>;
}>;
type Action = "tapBuy" | "tapSell" | "claim" | "refund";
type Submission = { status: "success" | "pending" | "reverted" | "unverified"; hash: string; launcherAddress?: string };
type AbiParameter = { name: string; type: string; components?: readonly AbiParameter[] };
type Host = Readonly<{
  wallet?: Wallet;
  quote?(): Promise<string | null>;
  encode?(parameters: readonly AbiParameter[], values: readonly unknown[]): string;
  findSalt?(): Promise<string>;
  submit?(input: { kind: "create"; configuration: string; valueWei: string }
    | { kind: "action"; action: Action; valueWei?: string }): Promise<Submission>;
  checkReceipt?(hash: string): Promise<Submission>;
  refresh?(): void;
  redirect?(path: string): boolean;
  openLauncher?(address: string): void;
}>;

type ConfigProps = { context: Readonly<{ identity: Identity; locale: string; previewOnly?: boolean }>; messages: Messages; host?: Host };
type Snapshot = Readonly<{
  raised?: string | null; targetRaise?: string | null; sold?: string | null; launched?: boolean | null;
  launchedToken?: string | null; expectedToken?: string | null; saleDeadline?: string | null;
  tappers?: string | null; tapCount?: string | null; maxBuyBnb?: string | null; maxSellBnb?: string | null;
  cancelled?: boolean | null; creator?: string | null;
  balance?: string | null; claimable?: string | null; refundable?: string | null;
}>;
type DetailProps = {
  context: Readonly<{ identity: Identity; locale: string; launcherAddress: string | null; snapshot: Snapshot | null }>;
  messages: Messages;
  host?: Host;
};

// ─── look: the Flap template card, in Tap Fun Live's two key colours ─────────

const ink = "#1c1630";
const night = "#241b3d";
const paper = "#f7f4fd";
const soft = "#5f5878";
const rule = "#d9d2ea";
const blue = "#2f9be8";
const red = "#e8456b";

const shell: CSSProperties = {
  color: ink, background: paper, border: "1px solid #b9aed6", borderRadius: 18, overflow: "hidden",
  fontFamily: '"DM Sans", "Inter", "PingFang SC", system-ui, sans-serif', lineHeight: 1.5, colorScheme: "light",
  accentColor: night,
};
const inset = "clamp(16px, 5vw, 34px)";
const heading: CSSProperties = {
  color: "#f6f2ff", padding: inset, background: night, borderBlockStart: `5px solid ${blue}`,
  boxShadow: `inset 0 -5px 0 ${red}`, display: "flex", justifyContent: "space-between", alignItems: "flex-start",
  gap: 16, flexWrap: "wrap",
};
const body: CSSProperties = { padding: inset, display: "grid", gap: 24 };
const fields: CSSProperties = { display: "grid", gap: 14, minWidth: 0 };
const columns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))", gap: 14 };
const input: CSSProperties = {
  appearance: "none", boxSizing: "border-box", minWidth: 0, width: "100%", minHeight: 44, border: "1px solid #a99fc6",
  borderRadius: 7, padding: "9px 11px", color: ink, background: "#ffffff", font: "inherit", fontSize: 16, outlineOffset: 3,
};
const valueText: CSSProperties = {
  fontFamily: '"IBM Plex Mono", "JetBrains Mono", monospace', fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere", margin: "3px 0 0",
};
const muted: CSSProperties = { margin: 0, color: soft, fontSize: 13 };
const notice: CSSProperties = { margin: 0, color: "#9a1f3c", fontSize: 13 };
const aside: CSSProperties = {
  background: "#ece6f8", border: `1px solid ${rule}`, borderRadius: 12, padding: "clamp(15px, 3vw, 22px)", display: "grid", gap: 15,
};

function buttonStyle(disabled = false, kind: "main" | "ghost" | "buy" | "sell" = "main"): CSSProperties {
  const bg = kind === "buy" ? blue : kind === "sell" ? red : kind === "ghost" ? "transparent" : night;
  return {
    minHeight: 44, borderRadius: 8, padding: "8px 16px", border: kind === "ghost" ? `1px solid ${rule}` : 0, background: bg,
    color: kind === "ghost" ? ink : "#ffffff", font: "inherit", fontSize: 14, fontWeight: 700,
    opacity: disabled ? 0.5 : 1, cursor: disabled ? "default" : "pointer",
  };
}

// ─── shared helpers ──────────────────────────────────────────────────────────

const addressPattern = /^0x(?!0{40}$)[a-f0-9]{40}$/i;
const hashPattern = /^0x[a-f0-9]{64}$/i;
const unsigned = /^(0|[1-9][0-9]{0,77})$/;
const WAD = 10n ** 18n;

const tapConfigParameters: readonly AbiParameter[] = [
  { name: "config", type: "tuple", components: [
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
  ] },
];

const isHash = (v: unknown): v is string => typeof v === "string" && hashPattern.test(v);
const units = (v: string | null | undefined) => (typeof v === "string" && unsigned.test(v) ? BigInt(v) : null);

function bnb(v: bigint | null, fallback: string, digits = 4) {
  if (v === null) return fallback;
  const whole = v / WAD;
  const frac = (v % WAD).toString().padStart(18, "0").slice(0, digits).replace(/0+$/, "");
  return `${whole}${frac ? "." + frac : ""} BNB`;
}

/** "6.5" → wei, up to 18 decimals; null when not a plain positive decimal. */
function parseBnb(text: string) {
  const m = /^(0|[1-9][0-9]{0,6})(?:\.([0-9]{1,18}))?$/.exec(text.trim());
  return m ? BigInt(m[1]) * WAD + BigInt((m[2] ?? "").padEnd(18, "0")) : null;
}

function int(text: string, min: number, max: number) {
  if (!/^\d{1,6}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= min && n <= max ? n : null;
}

function short(a: string) {
  return a.slice(0, 6) + "…" + a.slice(-4);
}

function visibleReceipt(receipt: Submission | null, pendingHash: string | null | undefined) {
  if (isHash(pendingHash) && receipt?.hash !== pendingHash) return { status: "pending", hash: pendingHash } as Submission;
  return receipt;
}

function localizedError(cause: unknown, m: Messages, fallback: string) {
  if (!(cause instanceof Error)) return fallback;
  const known: Record<string, string> = {
    walletUnavailable: m.walletUnavailable, connectWallet: m.connectWallet, wrongChain: m.switchChain,
    walletRejected: m.walletRejected, walletBusy: m.walletBusy, simulationFailed: m.simulationFailed,
    creationFeeChanged: m.feeChanged, factoryUnavailable: m.factoryUnavailable, invalidTransaction: m.submitError,
    saltUnavailable: m.saltUnavailable, receiptUnavailable: m.receiptError,
  };
  return Object.hasOwn(known, cause.message) ? known[cause.message] : fallback;
}

function Status({ receipt, m }: { receipt: Submission | null; m: Messages }) {
  if (!receipt) return null;
  const label = { success: m.success, pending: m.pending, reverted: m.reverted, unverified: m.unverified }[receipt.status];
  return (
    <div role="status" style={{ ...muted, display: "grid", gap: 4 }}>
      <span>{label}</span>
      {isHash(receipt.hash) && <span style={valueText}>{receipt.hash}</span>}
    </div>
  );
}

function Header({ title, intro, badge }: { title: string; intro: string; badge: string }) {
  return (
    <header style={heading}>
      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
        <h2 style={{ margin: 0, fontSize: "clamp(25px, 5vw, 42px)", lineHeight: 1.12, letterSpacing: "-0.035em" }}>
          <span style={{ color: blue }}>B</span> · <span style={{ color: red }}>S</span> {title}
        </h2>
        <p style={{ margin: "9px 0 0", fontSize: 14, color: "#cfc6ea" }}>{intro}</p>
      </div>
      <span style={{ padding: "4px 10px", border: "1px solid #8d82b3", borderRadius: 20, fontSize: 12, whiteSpace: "nowrap" }}>{badge}</span>
    </header>
  );
}

function Field({ label, hint, bad, children }: { label: string; hint?: string; bad?: boolean; children: ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 5, minWidth: 0, alignContent: "start" }}>
      <span style={{ fontWeight: 700, fontSize: 14 }}>{label}</span>
      {children}
      {hint && <span style={bad ? notice : muted}>{hint}</span>}
    </label>
  );
}

function Divider({ children }: { children: ReactNode }) {
  return <h3 style={{ margin: 0, paddingBlockStart: 13, borderBlockStart: `1px solid ${rule}`, fontSize: 16 }}>{children}</h3>;
}

function Datum({ label, children }: { label: string; children: ReactNode }) {
  return <div style={{ minWidth: 0 }}><dt style={muted}>{label}</dt><dd style={valueText}>{children}</dd></div>;
}

// ─── creation ────────────────────────────────────────────────────────────────

const initialForm = { name: "", symbol: "", target: "6.5", hours: "72", rate: "8", walletUsd: "250", tge: "25", vestDays: "7", creatorPct: "25" };
type Form = typeof initialForm;

function readForm(f: Form) {
  const name = f.name.trim();
  const symbol = f.symbol.trim().toUpperCase();
  const target = parseBnb(f.target);
  const hours = int(f.hours, 1, 720);
  const rate = int(f.rate, 1, 8);
  const walletUsd = int(f.walletUsd, 0, 1_000_000);
  const tge = int(f.tge, 10, 100);
  const vest = int(f.vestDays, 0, 90);
  const creatorPct = int(f.creatorPct, 0, 50);
  const problems: string[] = [];
  if (!name || name.length > 64) problems.push("name");
  if (!/^[A-Z0-9]{1,16}$/.test(symbol)) problems.push("symbol");
  if (target === null || target < WAD / 100n) problems.push("target");
  if (hours === null) problems.push("hours");
  if (rate === null) problems.push("rate");
  if (walletUsd === null || (walletUsd !== 0 && walletUsd < 100)) problems.push("walletUsd");
  if (tge === null) problems.push("tge");
  if (vest === null || (tge !== null && tge < 100 && vest === 0)) problems.push("vestDays");
  if (creatorPct === null) problems.push("creatorPct");
  if (problems.length) return { problems, values: null };
  return {
    problems,
    values: {
      name, symbol, targetRaise: target!, saleDuration: BigInt(hours! * 3600), tapsPerSecond: rate!,
      maxWalletUsd: BigInt(walletUsd!) * WAD, tgeBps: tge! * 100, vestDuration: vest! * 86400, creatorFeeBps: creatorPct! * 100,
      hours: hours!, vestDays: vest!, tge: tge!, creatorPct: creatorPct!, walletUsdN: walletUsd!,
    },
  };
}

type Values = NonNullable<ReturnType<typeof readForm>["values"]>;

export function LauncherConfig({ context, messages: m, host }: ConfigProps) {
  const [form, setForm] = useState<Form>(initialForm);
  const [review, setReview] = useState<{ values: Values; fee: string | null } | null>(null);
  const [prepared, setPrepared] = useState<{ configuration: string; account: string; valueWei: string } | null>(null);
  const [result, setResult] = useState<{ account: string; receipt: Submission } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "review" | "salt" | "submit" | "check">("");
  const lock = useRef(false);

  const { problems, values } = readForm(form);
  const account = host?.wallet?.account ?? null;
  const wrongChain = !!host?.wallet && host.wallet.chainId !== context.identity.chainId;
  const canTransact = !context.previewOnly && !!host?.wallet && !!host?.quote && !!host?.findSalt && !!host?.encode && !!host?.submit;
  const receipt = visibleReceipt(result && account && result.account === account.toLowerCase() ? result.receipt : null, host?.wallet?.pendingHash);
  const waiting = receipt?.status === "pending" || receipt?.status === "unverified";
  const finished = receipt?.status === "success";
  const created = finished && typeof receipt?.launcherAddress === "string" && addressPattern.test(receipt.launcherAddress) ? receipt.launcherAddress : null;
  const sameWallet = !!account && prepared?.account === account.toLowerCase();
  const bad = (k: keyof Form) => form[k] !== "" && problems.includes(k);

  const update = (key: keyof Form, value: string) => {
    setForm((c) => ({ ...c, [key]: value }));
    setReview(null);
    setPrepared(null);
    setError(null);
  };

  async function run(kind: typeof busy, fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(kind);
    setError(null);
    try { await fn(); } finally { lock.current = false; setBusy(""); }
  }

  const showReview = () => run("review", async () => {
    if (!values) return;
    let fee: string | null = null;
    try { fee = canTransact ? (await host?.quote?.()) ?? null : null; } catch { fee = null; }
    if (canTransact && (fee === null || !unsigned.test(fee))) setError(m.feeUnavailable);
    setReview({ values, fee: fee !== null && unsigned.test(fee) ? fee : null });
  });

  const prepare = () => {
    if (!canTransact || !review || finished || waiting) return;
    if (!account) return host?.wallet?.connect();
    return run("salt", async () => {
      try {
        if (wrongChain) { await host?.wallet?.switchChain(); return; }
        const fee = await host?.quote?.();
        if (fee == null || !unsigned.test(fee)) { setError(m.feeUnavailable); return; }
        if (fee !== review.fee) { setReview({ ...review, fee }); setError(m.feeChanged); return; }
        const salt = await host?.findSalt?.();
        if (!isHash(salt)) { setError(m.prepareError); return; }
        const v = review.values;
        const configuration = host?.encode?.(tapConfigParameters, [{
          name: v.name, symbol: v.symbol, meta: "", salt, targetRaise: v.targetRaise, saleDuration: v.saleDuration,
          tapsPerSecond: v.tapsPerSecond, maxWalletUsd: v.maxWalletUsd, requireX: false, tgeBps: v.tgeBps,
          vestDuration: v.vestDuration, creatorFeeBps: v.creatorFeeBps,
        }]);
        if (!configuration) { setError(m.prepareError); return; }
        setPrepared({ configuration, account: account.toLowerCase(), valueWei: fee });
      } catch (cause) {
        setError(localizedError(cause, m, m.prepareError));
      }
    });
  };

  const confirm = () => {
    if (!canTransact || !prepared || !account || !sameWallet || wrongChain || finished || waiting) return;
    return run("submit", async () => {
      setResult(null);
      try {
        const r = await host?.submit?.({ kind: "create", configuration: prepared.configuration, valueWei: prepared.valueWei });
        if (r) setResult({ account: account.toLowerCase(), receipt: r });
      } catch (cause) {
        setError(localizedError(cause, m, m.submitError));
      } finally {
        setPrepared(null);
      }
    });
  };

  const check = () => {
    if (!account || !receipt || !isHash(receipt.hash)) return;
    return run("check", async () => {
      try {
        const r = await host?.checkReceipt?.(receipt.hash);
        if (r) setResult({ account: account.toLowerCase(), receipt: r });
      } catch (cause) {
        setError(localizedError(cause, m, m.receiptError));
      }
    });
  };

  const cp = values?.creatorPct ?? (int(form.creatorPct, 0, 50) ?? 25);
  const factory = context.identity.factoryAddress;
  const primary = !review
    ? { label: busy === "review" ? m.working : m.reviewCreation, onClick: showReview, disabled: !values || !!busy }
    : !canTransact
      ? null
      : !account
        ? { label: m.connectWallet, onClick: () => host?.wallet?.connect(), disabled: false }
        : wrongChain
          ? { label: m.switchChain, onClick: prepare, disabled: !!busy }
          : !sameWallet
            ? { label: busy === "salt" ? m.findingSalt : m.prepareCreation, onClick: prepare, disabled: !!busy || finished || waiting }
            : { label: busy === "submit" ? m.confirmInWallet : m.confirmCreation, onClick: confirm, disabled: !!busy || finished || waiting };

  return (
    <section style={shell} aria-label={m.createTitle}>
      <Header title={m.createTitle} intro={m.createIntro} badge={context.identity.chainId === 56 ? m.mainnet : m.testnet} />
      <div style={{ ...body, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", alignItems: "start" }}>
        <fieldset disabled={!!busy || waiting || finished} style={{ ...fields, border: 0, padding: 0, margin: 0 }}>
          <Divider>{m.tokenSection}</Divider>
          <div style={columns}>
            <Field label={m.name} hint={bad("name") ? m.nameHint : undefined} bad>
              <input value={form.name} maxLength={64} autoComplete="off" placeholder="Tap Fun Live" style={input} onChange={(e) => update("name", e.target.value)} />
            </Field>
            <Field label={m.symbol} hint={bad("symbol") ? m.symbolHint : undefined} bad>
              <input value={form.symbol} maxLength={16} autoComplete="off" placeholder="TAP" style={input} onChange={(e) => update("symbol", e.target.value.toUpperCase())} />
            </Field>
          </div>

          <Divider>{m.roundSection}</Divider>
          <div style={columns}>
            <Field label={m.target} hint={bad("target") ? m.targetBad : m.targetHint} bad={bad("target")}>
              <input value={form.target} inputMode="decimal" style={input} onChange={(e) => update("target", e.target.value)} />
            </Field>
            <Field label={m.hours} hint={bad("hours") ? m.hoursHint : undefined} bad>
              <input value={form.hours} inputMode="numeric" style={input} onChange={(e) => update("hours", e.target.value)} />
            </Field>
            <Field label={m.rate} hint={bad("rate") ? m.rateHint : undefined} bad>
              <input value={form.rate} inputMode="numeric" style={input} onChange={(e) => update("rate", e.target.value)} />
            </Field>
            <Field label={m.walletUsd} hint={bad("walletUsd") ? m.walletUsdHint : undefined} bad>
              <input value={form.walletUsd} inputMode="numeric" style={input} onChange={(e) => update("walletUsd", e.target.value)} />
            </Field>
          </div>

          <Divider>{m.claimSection}</Divider>
          <div style={columns}>
            <Field label={m.tge} hint={bad("tge") ? m.tgeHint : undefined} bad>
              <input value={form.tge} inputMode="numeric" style={input} onChange={(e) => update("tge", e.target.value)} />
            </Field>
            <Field label={m.vestDays} hint={bad("vestDays") ? m.vestHint : undefined} bad>
              <input value={form.vestDays} inputMode="numeric" style={input} onChange={(e) => update("vestDays", e.target.value)} />
            </Field>
            <Field label={m.creatorPct} hint={bad("creatorPct") ? m.creatorHint : undefined} bad>
              <input value={form.creatorPct} inputMode="numeric" style={input} onChange={(e) => update("creatorPct", e.target.value)} />
            </Field>
          </div>

          <details style={{ borderBlockStart: `1px solid ${rule}`, paddingBlockStart: 12 }}>
            <summary style={{ cursor: "pointer", fontSize: 14, fontWeight: 700 }}>{m.fixedSection}</summary>
            <ul style={{ ...muted, margin: "10px 0 0", paddingInlineStart: 18, display: "grid", gap: 4 }}>
              <li>{m.fixed1}</li>
              <li>{m.fixed2}</li>
              <li>{m.fixed3}</li>
              <li>{m.fixed4.replace("{c}", String(cp)).replace("{h}", String(60 - cp))}</li>
            </ul>
          </details>
        </fieldset>

        <aside style={aside}>
          <h3 style={{ margin: 0, fontSize: 17 }}>{review ? m.reviewTitle : m.summary}</h3>
          <dl style={{ margin: 0, display: "grid", gap: 13 }}>
            <Datum label={m.token}>{(values?.name || form.name.trim() || m.unknown) + (form.symbol.trim() ? ` ($${form.symbol.trim().toUpperCase()})` : "")}</Datum>
            <Datum label={m.target}>{values ? bnb(values.targetRaise, m.unknown) : m.unknown}</Datum>
            <Datum label={m.hours}>{values ? `${values.hours} h` : m.unknown}</Datum>
            <Datum label={m.claimSection}>{values ? m.claimSummary.replace("{t}", String(values.tge)).replace("{d}", String(values.vestDays)) : m.unknown}</Datum>
            <Datum label={m.creatorPct}>{values ? `${values.creatorPct}%` : m.unknown}</Datum>
            <Datum label={m.factory}><span title={factory}>{short(factory)}</span></Datum>
            {review && canTransact && <Datum label={m.creationFee}>{bnb(units(review.fee), m.unknown)}</Datum>}
            {sameWallet && account && <Datum label={m.walletAccount}>{short(account)}</Datum>}
          </dl>
          {!finished && !waiting && (
            <p role="status" style={{ margin: 0, paddingBlockStart: 12, borderBlockStart: `1px solid ${rule}`, fontSize: 13, fontWeight: 700 }}>
              {review ? (canTransact ? (sameWallet ? m.confirmReady : m.prepareHelp) : m.reviewOnly) : values ? m.draftReady : m.draftIncomplete}
            </p>
          )}
          {error && <p role="alert" style={notice}>{error}</p>}
          <Status receipt={receipt} m={m} />
          {created ? (
            <>
              <dl style={{ margin: 0 }}><Datum label={m.launcher}>{created}</Datum></dl>
              {host?.openLauncher && <button type="button" style={buttonStyle()} onClick={() => host?.openLauncher?.(created)}>{m.openLauncher}</button>}
            </>
          ) : (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {primary && <button type="button" style={buttonStyle(primary.disabled)} disabled={primary.disabled} onClick={primary.onClick}>{primary.label}</button>}
              {review && !waiting && !finished && (
                <button type="button" style={buttonStyle(!!busy, "ghost")} disabled={!!busy} onClick={() => { setReview(null); setPrepared(null); }}>{m.edit}</button>
              )}
              {waiting && host?.checkReceipt && <button type="button" style={buttonStyle(!!busy, "ghost")} disabled={!!busy} onClick={check}>{m.checkAgain}</button>}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

// ─── the round ───────────────────────────────────────────────────────────────

export function Launcher({ context, messages: m, host }: DetailProps) {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Submission | null>(null);
  const lock = useRef(false);
  const s = context.snapshot;
  const launcher = context.launcherAddress;

  if (!launcher || !s) {
    return (
      <section style={shell} aria-label={m.roundTitle}>
        <Header title={m.roundTitle} intro={m.roundIntro} badge={context.identity.chainId === 56 ? m.mainnet : m.testnet} />
        <div style={body}><p style={muted}>{launcher ? m.loading : m.noLauncher}</p></div>
      </section>
    );
  }

  const raised = units(s.raised), target = units(s.targetRaise);
  const pct = raised !== null && target ? Number((raised * 10000n) / target) / 100 : 0;
  const deadline = units(s.saleDeadline);
  const launched = s.launched === true;
  const cancelled = s.cancelled === true;
  const nowS = Math.floor(Date.now() / 1000);
  const ended = !launched && (cancelled || (deadline !== null && Number(deadline) <= nowS));
  const live = !launched && !ended;
  const maxBuy = units(s.maxBuyBnb);
  const bal = units(s.balance), claimable = units(s.claimable), refundable = units(s.refundable);
  const account = host?.wallet?.account ?? null;
  const wrongChain = !!host?.wallet && host.wallet.chainId !== context.identity.chainId;
  const canAct = !!host?.submit && !!host?.wallet;
  const token = s.launchedToken && addressPattern.test(s.launchedToken) ? s.launchedToken : s.expectedToken ?? null;
  const left = deadline !== null ? Math.max(0, Number(deadline) - nowS) : null;

  async function act(action: Action, valueWei?: string) {
    if (lock.current) return;
    if (!account) return host?.wallet?.connect();
    if (wrongChain) return host?.wallet?.switchChain();
    lock.current = true;
    setBusy(action);
    setError(null);
    try {
      const r = await host?.submit?.({ kind: "action", action, valueWei });
      if (r) setReceipt(r);
      host?.refresh?.();
    } catch (cause) {
      setError(localizedError(cause, m, m.submitError));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  const state = launched ? m.stateLaunched : cancelled ? m.stateCancelled : ended ? m.stateEnded : m.stateLive;

  return (
    <section style={shell} aria-label={m.roundTitle}>
      <Header title={m.roundTitle} intro={m.roundIntro} badge={state} />
      <div style={{ ...body, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", alignItems: "start" }}>
        <div style={{ display: "grid", gap: 18, minWidth: 0 }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, fontWeight: 700 }}>
              <span>{bnb(raised, "—")} / {bnb(target, "—", 2)}</span>
              <span>{launched ? "100%" : pct.toFixed(1) + "%"}</span>
            </div>
            <div style={{ height: 14, borderRadius: 7, background: "#e2dcf1", overflow: "hidden", marginBlockStart: 6, display: "flex" }}>
              <div style={{ width: `${launched ? 100 : Math.min(100, pct)}%`, background: `linear-gradient(90deg, ${blue}, ${red})` }} />
            </div>
            <p style={{ ...muted, marginBlockStart: 6 }}>
              {launched ? m.launchedNote : live && left !== null ? m.timeLeft.replace("{h}", String(Math.floor(left / 3600))).replace("{m}", String(Math.floor((left % 3600) / 60))) : state}
            </p>
          </div>

          <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 13 }}>
            <Datum label={m.tappers}>{s.tappers ?? "—"}</Datum>
            <Datum label={m.taps}>{s.tapCount ?? "—"}</Datum>
            <Datum label={m.maxBuy}>{bnb(maxBuy, "—")}</Datum>
            <Datum label={m.maxSell}>{bnb(units(s.maxSellBnb), "—")}</Datum>
            <Datum label={launched ? m.token : m.expectedToken}>{token ? short(token) : "—"}</Datum>
            <Datum label={m.creator}>{s.creator ? short(s.creator) : "—"}</Datum>
          </dl>

          {live && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <button type="button" style={{ ...buttonStyle(!canAct || !!busy || maxBuy === null, "buy"), minHeight: 72, fontSize: 20 }}
                  disabled={!canAct || !!busy || maxBuy === null} onClick={() => maxBuy !== null && act("tapBuy", maxBuy.toString())}>
                  {busy === "tapBuy" ? m.working : m.tapB}
                </button>
                <button type="button" style={{ ...buttonStyle(!canAct || !!busy || !bal, "sell"), minHeight: 72, fontSize: 20 }}
                  disabled={!canAct || !!busy || !bal} onClick={() => act("tapSell")}>
                  {busy === "tapSell" ? m.working : m.tapS}
                </button>
              </div>
              <p style={muted}>{m.tapHelp}</p>
              <p style={{ margin: 0, color: night, fontWeight: 700, fontSize: 14 }}>{m.openTapSite}</p>
            </div>
          )}
        </div>

        <aside style={aside}>
          <h3 style={{ margin: 0, fontSize: 17 }}>{m.yourPosition}</h3>
          {!account ? (
            <>
              <p style={muted}>{m.connectToSee}</p>
              {host?.wallet && <button type="button" style={buttonStyle()} onClick={() => host?.wallet?.connect()}>{m.connectWallet}</button>}
            </>
          ) : (
            <>
              <dl style={{ margin: 0, display: "grid", gap: 13 }}>
                <Datum label={m.holding}>{bal === null ? "—" : `${(Number(bal / 10n ** 12n) / 1e6).toLocaleString()} ${m.tokens}`}</Datum>
                {launched && <Datum label={m.claimable}>{claimable === null ? "—" : `${(Number(claimable / 10n ** 12n) / 1e6).toLocaleString()} ${m.tokens}`}</Datum>}
                {ended && <Datum label={m.refundable}>{bnb(refundable, "—")}</Datum>}
              </dl>
              {launched && (
                <button type="button" style={buttonStyle(!canAct || !!busy || !claimable)} disabled={!canAct || !!busy || !claimable} onClick={() => act("claim")}>
                  {busy === "claim" ? m.working : m.claim}
                </button>
              )}
              {ended && (
                <button type="button" style={buttonStyle(!canAct || !!busy || !refundable)} disabled={!canAct || !!busy || !refundable} onClick={() => act("refund")}>
                  {busy === "refund" ? m.working : m.refund}
                </button>
              )}
              {wrongChain && <p style={notice}>{m.switchChain}</p>}
            </>
          )}
          {error && <p role="alert" style={notice}>{error}</p>}
          <Status receipt={receipt} m={m} />
          {launched && token && host?.redirect && (
            <button type="button" style={buttonStyle(false, "ghost")} onClick={() => host?.redirect?.(`/bnb${context.identity.chainId === 97 ? "-testnet" : ""}/${token}/taxinfo`)}>
              {m.openVault}
            </button>
          )}
        </aside>
      </div>
    </section>
  );
}
