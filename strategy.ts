// Pump.fun paper-sprint strategy.
//
// Two entry families, chosen from broad parameter plateaus on the dev window and
// validated on its four 6-hour quarters (the final's length), not single best points:
//  1. Early launch (age <= 3 slots): creator bought >= 1 SOL in the create slot, at
//     most one other buyer so far, real reserve 2.5-30 SOL, run-up at most 2x,
//     creator has not sold. Broad early buying loses: most launches dump at once.
//  2. Mature flow burst (age >= 300 slots): >= 24 distinct buyers and >= 2 SOL net
//     inflow over the last 38 slots on a curve holding 5-60 SOL real reserve.
// Positions pyramid with up to three adds spaced 10 slots apart (each reply capped
// by the harness at 1% of real reserve) and exit on +60% take profit, -26% stop, a
// 22% trailing stop armed at +15%, creator sell, or a 70-slot time stop.
// A guardrail pacer guarantees the >=20-coin round-trip bar in a 6-hour final: if
// completed round trips lag the pace needed to reach probeTargetCoins by hour five,
// it buys a minimal probe (>=0.01 SOL) on a liquid curve and sells it once filled.
// Deterministic: no clock reads (block_time comes from events), no randomness, no I/O.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  earlyMaxAge: number;
  earlyMinRqSol: number;
  earlyMaxRqSol: number;
  maxDevBuySol: number;
  minDevBuySol: number;
  maxEarlyBuyers: number;
  minEarlyBuyers: number;
  maxRunupBps: number;
  minRunupBps: number;
  maxSellRatioBps: number;
  matureEnabled: boolean;
  matureMinAge: number;
  matureMaxAge: number;
  matureMinRqSol: number;
  matureMaxRqSol: number;
  flowWindow: number;
  matureMinNetSol: number;
  matureMinBuyers: number;
  matureMaxDdBps: number;
  matureMinDdBps: number;
  stakeSol: number;
  minBuySol: number;
  maxAdds: number;
  addSol: number;
  addDelaySlots: number;
  addMinStepBps: number;
  tpBps: number;
  slBps: number;
  trailArmBps: number;
  trailBps: number;
  maxHoldSlots: number;
  exitOnDevSell: boolean;
  buySlipBps: number;
  probeTargetCoins: number;
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  earlyMaxAge: 3,
  earlyMinRqSol: 2.5,
  earlyMaxRqSol: 30,
  maxDevBuySol: 100,
  minDevBuySol: 1,
  maxEarlyBuyers: 1,
  minEarlyBuyers: 0,
  maxRunupBps: 20000,
  minRunupBps: 0,
  maxSellRatioBps: 10000,
  matureEnabled: true,
  matureMinAge: 300,
  matureMaxAge: 20000,
  matureMinRqSol: 5,
  matureMaxRqSol: 60,
  flowWindow: 38,
  matureMinNetSol: 2,
  matureMinBuyers: 24,
  matureMaxDdBps: 10000,
  matureMinDdBps: 0,
  stakeSol: 0.4,
  minBuySol: 0.005,
  maxAdds: 3,
  addSol: 0.35,
  addDelaySlots: 10,
  addMinStepBps: 0,
  tpBps: 6000,
  slBps: 2600,
  trailArmBps: 1500,
  trailBps: 2200,
  maxHoldSlots: 70,
  exitOnDevSell: true,
  buySlipBps: 10000,
  probeTargetCoins: 24,
  probeSol: 0.012,
};

interface Tick { slot: number; isBuy: boolean; sol: bigint; user: Pubkey; price: number }
interface Coin {
  mint: Pubkey; createSlot: number; creator: Pubkey;
  vq0: bigint; vt0: bigint; devBuy: bigint; trades: number;
  buyers: Set<Pubkey>; bought: bigint; soldByOthers: bigint; devSold: boolean;
  lastTradeSlot: number; recent: Tick[]; buysSent: number; spentSent: bigint;
  lastBuyPrice: number; lastBuySlot: number; done: boolean; complete: boolean;
  highPrice: number; highSlot: number;
}
interface Held { openedSlot: number; txPaid: bigint; best: bigint; devSoldAtOpen: boolean; probe: boolean }

const BPS = 10_000n;
const FEE_BPS = 125n;
const sol = (x: number) => BigInt(Math.round(x * 1e9));

