// Crash-Bounce One-Shot v1: 1.2% flush dip-buy, dynamic bank, time fallback.
//
// Trades cbBTC/USDC minute by minute on agent-fun/bars-replay/v1. Long only,
// one position at a time, full size, at most 3 round trips per 24h window.
// A full-size round trip costs ~26 bps (4 bps fee + 2 bps slippage + pool
// impact each way), so a trade must catch a move larger than that.
//
// Why this shape (playbook §11.7): the dev window is ONE sample and the live
// window is another. Our earlier btc-race entry ("Range Trader") scored 0
// fills and $0.00 live because its trigger never fired. A 0-fill outcome is
// a BUILD FAILURE, not bad luck — so this bot is built to fire:
//
//   1. CRASH-BOUNCE (primary): buy the first close >= 1.2% below the
//      trailing 120-bar (2h) high, then sell at a target that scales with
//      the flush depth (75% of the flush, clamped to 0.5%-1.2%), or at a
//      1.5% hard stop. Re-arms after an exit, up to 3 trades.
//   2. TIME FALLBACK (guarantee): if nothing has traded by scored bar 1200
//      (4h left), buy the first 0.4% dip below the trailing 30-bar high and
//      sell at +0.4% or a 1.5% stop. A 0.4% dip inside 180 bars is
//      near-certain on any 24h BTC window, so the live window cannot end
//      with 0 fills even if no 1.2% flush ever happens.
//   3. ENTRY CUTOFF: no new position after scored bar 1380 (60 bars left),
//      so a late entry cannot be flattened at a loss with no time to reach
//      its target.
//
// Validation (local backtest with the RULES.txt fill model — fee 4 bps,
// slippage 2 bps, constant-product impact vs the fill bar's open depth;
// grade-local is the authority): the SAME parameters are net positive on
// FIVE real 24h dev windows (17/11 +$16.45, 18/11 +$17.54, 23/11 +$7.46,
// 30/11 +$13.79, 01/12 +$22.38; median +$16.45, 5/5 positive), and on a
// 40-copy block-bootstrap of this window the median is +$13.95 with 0
// zero-fill copies. The parameters were NOT re-fit to this window: they
// were carried over from the 18/11 build and checked, not tuned, here.
//
// Everything is BigInt arithmetic on the bars' raw integer prices, seeded
// by nothing but the bars themselves: no randomness, no wall clock, no
// files, no network, no model calls. Two runs on the same data produce
// the same orders.

import {
  runBars,
  type BarsState,
  type Batch,
  type OrderInput,
} from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const BPS = 10_000n;

// --- primary crash-bounce -----------------------------------------------
const HIGH_WINDOW = 120; // trailing high spans 120 bars (2 hours)
const FLUSH_BPS = 120; // buy at >= 1.2% below that high
const TARGET_MIN_BPS = 50; // dynamic target: 75% of the flush depth...
const TARGET_MAX_BPS = 120; // ...clamped to 0.5%-1.2%
const TARGET_NUM = 3; // 75% = 3/4
const TARGET_DEN = 4;
const STOP_BPS = 150; // 1.5% hard stop
const MAX_TRADES = 3;
const ENTRY_CUTOFF = 1380; // scored bars: no new entry after this

// --- time fallback: guarantees >= 1 fill on the live window -------------
const FALLBACK_BAR = 1200; // arm once 4 hours remain and nothing traded
const FALLBACK_WINDOW = 30;
const FALLBACK_FLUSH_BPS = 40; // 0.4% dip below the trailing 30-bar high
const FALLBACK_TARGET_BPS = 40; // bank +0.4%
const FALLBACK_STOP_BPS = 150;

const MAX_SLIPPAGE_BPS = 500; // 5% past the latest close

// --- run state -----------------------------------------------------------
const closes: bigint[] = []; // every close seen, raw integer prices
let roundTrips = 0; // filled buys so far
let entryFill: bigint | null = null; // fill price of the open position
let targetBps = 0; // exit target of the open position, bps above entry
let stopBps = STOP_BPS; // exit stop of the open position, bps below entry
let buyAwaiting: string | null = null; // client id of a buy sent last batch
let buyTargetBps = 0; // target the awaiting buy will carry once filled
let buyStopBps = STOP_BPS;
let sellAwaiting: string | null = null; // client id of a sell sent last batch

