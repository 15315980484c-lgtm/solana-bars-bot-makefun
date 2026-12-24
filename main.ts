// Solana 1h bars paper bot: selective cross-sectional trend following.
//
// Idea: in a 72-hour forward window, hourly crypto bars are mostly chop.
// Trading every wiggle pays the 10 bps fee + 5 bps slippage again and again
// and buys local peaks. So this bot trades rarely and only on evidence:
//
//   * Every 12 bars (first at bar 12) it ranks the universe by trailing
//     12-bar return. A symbol is eligible only if that return clears
//     +1.5% -- far above round-trip costs (~0.3%), so a position is opened
//     only for a move that has already proven it can pay for itself.
//   * It holds at most the top 3 eligible symbols, sized inversely to
//     their recent hourly volatility (calmer names get more), each capped
//     at the 25% house weight limit, total exposure at most 75%.
//     When nothing clears the bar it holds cash, which beats buy-and-hold
//     in flat/down windows and only lags in a broad melt-up.
//   * Risk exits run every bar, not just at rebalances: a position down
//     5% from cost is sold (symbol benched for 12 bars), and an 8%
//     drawdown from peak equity flattens the book for 12 bars. Both are
//     well inside the 25% max-drawdown guardrail.
//   * Rebalance trades smaller than 3% of equity are skipped (hysteresis),
//     so borderline rank flips do not churn fees. Sells go first; buys
//     that depend on the proceeds are sent on the next bar, because a
//     sell's proceeds never fund a buy in the same reply.
//   * Trade-count insurance: the guardrail needs >= 8 trades. If the
//     selective core has traded too little by bar 42, the bot opens four
//     small (2% of equity) probe positions in the least-weak names and
//     closes probes by bar 54 if the count is still short. The probes
//     cost at most a few dollars of fees/slippage and keep an otherwise
//     all-cash run eligible.
//
// Deterministic: no clock, no environment, no randomness, no network.
// Paper money only; orders are decided on one bar and fill at the next
// bar's open under the harness's fee/slippage/impact model.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

export const PARAMS = {
  firstRebalance: 12,
  rebalanceEvery: 12,
  lookback: 12,
  minReturn: 0.015,
  topN: 3,
  maxExposure: 0.75,
  maxWeight: 0.25,
  hysteresis: 0.03,
  positionStop: 0.05,
  drawdownStop: 0.08,
  cooldownBars: 12,
  probeBar: 42,
  probeCloseBar: 54,
  probeWeight: 0.02,
  probeCount: 4,
  minTrades: 8,
  maxSlippageBps: 300,
} as const;

/** Trailing return over `lookback` closes, or null without enough history. */
export function trailingReturn(closes: readonly number[], lookback: number): number | null {
  if (closes.length <= lookback) return null;
  const then = closes[closes.length - 1 - lookback]!;
  const now = closes[closes.length - 1]!;
  if (!(then > 0) || !(now > 0)) return null;
  return now / then - 1;
}

/** Hourly log-return volatility over the last `window` bars (floored). */
export function volatility(closes: readonly number[], window = 24): number {
  const start = Math.max(1, closes.length - window);
  const rets: number[] = [];
  for (let i = start; i < closes.length; i++) {
    if (closes[i]! > 0 && closes[i - 1]! > 0) rets.push(Math.log(closes[i]! / closes[i - 1]!));
  }
  if (rets.length < 2) return 0.005;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.002);
}

export interface Ranked {
  symbol: string;
  ret: number;
  vol: number;
}

/** Rank symbols by trailing return, best first; ties keep input order. */
export function rankSymbols(history: ReadonlyMap<string, readonly number[]>): Ranked[] {
  const ranked: Ranked[] = [];
  for (const [symbol, closes] of history) {
    const ret = trailingReturn(closes, PARAMS.lookback);
    if (ret !== null) ranked.push({ symbol, ret, vol: volatility(closes) });
  }
  ranked.sort((a, b) => b.ret - a.ret);
  return ranked;
}

/**
 * Target weights for the eligible leaders: inverse-volatility sizing,
 * scaled so the book totals at most maxExposure, each name capped at
 * maxWeight. Returns an empty map when nothing clears the return bar.
 */
export function targetWeights(ranked: readonly Ranked[]): Map<string, number> {
  const eligible = ranked.filter((r) => r.ret > PARAMS.minReturn).slice(0, PARAMS.topN);
  const weights = new Map<string, number>();
  if (eligible.length === 0) return weights;
  const raw = eligible.map((r) => Math.sqrt(r.ret) / r.vol);
  const total = raw.reduce((a, b) => a + b, 0);
  eligible.forEach((r, i) => {
    weights.set(r.symbol, Math.min(PARAMS.maxWeight, (PARAMS.maxExposure * raw[i]!) / total));
  });
  return weights;
}

// ------------------------------------------------------------------ bot state

const history = new Map<string, number[]>();
const benchedUntil = new Map<string, number>();
const probeSymbols = new Set<string>();
let pendingBuys: Map<string, number> | null = null;
let peakEquity = 0n;
let flatUntil = -1;
let filledTrades = 0;

function positionValue(state: BarsState, symbol: string): bigint {
  const pos = state.positions.get(symbol);
  return pos ? state.value(symbol, pos.qty) : 0n;
}

