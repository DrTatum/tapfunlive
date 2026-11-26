# Tap Fun Live: mechanics, math and anti-bot design

All numbers below come from `docs/mechanics_model.py`. It mirrors `TapCurve.sol` / `TapLauncher.sol` exactly. Run `python3 docs/mechanics_model.py <targetBNB> <walletCapUSD>` to rerun with your own settings. The worked example uses the recommended testnet round: **6.5 BNB target, BNB = $600, $250 wallet cap**.

---

## 1. The round in one paragraph

Supply is fixed at 1,000,000,000 tokens. 60% (600M) is sold on a pre-launch **tap curve**, and 40% (400M) seeds the PancakeSwap V2 pool at launch.
- **B** calls `tapBuy()` with at most **$100** of BNB.
- **S** calls `tapSell()`, which sells back at most **$20** of BNB. 3% of that stays in the raise.

The tap that sells the curve out launches the token in the same transaction, through the Flap Portal (`launchTaxTokenV2`). The pool gets the whole raise plus every exit fee. Tappers then claim their curve tokens: 25% at launch, the rest linearly over 7 days. If the curve doesn't sell out before the deadline, every holder takes a pro-rata share of all BNB in the contract.

---

## 2. The curve

Price rises linearly, from p₀ at the first token to 2·p₀ at the last:

```
p(s) = p₀ · (1 + s/S)          p₀ = 2T / 3S
R(s) = T · (2x + x²) / 3       x = s/S        (BNB held after s tokens sold; R(S) = T)
x(R) = √(1 + 3R/T) − 1         (inverse, used to price a buy)
```

T is the raise target and S = 600M. Every rounding step goes against the trader. The contract always holds exactly `R(sold) + surplus`, and a fuzz test checks this after every random tap.

| | price (BNB/token) | FDV @ $600 |
|---|---|---|
| First tap | 7.22e-9 | $4,333 |
| Average curve price | 1.08e-8 | $6,500 |
| Last tap | 1.44e-8 | $8,667 |
| **Pool opens** | **1.625e-8** | **$9,750** |

**The pool opens at least 12.5% above the last curve price.** This holds for any T. The pool price is T/P = T/0.4N, and the last tap is 4T/(3S) = 2.22·T/N. Exit fees only push the opening price higher. The result is that every tapper, including the one who pressed B last, is in profit at the opening price:

| When your $100 B tap lands | tokens | worth at pool open |
|---|---|---|
| 0% sold | 22.6M | $221 (2.21×) |
| 25% | 17.3M | $168 (1.68×) |
| 50% | 14.5M | $141 (1.41×) |
| 75% | 12.7M | $124 (1.24×) |
| 95% | 11.7M | $114 (1.14×) |

It takes at least **39 B taps** to launch a 6.5 BNB round ($3,900 / $100). In practice it takes more, because every S tap pushes the curve back.

### 8 taps a second

A wallet can land up to 8 taps per second. BNB Chain blocks arrive about every 0.45 s, so that's 3–4 taps per block. The site doesn't wait for each tap to confirm. It signs and broadcasts each press immediately with a locally tracked nonce, watches receipts in the background, and shows in-flight taps on the tape. Gas is about 100k per tap. Use a paid BSC RPC for the site, because public endpoints rate-limit 8 transactions a second plus polling.

### Liquidity floor (set by Flap, checked inside the launch)

`creationFloor = $750 · m · N/P` and `graduationFloor = $1,500 · m · N/P`, where m is the factory multiplier Flap sets during audit.

| m | launch allowed from | marked graduated from |
|---|---|---|
| 1.0 | $1,875 (3.13 BNB) | $3,750 (6.25 BNB) |
| 0.5 | $938 (1.56 BNB) | $1,875 (3.13 BNB) |
| 0.25 | $469 (0.78 BNB) | $938 (1.56 BNB) |

The recommended 6.5 BNB target graduates at m = 1. If the testnet faucet makes 6.5 tBNB hard to gather, ask Flap for a lower multiplier on the factory. A target under the creation floor makes the final B tap revert. The round then times out into refunds, so set the target above the floor.

---

## 3. Why the 5:1 asymmetry matters

| | B (buy) | S (sell) |
|---|---|---|
| Cap per tap | $100 | $20 |
| Rate limit | 8 taps/s per wallet, B and S combined | (shared) |
| Fee | none | 3%, kept in the raise → pool |

At 8 taps a second, unwinding is fast for a small player and still visible and costly for a big one:

| Position | S taps to exit | Minimum time at 8 taps/s | Fees paid |
|---|---|---|---|
| $100 | 5 | 0.6 s | $3 |
| $250 (wallet cap) | 13 | 1.6 s | $7.50 |
| $2,000 (no cap) | 100 | 12.5 s | $60 |

Speed is now part of the game, so the exit friction comes from the $20 cap per tap, the 3% fee, the wallet cap and vesting. Time is no longer the brake. A round that wants a slower exit can be created with `tapsPerSecond` anywhere from 1 to 8. For example, 2/s makes a $250 exit take about 6.5 s.

A round trip (B then S everything) always loses 3% plus gas. A bot churning $100 round trips (1 B + 5 S taps) at the full 8 taps/s pays about **$4 a second, roughly $14,400 an hour, into launch liquidity**. Wash trading to fake volume or momentum makes the pool deeper for everyone else.

---

## 4. Anti-bot design

Bots usually win a launch in four ways: speed, size, sybils and dumping. Each one is closed by a rule enforced on-chain.

