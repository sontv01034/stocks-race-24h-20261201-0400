[![make.fun](https://make.fun/badge/stocks-race-24h-20261201-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261201-0400/sontv01034/stocks-race-24h-20261201-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261201-0400/sontv01034/stocks-race-24h-20261201-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400)

# stocks-race-24h-20261201-0400

A bot that trades four tokenized US stocks and ETFs (NVDAX, QQQX, SPYX, TSLAX)
on Solana, minute by minute, in the
[make.fun](https://make.fun/bounty/stocks-race-24h-20261201-0400) bars-replay
race. It starts with $1,000 of paper USDC, long only, and races for the
highest net PnL over 24 hours of 1-minute bars.

## Strategy: core-dip

Hold a core position in all four assets (NVDAX 30%, QQQX 20%, SPYX 20%,
TSLAX 30% of equity), then trade around it:

- When an asset's trailing 60-minute return falls below **-50 bps**, sell half
  the position. The day is choppy — NVDAX fell up to 342 bps from its peak on
  the dev window — and a 50 bps drop is usually noise that keeps sliding.
- When the 60-minute return recovers above **-20 bps**, buy a full core weight
  back. Cash freed by other assets' dip sales lets the position pyramid toward
  the 50% cap on real recoveries. The rebuy is a full weight on purpose:
  restoring only the half sold made more trades but bled the profit away in
  fees, while the full-weight rebuy keeps it. A rebuy that cash cannot fund to
  at least $1 is skipped and leaves the position halved.

Why this shape: fast trend-following (EMA crosses, 24-bar momentum) lost
money on the dev window in every variant tested — 1-minute noise whipsaws any
fast signal while a full round trip costs ~30–42 bps in fees, slippage and
impact. The quiet index assets (QQQX, SPYX) barely move at the 1-minute scale,
so only multi-hour moves matter for them; the single names (NVDAX, TSLAX)
swing 100–300 bps within a day, which is what the dip/recovery rule harvests.

Backtest on the published dev window (2026-11-30, 1,440 one-minute bars per
asset, fills at the next bar's open with 10 bps fee + 5 bps slippage + pool
impact), confirmed by the kit's local grader
(`grade-local --driver process`): **+$8.58 net PnL, 25 trades, 1.0% max
drawdown, 0 rejected orders** — above the dev gate (PnL > $0) and the race bar
(≥ 20 trades, drawdown ≤ 25%). Buy-and-hold on the same window made +$8.74
with only 4 trades; the swing exits also cut the overnight half's loss versus
buy-and-hold (-$0.01 vs -$3.98) while keeping most of the regular-session
upside.

Orders carry a 200 bps max-slippage allowance (the dev window's largest
open-vs-previous-close move was 43 bps), so fills are not rejected for
slippage. The bot is deterministic: no clock, no environment, no randomness.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, speaks
  `agent-fun/bars-replay/v1` via the shim).
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte-for-byte.

## Run locally

Grade on the dev window with the kit (from the kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```
