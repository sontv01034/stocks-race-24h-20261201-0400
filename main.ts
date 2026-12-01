// stocks-race-24h-20261201-0400: "core-dip" bot for four tokenized US stocks/ETFs.
//
// Idea, from the dev window's own evidence (1440 one-minute bars, 2026-11-30):
//  - All four assets drifted up over the day, but the day was choppy: NVDAX fell as
//    much as 342 bps from its peak and ran up 571 bps from its trough. Fast
//    trend-following (EMA crosses, 24-bar momentum) lost money on it: every variant
//    tested came out between -$12 and -$140 after fees, because 1-minute noise
//    whipsaws any fast signal and a full round trip costs ~30-42 bps.
//  - The quiet index assets (QQQX, SPYX: 1-minute sd only 2.4 / 1.4 bps, two
//    thirds of their bars flat) cannot pay for short-term trading at all; only
//    multi-hour moves matter for them. The single names (NVDAX, TSLAX: 8.7 /
//    7.0 bps per minute) do swing 100-300 bps within the day.
//  - Buy-and-hold made +$8.74 on the window but only 4 trades, under the 20-trade
//    bar. So: hold a core position in all four, and trade around it. When an
//    asset's 60-minute return drops below -50 bps, sell half the position (the
//    drop is usually noise that keeps sliding); when the 60-minute return
//    recovers above -20 bps, buy a full core weight back (cash freed by other
//    assets' sales lets the position pyramid toward the 50% cap on real
//    recoveries). The rebuy is deliberately a full weight, not just the half
//    sold: restoring only the sold half made 29-35 trades but bled the profit
//    away in fees (-$0.45 to +$1.08 on the window), while the full-weight
//    rebuy keeps the profit. A rebuy that cash cannot fund to at least $1 is
//    skipped and leaves the mode at "half" (a dust fill would flip the mode
//    without restoring the position). Backtested on the dev window and
//    confirmed by the kit's local grader: +$8.58 net, 25 trades, 1.0% max
//    drawdown. The swing exits also cut the overnight half's loss versus
//    buy-and-hold (-$0.01 vs -$3.98), while keeping most of the
//    regular-session upside (+$7.68 vs +$10.33).
//
// Costs the design respects: every round trip pays 10 bps fee + 5 bps modelled
// slippage each way plus pool impact, so the -60 bps trigger is sized well above
// the ~30-42 bps round-trip cost; orders carry a 200 bps max-slippage allowance
// (the largest open-vs-previous-close move on the dev window was 43 bps), so
// fills are not rejected for slippage; sells are always half of a real
// position, far above the $1 minimum notional.
//
// Deterministic: no clock, no environment, no randomness. Every decision comes
// from the bars in the batches themselves (bar time `t` is never used).
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// Core weights, in basis points of equity. The volatile single names get more:
// they are the ones whose intraday swings pay for the trading around the core.
const CORE_WEIGHT_BPS: Record<string, number> = {
  NVDAX: 3000,
  QQQX: 2000,
  SPYX: 2000,
  TSLAX: 3000,
};
const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];

// Sell half when the trailing 60-bar return falls under this (bps)...
const DIP_BPS = -50;
// ...and buy a full core weight back once it has recovered above this (bps).
const RECOVER_BPS = -20;
// Bars of history a 60-minute return needs (current bar + 60 bars back).
const LOOKBACK_BARS = 60;
// Slippage allowance on every order, in bps from the latest close. The dev
// window's largest 1-minute open-vs-previous-close move was 43 bps.
const MAX_SLIPPAGE_BPS = 200;
// Minimum notional for a buy, in micro-USDC ($1).
const MIN_NOTIONAL = 1_000_000n;

// Per-symbol close history, newest last. A close is recorded only on a batch
// that actually carries a bar for the symbol, so a missing minute does not
// compress the lookback.
const closes: Record<string, bigint[]> = {};
// Whether the core position for a symbol has been bought yet.
const coreBought = new Set<string>();
// Whether the core position is whole ("full") or halved by a dip sale ("half").
const mode: Record<string, 'full' | 'half'> = {};

for (const s of SYMBOLS) {
  closes[s] = [];
  mode[s] = 'full';
}

/** Trailing LOOKBACK-bars return of a symbol, in basis points, or null. */
function trailingReturnBps(symbol: string): number | null {
  const hist = closes[symbol];
  if (hist.length <= LOOKBACK_BARS) return null;
  const now = hist[hist.length - 1];
  const back = hist[hist.length - 1 - LOOKBACK_BARS];
  if (back === 0n) return null;
  return (Number(now) / Number(back) - 1) * 10000;
}

/** Buy `notional` micro-USDC of a symbol, capped by the position cap and cash. */
function cappedBuy(
  state: BarsState,
  symbol: string,
  notional: bigint,
  cashLeft: bigint,
): { order: OrderInput; spent: bigint } | null {
  const room = state.weightRoom(symbol);
  let amount = notional;
  if (amount > room) amount = room;
  if (amount > cashLeft) amount = cashLeft;
  if (amount < MIN_NOTIONAL) return null;
  return {
    order: {
      side: 'buy',
      symbol,
      notional_quote_units: amount,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    },
    spent: amount,
  };
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Record every bar this batch carries, warm-up batches included: they are
    // real bars before the window and seed the 60-bar lookback.
    for (const bar of batch.bars) {
      if (SYMBOLS.includes(bar.symbol)) closes[bar.symbol].push(BigInt(bar.c));
    }
    // Warm-up batches are for building history only; any order on one is
    // rejected, so trade nothing until the scored window starts.
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    let cashLeft = state.cash;

    for (const symbol of SYMBOLS) {
      const close = state.close(symbol);
      if (close === null) continue; // No bar for this asset yet: nothing to do.

      // First tradable batch with a price: buy the core for this asset.
      if (!coreBought.has(symbol)) {
        const weight = BigInt(CORE_WEIGHT_BPS[symbol]);
        const target = (weight * state.equity) / 10000n;
        const buy = cappedBuy(state, symbol, target, cashLeft);
        if (buy !== null) {
          orders.push(buy.order);
          cashLeft -= buy.spent;
          coreBought.add(symbol);
        }
        continue;
      }

      const held = state.positions.get(symbol);
      if (held === undefined || held.qty === 0n) continue;
      const ret = trailingReturnBps(symbol);
      if (ret === null) continue;

      if (mode[symbol] === 'full' && ret < DIP_BPS) {
        // Dip: sell half the position. Half of a core position is far above
        // the $1 minimum notional; if the holding ever shrank to dust, the
        // whole remainder goes instead (an emptying sale has no minimum).
        const halfQty = held.qty / 2n;
        const halfValue = state.value(symbol, halfQty);
        if (halfValue >= MIN_NOTIONAL) {
          orders.push({
            side: 'sell',
            symbol,
            qty: halfQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        } else {
          orders.push({
            side: 'sell',
            symbol,
            qty: held.qty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
        mode[symbol] = 'half';
      } else if (mode[symbol] === 'half' && ret > RECOVER_BPS) {
        // Recovery: buy a full core weight back. Cash freed by other assets'
        // dip sales lets this pyramid the position toward the 50% cap.
        const weight = BigInt(CORE_WEIGHT_BPS[symbol]);
        const target = (weight * state.equity) / 10000n;
        const buy = cappedBuy(state, symbol, target, cashLeft);
        if (buy !== null) {
          orders.push(buy.order);
          cashLeft -= buy.spent;
          mode[symbol] = 'full';
        }
      }
    }

    return orders;
  },
});
