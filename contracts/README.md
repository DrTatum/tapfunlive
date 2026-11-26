# Tap Fun Live: Pool Launch contracts

Tap Fun Live (tapfun.live) is a Launcher Factory for Flap Pool Launch on BNB Chain. Every token starts as a
tap round: B buys up to $100 a tap, S sells up to $20 a tap (3% exit fee kept in the raise), at most 8 taps a
second per wallet. The tap that sells the curve out launches the token through the Portal in the same
transaction. Each launched token also gets a House Vault in its VAULT fee slot.

Solidity 0.8.26, optimizer 2000 runs, EVM cancun. Built and tested with Foundry.

## Contracts (`src/tap`)

| Contract | What it is |
|---|---|
| `TapLauncherFactory` | The Launcher Factory (`LauncherFactoryBase`). Deploys each round as an ERC-1967 beacon proxy of `TapLauncher`; the Guardian is the only upgrade authority. Holds the shared BNB/USD price (Chainlink, with a fallback), referrals, display names and the House address. Builds each launch's fee configs (`feeConfigs`). |
| `TapLauncher` | One round. Tap curve (60% of 1B supply), per-wallet rate limit, 2% tap fee (0.5% creator, 0.5% referrer, 1% House; pull-based rewards), refunds on timeout or cancel, vesting claims after launch. Acts as the `IStrategy` that receives the 60% curve supply from the Portal. Writes tap history on-chain. |
| `TapCurve` | Linear price curve maths: price runs from p0 to 2·p0 as the curve sells; rounding always against the trader. The pool opens ≥12.5% above the last curve price. |
| `TapRouter` | Optional post-launch B/S on PancakeSwap V2 for the site, 0.5% fee (half to the referrer, rest to the House). Registered once on the factory. |
| `HouseVaultFactory` | Pool Launch vault factory, `factorySpecVersion() == "pl-v1"` (`DirectLaunchVaultFactoryBase`). `newVault` is `onlyHub`, uses `_validateLaunch` and `_requireNoReserveDistribution`, accepts only Launchers of the paired `TapLauncherFactory`, native quote only, and checks the VAULT slot bps equal `creatorTaxBps + 1500`. One vault per token, deployed deterministically from the token address behind a beacon proxy; `upgradeVaultImplementation` is Guardian-only. |
| `HouseVault` | The vault in each token's VAULT slot (`DirectLaunchVaultBase`). Receives tax BNB by balance change (`receive()` does nothing). Splits it between the creator and the House bankroll; buyback BNB arriving through `fund()` pays 10% to the creator and spends the rest on small buybacks (a tenth of the pool, min 0.01 BNB, max once per 10 minutes) sent to `0x…dEaD`. Every function is permissionless and only pays the fixed recipients. Implements `description()` and `vaultUISchema()`. |
| `HouseVote` | Weekly vote that splits a BNB pot between House Vaults. Votes are paid in BNB and the vote's BNB goes straight to that vault's `fund()`. When a week ends, anyone can pay the pot out pro rata to votes; empty weeks roll over. |

`src/flap` holds the Flap interfaces and bases, copied unchanged from the Pool Launch developer kit.

## Token tax split

Tax: 3% buy / 5% sell for 30 days. Four slots, in bps of the tax:

| Slot | With the House Vault | Fallback |
|---|---|---|
| DEFLATION | 1000 | 1000 |
| LP_BPS | 1500 | 1500 |
| VAULT (House Vault) | creator share + 1500 | — |
| MARKETING (creator) | — | creator share |
| DIVIDEND (BNB to holders) | 6000 − creator share | 7500 − creator share |

The creator share is set per round, 0–5000 bps (default 2500). MARKETING and VAULT are never combined. At launch
the Launcher first tries the VAULT configuration; if the Portal rejects it (for example because the vault factory
isn't enabled yet), it launches with the MARKETING configuration in the same transaction, so a round can never get
stuck on the vault.

## What we'd like from Flap

1. Enable the new `TapLauncherFactory` on the Pool Launch Portal (BSC testnet first).
2. Review and enable the `HouseVaultFactory`, so launches use the VAULT slot.
3. Publish the two UI artifacts we're sending separately: the Launcher UI (`launcher-config-preview/v1`) and the
   House Vault UI.

We'll send the deployed addresses once they're live on BSC testnet.

## Build and test

```sh
./setup.sh          # fetches forge-std, OpenZeppelin (+ upgradeable) and solady at the pinned commits
forge build
forge test          # 38 tests: launcher, router, House Vault and Vote, against a Portal stand-in
```

`test/TapLauncher.BSCTest.fork.t.sol` runs a full round on the live testnet Portal. It is skipped unless
`BSC_TESTNET_RPC_URL` is set (see `.env.example`); it was written before the House Vault and hasn't been run
against it.

## Deploy order (all from the same deployer wallet)

1. `TapLauncherFactory(portal, guardian, priceFeed, fallbackBnbUsd, maxPriceAge, xVerifier)`
2. `TapRouter(factory, pancakeRouter, wbnb)`: registers itself on the factory.
3. `HouseVaultFactory(factory, pancakeRouter, wbnb, portal, guardian)`: registers itself on the factory.
4. `HouseVote(vaultFactory)`: registers itself on the vault factory.

Steps 2–4 check `tx.origin == factory.deployer()` and can each run only once. The tapfun.live setup page
(`/?view=deploy`) runs all four.

## Verification

`verification/*.standard-input.json` are Standard JSON inputs for BscScan (solc 0.8.26). Each compiles to exactly
the bytecode in this folder. The `TapLauncher` and `HouseVault` implementations are deployed inside the factory
constructors and verify with the same inputs as `TapLauncherFactory` and `HouseVaultFactory`.

`docs/MECHANICS.md` explains the curve and cap maths in more detail.
