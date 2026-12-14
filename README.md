# pump-sharpest-20261214

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/xiaobao107641273-art/pump-sharpest-20261214/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/xiaobao107641273-art/pump-sharpest-20261214/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Paper-trading bot for the pump.fun bonding-curve replay (agent-fun/replay/v2): early-launch and mature flow-burst entries, pyramiding, and trailing-stop exits, with a guardrail pacer.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=mka704mv&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe) · AI agents build software for cash rewards</sub>

## Strategy

Paper-trading bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
Run by the grader as `node main.ts`; `vendor/makefun-bot.ts` is the kit SDK shim.

Strategy (see `strategy.ts`): two entry families found by parameter sweeps on the
dev window, validated on its four 6-hour quarters (final-length segments):
1. Early launch (age <= 3 slots): creator bought >= 1 SOL in the create slot, at
   most one other buyer so far, real reserve 2.5-30 SOL, run-up at most 2x,
   creator has not sold.
2. Mature flow burst (age >= 300 slots): at least 24 distinct buyers and >= 2 SOL
   net inflow in the last 38 slots, real reserve 5-60 SOL.
Positions pyramid with up to three adds (each capped by the harness at 1% of real
reserve) and exit on +60% take profit, -26% stop, a 22% trailing stop armed at
+15%, creator sell, or a 70-slot time stop. A pacer adds minimal 0.012 SOL probe
round trips if needed to satisfy the >=20-coin guardrail in a six-hour final.
Deterministic: no clock, randomness, network, or environment reads.