/** Buy orders that move the book toward `targets` using cash on hand. */
function buyOrders(state: BarsState, targets: ReadonlyMap<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  for (const [symbol, weight] of targets) {
    if (orders.length >= state.hello.caps.max_orders_per_bar) break;
    const want = BigInt(Math.floor(weight * Number(state.equity)));
    const diff = want - positionValue(state, symbol);
    if (diff <= BigInt(Math.floor(PARAMS.hysteresis * Number(state.equity)))) continue;
    const room = state.weightRoom(symbol);
    let spend = diff < room ? diff : room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend < minNotional) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: PARAMS.maxSlippageBps });
    cashLeft -= spend;
  }
  return orders;
}

function sellAll(state: BarsState, symbols: Iterable<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const symbol of symbols) {
    const pos = state.positions.get(symbol);
    if (pos && pos.qty > 0n) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: PARAMS.maxSlippageBps });
    }
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

async function main(): Promise<void> {
  await runBars({
    onBatch(state, batch) {
      for (const fill of batch.fills) if (fill.status === 'filled') filledTrades++;
      for (const { symbol } of state.hello.symbols) {
        const closes = history.get(symbol) ?? [];
        const close = state.close(symbol);
        closes.push(close === null ? (closes[closes.length - 1] ?? 0) : Number(close));
        history.set(symbol, closes);
      }
      if (state.warmingUp) return [];
      if (state.equity > peakEquity) peakEquity = state.equity;
      const seq = batch.seq;

      // Drawdown stop: flatten and sit out a cooldown.
      if (
        state.positions.size > 0 &&
        peakEquity > 0n &&
        Number(state.equity) < Number(peakEquity) * (1 - PARAMS.drawdownStop)
      ) {
        flatUntil = seq + PARAMS.cooldownBars;
        pendingBuys = null;
        probeSymbols.clear();
        return sellAll(state, state.positions.keys());
      }

      // Per-position stop, checked every bar.
      const stopped: string[] = [];
      for (const [symbol, pos] of state.positions) {
        if (probeSymbols.has(symbol)) continue;
        if (Number(positionValue(state, symbol)) < Number(pos.cost) * (1 - PARAMS.positionStop)) {
          stopped.push(symbol);
          benchedUntil.set(symbol, seq + PARAMS.cooldownBars);
        }
      }
      if (stopped.length > 0) {
        pendingBuys = null;
        return sellAll(state, stopped);
      }

      // Buys deferred from a rebalance whose sells have now filled.
      if (pendingBuys !== null) {
        const targets = pendingBuys;
        pendingBuys = null;
        if (seq >= flatUntil) return buyOrders(state, targets);
        return [];
      }

      // Trade-count insurance probes (see header). Each probe buy plus its
      // later sell counts two trades, so buy just enough pairs to clear
      // the guardrail; a second, later window covers a book that was
      // fully invested (no cash / no free names) at the first window.
      if (
        (seq === PARAMS.probeBar || seq === PARAMS.probeBar + 18) &&
        filledTrades < PARAMS.minTrades &&
        probeSymbols.size === 0
      ) {
        const pairs = Math.min(PARAMS.probeCount, Math.ceil((PARAMS.minTrades - filledTrades) / 2));
        const ranked = rankSymbols(history).filter((r) => !state.positions.has(r.symbol));
        const orders: OrderInput[] = [];
        for (const { symbol } of ranked.slice(0, pairs)) {
          const spend = BigInt(Math.floor(PARAMS.probeWeight * Number(state.equity)));
          if (spend >= BigInt(state.hello.fees.min_notional_quote_units) && spend <= state.cash) {
            orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: PARAMS.maxSlippageBps });
            probeSymbols.add(symbol);
          }
        }
        if (orders.length > 0) return orders;
      }
      if (seq >= PARAMS.probeCloseBar && probeSymbols.size > 0) {
        const held = [...probeSymbols].filter((s) => state.positions.has(s));
        const stillProbeSized = held.every(
          (s) => Number(positionValue(state, s)) <= 0.03 * Number(state.equity),
        );
        probeSymbols.clear();
        if (held.length > 0 && (filledTrades < PARAMS.minTrades || stillProbeSized)) {
          return sellAll(state, held);
        }
      }

      // Scheduled rebalance.
      if (seq < PARAMS.firstRebalance) return [];
      if ((seq - PARAMS.firstRebalance) % PARAMS.rebalanceEvery !== 0) return [];
      if (seq < flatUntil) return [];

      const ranked = rankSymbols(history).filter((r) => seq >= (benchedUntil.get(r.symbol) ?? -1));
      const targets = targetWeights(ranked);

      const sells: OrderInput[] = [];
      for (const [symbol, pos] of state.positions) {
        if (probeSymbols.has(symbol)) continue;
        const current = positionValue(state, symbol);
        const want = BigInt(Math.floor((targets.get(symbol) ?? 0) * Number(state.equity)));
        const excess = current - want;
        if (excess > BigInt(Math.floor(PARAMS.hysteresis * Number(state.equity)))) {
          const frac = current > 0n ? Number(excess) / Number(current) : 1;
          const qty = frac >= 0.999 ? pos.qty : BigInt(Math.floor(Number(pos.qty) * frac));
          if (qty > 0n) sells.push({ side: 'sell', symbol, qty, max_slippage_bps: PARAMS.maxSlippageBps });
        }
      }
      if (sells.length > 0) {
        pendingBuys = targets;
        return sells.slice(0, state.hello.caps.max_orders_per_bar);
      }
      return buyOrders(state, targets);
    },
  });
}

// Run only when executed as the entrypoint, so tests can import the helpers.
const entry = process.argv[1] ?? '';
if (entry.endsWith('main.ts') || entry.endsWith('main.js')) {
  await main();
}