| Bot tactic | Counter in Tap Fun Live | Where |
|---|---|---|
| **Size:** one wallet buys the whole curve | $100 per B tap, plus an optional net wallet cap (e.g. $250) priced in USD | `tapBuy`, `maxWalletUsd` |
| **Speed:** loop hundreds of taps in one transaction or block | `msg.sender == tx.origin`, so a contract can't tap. Each wallet gets at most 8 taps per second, B and S combined, counted on-chain per block timestamp. BSC blocks arrive about every 0.45 s, so that's 3–4 taps per block. Batching (e.g. an EIP-7702 wallet) gets nothing that fast clicking doesn't | `_gate`, `_rateLimit` |
| **Sybils:** spin up 100 wallets | `requireX`: only wallets bound to an X account can tap. One X account binds to one wallet, forever, proven with the **Flap X Verifier** (the oracle signs that the post contains `Tapping on Tap Fun Live 0x<wallet>` (no domain: X rewrites links to t.co, which would break the exact match)) | `TapLauncherFactory.bindX` |
| **Dumping:** buy early, exit all at once | Pre-launch: $20 per S tap and a 3% fee. Post-launch: 25% unlocks at launch, the rest vests linearly over 7 days | `tapSell`, `claim` |
| **Sniping the pool** after launch | Curve buyers already own 60% at lower prices than the pool. The tax token's 1-day anti-farmer window and 3%/5% buy/sell tax apply on the DEX | Flap tax token |
| **Price-feed games** | Caps are priced in USD from Chainlink, with a staleness check. If the feed is stale, a fixed price set at deploy time is used. Testnet runs at a fixed $600 so results can be reproduced | `TapLauncherFactory.bnbUsd` |

### What X binding costs an attacker

With the $250 cap, each X account controls at most 6% of a 6.5 BNB raise:

| X accounts | Max curve exposure | Share of raise |
|---|---|---|
| 1 | $250 | 6% |
| 10 | $2,500 | 64% |
| 50 | $12,500 | 321% |

An attacker needs about 16 aged, distinct X accounts, each posting publicly, to take the whole curve. Every one of those posts also markets the launch. For mainnet, combine X binding with Flap's account-age signals or a follower threshold in the UI (`xHandle` and `xId` are stored on-chain).

### Honest limits

- `tx.origin` stops contracts, not people running scripts against their own EOAs. A script can hit 8 taps/s every second, while a human manages it in bursts. That's the cost of letting people click fast. The $100/$20 caps, wallet cap and X binding keep a script from turning speed into size. For a calmer round, set `tapsPerSecond` lower.
- The B/S caps are enforced by the contract on the **pre-launch** curve. After launch, the **same keys keep working**: B swaps up to $100 of BNB into the token on its PancakeSwap V2 pool, and S sells up to $20 worth back, at up to 8 taps a second. Min-outs leave room for the 3%/5% token tax plus slippage, and the first S approves the router once. Post-launch the caps are the site's rule, not the protocol's: the token is Flap's tax token, and anyone can still trade any size on PancakeSwap directly. What the protocol *does* control after launch is supply, because vesting limits how much curve supply can reach the market.

---

## 5. "Harder to one-click sell": the numbers

The x·y=k pool opens with 6.5 BNB against 400M tokens. Worst case, every holder dumps at the same moment:

| Tokens that can hit the pool | Price after the dump |
|---|---|
| All 600M curve tokens (no vesting) | 16% of open |
| **25% unlock at launch (150M)** | **53% of open** |
| One capped wallet's unlock ($250 at mid-curve) | 94% of open |

Vesting turns a wipe-out (−84%) into a drawdown (−47%) in the worst case where everyone sells at once. A single holder's exit costs the price about 6%. After that, supply trickles in over 7 days. The 75% dividend share of the tax pays holders in BNB, which makes holding pay for itself.

Each knob has a dial at creation: `tgeBps` from 10% to 100%, `vestDuration` up to 90 days, `tapsPerSecond` from 1 to 8, and `maxWalletUsd`.

---

## 6. Tax after launch

The Flap tax token charges 3% on buys and 5% on sells for 30 days. The tax splits into 10% burn, 15% added to LP, and 75% BNB dividends to holders. The dividend minimum share is 0.1% of supply.

---

## 7. Refund maths

If the round times out, or the Guardian cancels it, the first `refund()` takes a snapshot: `pot = R(sold) + surplus`. Each holder then receives `balance · pot / sold`. Payouts don't depend on the order people refund in, and exit fees paid by people who sold are shared out to the people who stayed. The test suite checks that only wei-level dust is left over.

## Creator and referral rewards

| When | Fee | Goes to |
|---|---|---|
| During the round, every B and S tap | 1% (on top of the curve cost for B, out of the proceeds for S) | 0.5% to the round's creator, 0.5% to the tapper's referrer. No referrer: all 1% to the creator. |
| After launch, B/S on tapfun.live | 0.5% site fee (`TapRouter`) | The trader's referrer, or the token's creator if there is none. |
| After launch, any trade anywhere | The token's 3% buy / 5% sell tax | The creator's chosen share (default 25%) is paid by Flap in BNB straight to the launching wallet. |

- Round fees accrue in the Launcher (`rewards[address]`) and are kept apart from the curve: they never enter the raise, the pool or refunds. `claimRewards(who)` pays `who`; anyone may call it, so the tap wallet can pay the gas for its owner's payout.
- A referral is recorded once per wallet with `factory.setReferrer(ref)`: no self-referral, no two-wallet loop, and it applies to every round of the factory. The site does this automatically from a `?ref=0x…` link once the tap wallet has gas.
- Example: a $100 B tap pays $1 in fees: $0.50 to the creator and $0.50 to the referrer. A round that raises 6.5 BNB through B taps pays about 0.066 BNB in fees, plus 1% of every S tap.
