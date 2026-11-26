import { TopBar } from "./TopBar";
import { FACTORY, EXPLORER, PORTAL } from "./config";
import { useHouse } from "./Vote";


/** Money flow of the House: fees in, edge in, profit split out. */
function HouseFlow() {
  const box = (x: number, y: number, w: number, h: number, fill: string, title: string, sub: string) => (
    <g>
      <rect x={x + 5} y={y + 5} width={w} height={h} fill="#1a1124" />
      <rect x={x} y={y} width={w} height={h} fill={fill} stroke="#1a1124" strokeWidth={3} />
      <text x={x + w / 2} y={y + h / 2 - 4} textAnchor="middle" className="hf-t">{title}</text>
      <text x={x + w / 2} y={y + h / 2 + 16} textAnchor="middle" className="hf-s">{sub}</text>
    </g>
  );
  const arrow = (d: string, label?: string, lx = 0, ly = 0) => (
    <g>
      <path d={d} fill="none" stroke="#1a1124" strokeWidth={3} markerEnd="url(#hf-arr)" />
      {label && <text x={lx} y={ly} textAnchor="middle" className="hf-l">{label}</text>}
    </g>
  );
  return (
    <svg className="house-flow" viewBox="0 0 760 470" role="img" aria-label="How money flows through the House">
      <defs>
        <marker id="hf-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="#1a1124" />
        </marker>
      </defs>
      {box(20, 20, 210, 70, "#bfe9ff", "Rounds", "every B and S tap")}
      {box(275, 20, 210, 70, "#bfe9ff", "Launched tokens", "tax + router trades")}
      {box(530, 20, 210, 70, "#ffd1e4", "The tables", "players bet in BNB")}
      {arrow("M125,92 C125,140 300,150 340,182", "1% tap fee", 170, 150)}
      {arrow("M380,92 L380,180", "15% of tax + router fee", 470, 140)}
      {arrow("M635,92 C635,140 460,150 420,182", "1–3% edge", 600, 150)}
      {box(255, 185, 250, 80, "#fff27a", "House bankroll", "pays every win")}
      {arrow("M300,268 C260,320 170,320 150,352", "50%", 205, 316)}
      {arrow("M460,268 C500,320 590,320 610,352", "50%", 555, 316)}
      {box(40, 355, 220, 80, "#e9dcf5", "House keeps", "running costs")}
      {box(500, 355, 240, 80, "#b8f5c8", "House Vote pot", "buybacks + burns, by vote")}
      <text x={380} y={300} textAnchor="middle" className="hf-l">of table profit</text>
    </svg>
  );
}

/** One bar split in proportions, with a legend. */
function SplitBar({ parts }: { parts: { label: string; pct: number; color: string }[] }) {
  return (
    <div className="sbar">
      <div className="sbar-bar">
        {parts.map((p) => (
          <div key={p.label} style={{ width: `${p.pct}%`, background: p.color }}>{p.pct >= 10 ? `${p.pct}%` : ""}</div>
        ))}
      </div>
      <div className="sbar-legend">
        {parts.map((p) => (
          <span key={p.label}><i style={{ background: p.color }} />{p.label} · {p.pct}%</span>
        ))}
      </div>
    </div>
  );
}

function ContractsTable() {
  const house = useHouse();
  const link = (a: string) => <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer"><code>{a}</code></a>;
  return (
    <table>
      <tbody>
        <tr><td>Launcher factory</td><td>{FACTORY ? link(FACTORY) : "not set"}</td></tr>
        <tr><td>House Vault factory</td><td>{house ? link(house.vaultFactory) : "not deployed yet"}</td></tr>
        <tr><td>House Vote</td><td>{house ? link(house.vote) : "not deployed yet"}</td></tr>
        <tr><td>Flap Portal</td><td>{link(PORTAL)}</td></tr>
      </tbody>
    </table>
  );
}