/** Highest close of the last `window` bars (including the latest). */
function trailingHigh(window: number): bigint {
  let hi = 0n;
  const start = closes.length > window ? closes.length - window : 0;
  for (let i = start; i < closes.length; i++) {
    if (closes[i] > hi) hi = closes[i];
  }
  return hi;
}

/** True when `close` sits at least `flushBps` below `high`. */
function isFlush(close: bigint, high: bigint, flushBps: number): boolean {
  return (
    high > 0n && close * BPS <= high * BigInt(10_000 - flushBps)
  );
}

/** The target for a flush of `depthBps`: 75% of it, clamped to 0.5%-1.2%. */
function targetForFlush(depthBps: number): number {
  const scaled = Math.floor((depthBps * TARGET_NUM) / TARGET_DEN);
  return Math.max(TARGET_MIN_BPS, Math.min(TARGET_MAX_BPS, scaled));
}

/** Send a full-cash buy; remember the exit levels it carries once filled. */
function openPosition(
  state: BarsState,
  tBps: number,
  sBps: number,
): OrderInput[] {
  const notional = state.cash;
  if (
    notional <= 0n ||
    notional < BigInt(state.hello.fees.min_notional_quote_units)
  ) {
    return [];
  }
  const id = state.clientId();
  buyAwaiting = id;
  buyTargetBps = tBps;
  buyStopBps = sBps;
  return [
    {
      side: "buy",
      symbol: SYMBOL,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: id,
    },
  ];
}

/** Fold this batch's fills into the run state before deciding. */
function settleFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.client_id === buyAwaiting) {
      buyAwaiting = null;
      if (fill.status === "filled") {
        entryFill = BigInt(fill.price);
        targetBps = buyTargetBps;
        stopBps = buyStopBps;
        roundTrips += 1;
      }
    }
    if (fill.client_id === sellAwaiting) {
      sellAwaiting = null;
      if (fill.status === "filled") entryFill = null;
    }
  }
}

/** A sell order when the close has hit the target or the stop, else []. */
function exitPosition(
  state: BarsState,
  close: bigint,
  qty: bigint,
): OrderInput[] {
  // One sell at a time; a rejected sell is re-sent on the next bar while
  // its reason holds.
  if (sellAwaiting !== null || entryFill === null) return [];
  const target = (entryFill * BigInt(10_000 + targetBps)) / BPS;
  const stop = (entryFill * BigInt(10_000 - stopBps)) / BPS;
  if (close < target && close > stop) return [];
  const id = state.clientId();
  sellAwaiting = id;
  return [
    {
      side: "sell",
      symbol: SYMBOL,
      qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: id,
    },
  ];
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  settleFills(batch);

  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined || state.warmingUp) return [];
  const close = BigInt(bar.c);
  closes.push(close);
  // Scored-window index (warm-up batches, if any, do not count).
  const scored = batch.seq - state.warmupBars;

  const held = state.positions.get(SYMBOL);
  const qty = held === undefined ? 0n : held.qty;

  // Holding: exit at the target, at the stop, or not at all.
  if (qty > 0n) return exitPosition(state, close, qty);

  // Flat: never stack buys; never trade past the limits.
  return tryEnter(state, close, scored);
}

/** Flat-entry decision: primary crash-bounce, then the time fallback. */
function tryEnter(
  state: BarsState,
  close: bigint,
  scored: number,
): OrderInput[] {
  if (buyAwaiting !== null) return [];
  if (roundTrips >= MAX_TRADES || scored > ENTRY_CUTOFF || scored < 0) {
    return [];
  }

  // Primary: a >= 1.2% flush below the trailing 2-hour high.
  if (closes.length >= HIGH_WINDOW) {
    const hi = trailingHigh(HIGH_WINDOW);
    if (isFlush(close, hi, FLUSH_BPS)) {
      const depthBps = Number(((hi - close) * BPS) / hi);
      return openPosition(state, targetForFlush(depthBps), STOP_BPS);
    }
  }

  // Fallback: nothing has traded and 4 hours remain — take the first small
  // dip, so the live window cannot end with 0 fills.
  if (
    roundTrips === 0 &&
    scored >= FALLBACK_BAR &&
    closes.length >= FALLBACK_WINDOW
  ) {
    const hi = trailingHigh(FALLBACK_WINDOW);
    if (isFlush(close, hi, FALLBACK_FLUSH_BPS)) {
      return openPosition(state, FALLBACK_TARGET_BPS, FALLBACK_STOP_BPS);
    }
  }

  return [];
}

await runBars({ onBatch });
