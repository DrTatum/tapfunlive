# Tap Fun Live: a token launch you play with two keys

**B** to buy (max $100 a tap). **S** to sell (max $20 a tap). The tap that sells out the curve launches the token straight into a PancakeSwap pool through **Flap Pool Launch**. After launch, the **House** buys the token back and burns it every week.

[tapfun.live](https://tapfun.live) · BNB Chain · Flap Track: Build on Pool Launch

## Why it's different

| Problem with most launches | Tap Fun Live |
|---|---|
| Snipers and whales grab the cheap supply | $100 max per buy, 8 taps a second per wallet, contracts can't tap |
| Early buyers dump at launch | $20 max per sell, 3% exit fee that stays in the pool, vesting after launch |
| Price at launch is arbitrary | The pool opens at least 12.5% above the last curve price |
| Charts die after the hype | Weekly House buybacks and burns, chosen by holder vote |

## How it uses Pool Launch

```
creator ── Portal.newLauncher(TapLauncherFactory, TapConfig) ──▶ TapLauncher   (locks its own 0x…7777 salt)
tappers ── B: tapBuy() / S: tapSell() ──────────────────────────▶ TapLauncher   (curve, caps, 8 taps/s, 2% tap fee)
                         the tap that sells the curve out
TapLauncher ── launchTaxTokenV2{value: raise + exit fees}(…) ──▶ Portal → token + V2 pool (40% of supply)
Portal ── HouseVaultFactory.newVault(…) ─────────────────────────▶ HouseVault    (the token's VAULT fee slot)
Portal ── initializeDistribution(60%) ──────────────────────────▶ TapLauncher   (tappers claim, vested)
```

Token tax (3% buy / 5% sell): 10% burned, 15% liquidity, the creator's share plus the House's 15% to the **House Vault**, the rest to holders as BNB dividends. If the Portal refuses the vault, the round launches anyway with the creator paid directly.

## Repo

```
contracts/        Foundry project (solc 0.8.26)
  src/tap/        TapLauncherFactory, TapLauncher, TapCurve, TapRouter, HouseVault (+ factory), HouseVote
  src/flap/       Flap Pool Launch interfaces and bases, unchanged from the Flap developer kit
  test/           38 tests against a Portal stand-in, plus a live-Portal fork test
  script/         Deploy and create-a-round scripts
  README.md       Contract overview, deploy order, verification
web/              tapfun.live: Vite + React + TypeScript + viem
  src/flap/       The Flap Launcher UI (also packaged in flap/launcher-ui) and its tapfun.live host
  src/house/      The House: Kimmy Keno, Hi-Lo, Mines, Plinko, Blackjack, Macau tables (practice mode)
flap/
  launcher-ui/    Flap Launcher UI package (launcher-config-preview/v1): Component.tsx, manifest.json, i18n.json
  vault-ui/       Flap Vault UI package for the House Vault
docs/             MECHANICS.md (curve and cap maths) and BscScan Standard JSON verification inputs
gen-abi.py        Copies contract ABIs into web/src/abi after a build
```

## Run it

```sh
# contracts
cd contracts && ./setup.sh && forge build && forge test

# site
cd web && npm install && npm run dev     # set VITE_FACTORY in web/.env (see .env.example)
npm run build                            # static site in web/dist
```

After changing contracts: `python3 gen-abi.py` to refresh the site's ABIs.

## On BSC Testnet

- TapLauncherFactory: [`0xded754ab2002370647c56fb1ae0a8a1b17ccfa70`](https://testnet.bscscan.com/address/0xded754ab2002370647c56fb1ae0a8a1b17ccfa70)
- Live round $TEST: [`0x74d124A31a6D46ea4fb31E99B697B3d4b9642CF5`](https://testnet.bscscan.com/address/0x74d124A31a6D46ea4fb31E99B697B3d4b9642CF5) · [play it](https://tapfun.live/?l=0x74d124A31a6D46ea4fb31E99B697B3d4b9642CF5)
- Flap Pool Launch Portal: `0x000042108465206185A077Edc3F3fd2b49060000`

The factory version with the House Vault and House Vote deploys from the site's setup page (`/?view=deploy`).

## Contact

X: @zachcakes · cointithe@icloud.com