const SECTIONS: { id: string; title: string; body: JSX.Element }[] = [
  {
    id: "overview",
    title: "What Tap Fun Live is",
    body: (
      <>
        <p>
          Tap Fun Live is a token launchpad you play with two keys. Every token starts as a <b>round</b>: a short
          pre-launch market where people press <kbd>B</kbd> to buy and <kbd>S</kbd> to sell. When the round sells out,
          the token launches on PancakeSwap through <b>Flap Pool Launch</b> in the same transaction.
        </p>
        <ul>
          <li><kbd>B</kbd> buys up to <b>$100</b> of BNB per tap.</li>
          <li><kbd>S</kbd> sells up to <b>$20</b> per tap, with a 3% exit fee that stays in the raise.</li>
          <li>Up to <b>8 taps a second</b> per wallet, B and S combined.</li>
        </ul>
        <p>
          The 5-to-1 gap is the game: getting in is fast, getting out is a grind, and every exit fee makes launch
          liquidity deeper.
        </p>
      </>
    ),
  },
  {
    id: "round",
    title: "How a round works",
    body: (
      <>
        <ol>
          <li><b>Launch.</b> A creator picks a name, ticker, raise target (in BNB) and how long the round runs (1 hour to 30 days).</li>
          <li><b>Tap.</b> Everyone buys and sells along the price curve. Each wallet's taps are recorded on-chain and drawn on the token's chart.</li>
          <li><b>Sell out.</b> The tap that buys the last curve token launches the token. Any BNB beyond the last token is sent back.</li>
          <li><b>Claim.</b> Tappers claim their tokens after launch, part at once and the rest over time (see vesting).</li>
        </ol>
        <p>
          If the round's time runs out before it sells out, it never launches. Every holder can then take a refund: a
          share of all the BNB the curve holds, in proportion to the tokens they hold.
        </p>
      </>
    ),
  },
  {
    id: "curve",
    title: "Supply and the price curve",
    body: (
      <>
        <p>Every token has <b>1,000,000,000</b> supply, split two ways:</p>
        <ul>
          <li><b>60%</b> is sold to tappers on the curve.</li>
          <li><b>40%</b> goes into the PancakeSwap pool at launch, paired with the raise.</li>
        </ul>
        <p>
          The curve price rises in a straight line from its opening price to <b>double</b> that as the 60% sells. The
          pool opens at <b>12.5% above the last curve price</b>, so everyone who held through the round starts above
          their entry at launch. Exit fees collected during the round go into the pool too.
        </p>
        <p>
          A creator can also set a <b>per-wallet cap</b> (in USD, at least $100) on how much one wallet can put in.
        </p>
      </>
    ),
  },
  {
    id: "vesting",
    title: "Claiming and vesting",
    body: (
      <>
        <p>
          At launch each tapper can claim a first slice of their tokens (the creator sets it, 10% to 100%). The rest
          unlocks in a straight line over the vesting period (up to 90 days). This stops anyone from dumping the whole
          presale in one click.
        </p>
        <p>
          Tokens can be claimed to your tap wallet or straight to your main MetaMask wallet, and added to MetaMask with
          one button.
        </p>
      </>
    ),
  },
  {
    id: "wallets",
    title: "Your wallet and the tap wallet",
    body: (
      <>
        <p>
          You log in with MetaMask. Signing one message creates your <b>tap wallet</b>: a wallet that lives in this
          browser and signs taps for you, so you can press B and S as fast as you like with no popup per tap.
        </p>
        <ul>
          <li>Top it up with a little tBNB from your main wallet. That's the only other popup.</li>
          <li>The same MetaMask signature always rebuilds the same tap wallet, on any device.</li>
          <li>You can withdraw everything back to your main wallet, send tokens, or export the key at any time.</li>
        </ul>
        <p>Treat it like a hot wallet: keep only what you're tapping with in it.</p>
      </>
    ),
  },
  {
    id: "fees",
    title: "Fees and who gets them",
    body: (
      <>
        <h4>During the round: 2% tap fee</h4>
        <SplitBar parts={[{ label: "House", pct: 50, color: "#fff27a" }, { label: "Creator", pct: 25, color: "#ff8fbf" }, { label: "Referrer", pct: 25, color: "#7fd3ff" }]} />
        <table>
          <tbody>
            <tr><td>Creator of the token</td><td>0.5%</td></tr>
            <tr><td>Tapper's referrer</td><td>0.5%</td></tr>
            <tr><td>The House</td><td>1% (1.5% if there's no referrer)</td></tr>
          </tbody>
        </table>
        <p>On B the fee is added on top of the curve cost; on S it's taken from what you get back. S also pays the 3% exit fee, which stays in the raise.</p>
        <h4>After launch</h4>
        <p>
          Buying and selling through the site's router costs <b>0.5%</b>: half to the referrer, the rest to the House.
        </p>
        <p>
          The token itself carries a Flap trading tax of <b>3% on buys and 5% on sells</b> for its first 30 days. The tax
          is split:
        </p>
        <SplitBar parts={[{ label: "Burned", pct: 10, color: "#ff8fbf" }, { label: "Liquidity", pct: 15, color: "#7fd3ff" }, { label: "Creator (default)", pct: 25, color: "#c9a8ff" }, { label: "House", pct: 15, color: "#fff27a" }, { label: "Holders' BNB dividends", pct: 35, color: "#5fd68a" }]} />
        <p>
          The creator's share (0–50%, set at launch) and the House's 15% are paid into the token's <b>House Vault</b>,
          which passes them on in BNB. Holders get whatever is left as BNB dividends: 35% with the default 25% creator
          share. If Flap ever refuses the vault for a launch, the round launches anyway with the creator paid directly and
          no House share.
        </p>
      </>
    ),
  },
  {
    id: "rewards",
    title: "Creator and referral rewards",
    body: (
      <>
        <p>
          Rewards build up inside each round's contract and are paid in BNB. Open <b>Profile → Earnings</b> to see what
          you've earned across every token and claim it all at once.
        </p>
        <ul>
          <li><b>Creators</b> earn 0.5% of every tap on their round.</li>
          <li><b>Referrers</b> earn 0.5% of every tap their friends make, on every round, plus half the router fee after launch.</li>
        </ul>
        <p>
          Your referral link is on the Earnings tab. When someone opens it, their tap wallet records you as their referrer
          on-chain the first time it has gas. A referrer is set once and can't be changed.
        </p>
      </>
    ),
  },
  {
    id: "profile",
    title: "Profiles and names",
    body: (
      <>
        <p>
          Your profile shows your PnL, number of taps, tokens launched, rounds tapped and earnings. It counts both your
          tap wallet and your main wallet.
        </p>
        <p>
          You can pick a display name (3–24 letters, numbers, spaces, <code>_ - .</code>). Names are stored on-chain and
          are unique across the whole site, ignoring capital letters. Your name shows on the tape and the charts instead
          of your address.
        </p>
      </>
    ),
  },
  {
    id: "house",
    title: "The House",
    body: (
      <>
        <p>
          The House is one casino shared by every token on Tap Fun Live: Kimmy Keno, Hi-Lo, Mines, Plinko, Blackjack and
          six Macau tables (Baccarat, Sic Bo, Dragon Tiger, Fan-Tan, Fish-Prawn-Crab, Three Card Baccarat).
        </p>
        <ul>
          <li><b>BNB only.</b> Launched tokens are never used as chips, so nobody can pump a token to win at the tables.</li>
          <li><b>Provably fair.</b> Every result comes from a hashed server seed, your client seed and a counter, so you can check any round after it's played.</li>
          <li><b>House edge</b> of 1–3% depending on the game.</li>
        </ul>
        <p>
          Every launched token's House Vault sends 15% of its tax to the House bankroll, along with the House's share of
          tap and router fees. The House keeps half of table profit; the other half goes into the weekly <b>House
          Vote</b> pot, which buys back and burns the tokens holders vote for.
        </p>
        <p className="note">
          Right now the tables run in <b>practice mode</b>: you play with 10 free practice BNB in your browser. The House
          Vault and the House Vote are real contracts; real-BNB tables come next.
        </p>
      </>
    ),
  },
  {
    id: "house-economics",
    title: "House economics",
    body: (
      <>
        <HouseFlow />
        <h4>Where the House's money comes from</h4>
        <table>
          <tbody>
            <tr><td>Tap fees</td><td>1% of every B and S tap in every round (1.5% when the tapper has no referrer)</td></tr>
            <tr><td>Router fees</td><td>Half of the 0.5% fee on every trade made through the site after launch (all of it when there's no referrer)</td></tr>
            <tr><td>Token tax</td><td>15% of every launched token's trading tax, through its House Vault</td></tr>
            <tr><td>Table edge</td><td>1–3% of everything wagered, depending on the game</td></tr>
          </tbody>
        </table>
        <p>
          The fees go into the House bankroll. The bankroll is what pays out wins at the tables, and its size decides how
          big a bet the House can safely take.
        </p>

        <h4>Where the profit goes</h4>
        <SplitBar parts={[{ label: "Buyback + burn (with creator cut)", pct: 50, color: "#5fd68a" }, { label: "House keeps", pct: 50, color: "#b9a3d6" }]} />
        <p>
          The edge means the House wins a little of what's wagered over time. Of that profit, the House keeps
          <b> 50%</b> to stay running. The other <b>50%</b> goes into the House Vote pot. When the week ends, the pot is
          split between tokens by their votes and sent to each token's House Vault, which buys the token back in small
          steps and burns it. 10% of every buyback payment goes to the token's creator.
        </p>
        <p className="note">
          Worked example: players wager <b>100 BNB</b> in a week at a 2% average edge. The House expects to win about
          <b> 2 BNB</b>. It keeps 1 BNB, and the other 1 BNB goes to buying back and burning launched tokens. This is an
          average over many bets: a lucky player can win in any single week, which is why the bankroll matters.
        </p>

        <h4>Why tie a casino to a launchpad</h4>
        <table className="compare">
          <thead>
            <tr><th></th><th>Launchpad alone</th><th>Casino alone</th><th>Tap Fun Live (paired)</th></tr>
          </thead>
          <tbody>
            <tr><td>Buying after launch</td><td>Fades once the hype ends</td><td>—</td><td className="yes">Steady buybacks from daily play</td></tr>
            <tr><td>Bankroll</td><td>—</td><td>Has to be raised up front</td><td className="yes">Grows from every launch's fees</td></tr>
            <tr><td>Creator income</td><td>Launch-day fees and tax</td><td>—</td><td className="yes">Tap fees, tax and a cut of buybacks</td></tr>
            <tr><td>New players</td><td>Each launch finds its own</td><td>Paid marketing</td><td className="yes">Every launch brings its community</td></tr>
            <tr><td>Token manipulation at tables</td><td>—</td><td>Risky if tokens are chips</td><td className="yes">None: chips are BNB only</td></tr>
          </tbody>
        </table>
        <ul>
          <li>
            <b>Launches stop when the hype stops. A casino doesn't.</b> Most launchpad tokens get almost all of their
            buying in the first days and then fade. People play at a casino every day. Linking the two turns that steady
            play into steady buying of the tokens.
          </li>
          <li>
            <b>Every token feeds one shared pot.</b> No single small token could fund a casino on its own. Pooled
            together, every launch helps the bankroll grow, and a bigger bankroll means bigger bets, more players and
            more buybacks for all of them.
          </li>
          <li>
            <b>Creators keep earning after launch.</b> On top of the 0.5% tap fee and their share of the trading tax,
            creators get a cut of buybacks. A creator is paid for building a token people keep using, not just for the
            launch day.
          </li>
          <li>
            <b>Chips are BNB, so tokens can't be gamed.</b> If launched tokens were chips, someone could pump one, cash
            it in at the tables at the inflated price and dump it. Keeping every bet in BNB keeps the casino and the token
            prices separate: the casino only ever buys tokens on the open market.
          </li>
          <li>
            <b>It's a flywheel.</b> More launches bring more fees, a bigger bankroll brings more play, more play brings
            more buybacks, and buybacks make launching here more attractive.
          </li>
        </ul>

        <h4>The risks, plainly</h4>
        <ul>
          <li>The edge only works on average. Big wins can shrink the bankroll for a while, so table limits are tied to its size.</li>
          <li>Buybacks are only as big as the play. A quiet casino means small buybacks.</li>
          <li>Gambling is regulated differently around the world, and real-money tables need to respect that.</li>
        </ul>
        <p className="note">
          Today the tables run in practice mode. The House Vault (tax share in, buybacks out) and the House Vote are
          deployed with the factory, and tap, router and tax fees already go to the House address on-chain.
        </p>
      </>
    ),
  },
  {
    id: "vote",
    title: "The House Vote",
    body: (
      <>
        <p>
          The <a href="/?view=vote">Vote</a> tab decides which tokens the House buys back each week.
        </p>
        <ol>
          <li><b>The pot.</b> The House deposits half of its table profit into this week's pot. Anyone can add more.</li>
          <li><b>Voting.</b> You vote for a token by sending BNB with your vote (at least 0.001 BNB). Your vote's BNB goes straight into that token's buybacks, so every vote also buys the token it backs.</li>
          <li><b>Payout.</b> When the week ends, the pot is split between tokens in proportion to their votes and sent to their House Vaults. Anyone can trigger the payout. A week with no votes rolls its pot into the next week.</li>
          <li><b>Buybacks.</b> Each House Vault spends a tenth of its buyback money at a time (at least 0.01 BNB), at most once every 10 minutes, and sends the tokens to the dead address. Anyone can press the button.</li>
        </ol>
        <p>
          Voting with BNB instead of with each token keeps it fair between tokens of very different prices, and it can't
          be gamed with free wallets: steering the House's money toward a token costs real BNB, and that BNB buys the
          token too.
        </p>
      </>
    ),
  },
  {
    id: "safety",
    title: "Safety rules",
    body: (
      <>
        <ul>
          <li><b>One tap per transaction.</b> Taps must come from a wallet, not a contract, so nobody can loop taps to get around the caps.</li>
          <li><b>Rate limit.</b> Each wallet gets at most 8 taps a second, however it sends them.</li>
          <li><b>Refunds.</b> If a round times out, holders split all the BNB the curve holds.</li>
          <li><b>Cancel.</b> A creator can cancel only before the first tap. After that, only the Flap Guardian can stop a round, and that opens refunds.</li>
          <li><b>Rewards are separate.</b> Reward balances never touch the raise, the pool or refunds.</li>
        </ul>
      </>
    ),
  },
  {
    id: "contracts",
    title: "Contracts",
    body: (
      <>
        <ContractsTable />
        <p>
          Each round is its own launcher contract created by the factory, and each launched token gets its own House
          Vault from the vault factory. Launched tokens are Flap tax tokens whose
          addresses end in <code>7777</code>. Tap Fun Live currently runs on <b>BNB Chain testnet</b>.
        </p>
      </>
    ),
  },
];

export function DocsPage() {
  return (
    <div className="page docs">
      <TopBar />
      <div className="docs-wrap">
        <nav className="docs-toc">
          <b>Docs</b>
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: "smooth" }); }}>{s.title}</a>
          ))}
        </nav>
        <article className="docs-body">
          <h1>How Tap Fun Live works</h1>
          {SECTIONS.map((s) => (
            <section key={s.id} id={s.id}>
              <h2>{s.title}</h2>
              {s.body}
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
