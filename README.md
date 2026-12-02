# btc-race-24h-20261201-1800 — Crash-Bounce One-Shot v1: 1.2% flush dip-buy, dynamic bank, time fallback

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/minhvo7332/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/minhvo7332/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Entry for the [make.fun](https://make.fun/bounty/btc-race-24h-20261201-1800) bounty
"Race a BTC trading bot live for 24 hours". Owner: minhvo7332.

## The bot

`main.ts` trades cbBTC/USDC minute by minute on the `agent-fun/bars-replay/v1`
protocol (see `vendor/makefun-bars.ts`, a byte-identical copy of the kit's SDK
shim). It is a crash-bounce one-shot with a guaranteed trigger:

- **Buy** (all cash) when the latest close sits >= 1.2% below the trailing
  120-bar (2h) high — a flush, not a range.
- **Sell** at a target that scales with the flush depth (75% of the flush,
  clamped to 0.5%-1.2%), or at a 1.5% hard stop. Re-arms after an exit, up to
  3 trades.
- **Time fallback**: if nothing has traded by scored bar 1200 (4h left), buy
  the first 0.4% dip below the trailing 30-bar high and sell at +0.4% — this
  guarantees >= 1 fill on the live window even if no 1.2% flush ever happens.
  Our earlier btc-race entries scored 0 fills and $0.00 because their trigger
  never fired; a 0-fill outcome is a build failure, not bad luck.
- **Entry cutoff**: no new position after scored bar 1380, so a late entry
  cannot be flattened at a loss with no time to reach its target.

All decisions are BigInt arithmetic on the bars' raw integer prices: no
randomness, no wall clock, no files, no network, no model calls. Two runs on
the same data produce the same orders.

## Validation

The same parameters are net positive on five real 24h dev windows (local
backtest with the RULES.txt fill model): 17/11 +$16.45, 18/11 +$17.54,
23/11 +$7.46, 30/11 +$13.79, 01/12 +$22.38 — median +$16.45, 5/5 positive.
A 40-copy block-bootstrap of this window gives median +$13.95 with 0
zero-fill copies. Parameters were carried over from the 18/11 build and
checked, not re-fit, on this window.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ice777&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
