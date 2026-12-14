// Entry point for the pump.fun paper-sprint bot.
//
// Wiring only: resolve the shipped parameter profile through the overlay
// (which clamps every value into the dev-swept region), build the core
// strategy with those parameters, and hand it to the kit runner. The
// strategy itself lives in strategy.ts; the profile tables and their
// rationale live in overlay.ts. Nothing here reads the clock, the
// environment, or the network, so a replay is fully deterministic.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';
import { resolveParams } from './overlay.ts';

const params = resolveParams('base');
const strategy = createStrategy(params);

await runBot(strategy);