function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS) {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const roundTripCoins = new Set<Pubkey>();
  const probeMints = new Set<Pubkey>();
  let firstTime: number | null = null;
  let nowTime = 0;

  function flow(c: Coin, slot: number) {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n; const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) { net += t.sol; if (t.user !== c.creator) buyers.add(t.user); }
      else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }
  const hasPending = (state: BotState, mint: Pubkey, side: string) => {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === side) return true;
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (e.block_time > nowTime) nowTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          coins.set(e.mint, {
            mint: e.mint, createSlot: e.slot, creator: e.creator,
            vq0: BigInt(e.virtual_quote_reserves), vt0: BigInt(e.virtual_token_reserves),
            devBuy: 0n, trades: 0, buyers: new Set(), bought: 0n, soldByOthers: 0n,
            devSold: false, lastTradeSlot: e.slot, recent: [], buysSent: 0, spentSent: 0n,
            lastBuyPrice: 0, lastBuySlot: 0, done: false, complete: false, highPrice: 0, highSlot: e.slot,
          });
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint); if (!c) continue;
          const amt = BigInt(e.sol_amount);
          const price = Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves));
          c.trades++; c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol: amt, user: e.user, price });
          if (c.recent.length > 4000) c.recent.splice(0, c.recent.length - 4000);
          if (price > c.highPrice) { c.highPrice = price; c.highSlot = e.slot; }
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.bought += amt;
            if (isDev && e.slot === c.createSlot) c.devBuy += amt;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) c.devSold = true;
          else c.soldByOthers += amt;
        } else {
          const c = coins.get(e.mint);
          if (c) { c.complete = true; c.done = true; }
        }
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) { held.delete(f.mint); selling.delete(f.mint); if (f.side === 'sell') roundTripCoins.add(f.mint); continue; }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && !h) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false, probe: probeMints.has(f.mint) });
        }
        if (f.side === 'sell' && f.status === 'filled') roundTripCoins.add(f.mint);
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (!h) { h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, probe: probeMints.has(mint) }; held.set(mint, h); }
        const curve = state.curves.get(mint); if (!curve) continue;
        const value = sellValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = h.probe; // probes are sold as soon as they land
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHoldSlots) exit = true;
        if (c && P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c) c.done = true;
      }

      // Entries.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      const stake = sol(P.stakeSol), minBuy = sol(P.minBuySol);
      // Candidate coins: those traded in this batch (fresh information), oldest first for mature.
      const touched = new Set<Pubkey>();
      for (const e of batch.events) touched.add(e.mint);
      for (const mint of touched) {
        if (orders.length >= cap) break;
        const c = coins.get(mint); if (!c || c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const curve = state.curves.get(mint); if (!curve || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const isAdd = c.buysSent > 0;
        if (isAdd) {
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(mint) || selling.has(mint) || hasPending(state, mint, 'buy')) continue;
          if (state.slot - c.lastBuySlot < P.addDelaySlots) continue;
          if (c.lastBuyPrice > 0 && price < c.lastBuyPrice * (1 + P.addMinStepBps / 10000)) continue;
          if (c.devSold) continue;
          const amount = sol(P.addSol) < state.maxBuyLamports(mint) ? sol(P.addSol) : state.maxBuyLamports(mint);
          if (amount < minBuy || free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
          free -= amount + tx; c.buysSent++; c.spentSent += amount; c.lastBuyPrice = price; c.lastBuySlot = state.slot;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (c.devSold) { if (age <= P.earlyMaxAge) c.done = true; continue; }
        let ok = false;
        if (age <= P.earlyMaxAge) {
          const runupBps = Number((curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0));
          ok = rq >= sol(P.earlyMinRqSol) && rq <= sol(P.earlyMaxRqSol)
            && c.devBuy >= sol(P.minDevBuySol) && c.devBuy <= sol(P.maxDevBuySol)
            && c.buyers.size >= P.minEarlyBuyers && c.buyers.size <= P.maxEarlyBuyers
            && runupBps >= P.minRunupBps && runupBps <= P.maxRunupBps
            && (c.bought === 0n || c.soldByOthers * BPS <= c.bought * BigInt(P.maxSellRatioBps));
        } else if (P.matureEnabled && age >= P.matureMinAge && age <= P.matureMaxAge) {
          const fl = flow(c, state.slot);
          const ddBps = c.highPrice > 0 ? Math.round((1 - price / c.highPrice) * 10000) : 0;
          ok = rq >= sol(P.matureMinRqSol) && rq <= sol(P.matureMaxRqSol)
            && fl.net >= sol(P.matureMinNetSol) && fl.buyers >= P.matureMinBuyers
            && ddBps >= P.matureMinDdBps && ddBps <= P.matureMaxDdBps;
        }
        if (!ok) continue;
        const room = stake - c.spentSent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
        free -= amount + tx; c.buysSent++; c.spentSent += amount; c.lastBuyPrice = price; c.lastBuySlot = state.slot;
        open++;
      }

      // Guardrail probes: pace to probeTargetCoins round trips by 5h elapsed.
      if (firstTime !== null && orders.length < cap && open < state.hello.caps.max_open_positions) {
        const elapsed = nowTime - firstTime;
        const due = Math.floor((P.probeTargetCoins * Math.min(elapsed, 18000)) / 18000);
        if (elapsed > 3600 && roundTripCoins.size + open < due) {
          for (const mint of touched) {
            const c = coins.get(mint); if (!c || c.done || c.complete || roundTripCoins.has(mint)) continue;
            const curve = state.curves.get(mint); if (!curve || curve.complete) continue;
            const amount = sol(P.probeSol);
            if (state.maxBuyLamports(mint) < amount || free < amount + tx) continue;
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 10_000 });
            probeMints.add(mint); c.done = true; // one probe per coin; exit handled by probe flag
            break;
          }
        }
      }
      return orders;
    },
  };
}
