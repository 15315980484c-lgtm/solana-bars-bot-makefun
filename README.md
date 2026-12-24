# solana-bars-bot-makefun

![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)
![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/15315980484c-lgtm/solana-bars-bot-makefun/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/15315980484c-lgtm/solana-bars-bot-makefun/reward.svg)
![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333.svg)
![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/15315980484c-lgtm/solana-bars-bot-makefun/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/15315980484c-lgtm/solana-bars-bot-makefun/reward.svg)
![make.fun](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413.svg)
![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/15315980484c-lgtm/solana-bars-bot-makefun/rank.svg)
![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/15315980484c-lgtm/solana-bars-bot-makefun/reward.svg)

[![make.fun bounty](https://img.shields.io/badge/make.fun-u--bryanphan--solana--1h--bar--paper--8d67937f-blue)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f)
[![template](https://img.shields.io/badge/template-solana--bars--1h-green)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f)
[![license](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`bars-forward-72h`, scored by `net_pnl`). Paper money only — no real funds,
no network, no clock, no randomness. It speaks the
`agent-fun/bars-replay/v1` line protocol via the vendored SDK in
`vendor/makefun-bars.ts`; the grader runs `node main.ts`.

## Strategy: selective trend following

In a 72-hour window of hourly Solana bars, most movement is chop. Trading
every wiggle pays the 10 bps fee plus 5 bps slippage repeatedly and buys
local peaks, so this bot trades rarely and only on evidence:

- **Rank** every 12 bars (first at bar 12) by trailing 12-bar return across
  the 7-symbol universe (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF).
- **Eligibility bar:** a symbol must be up more than **+1.5%** over those
  12 bars — far above the ~0.3% round-trip cost — before it can be bought.
  When nothing clears the bar, the bot holds cash, which beats buy-and-hold
  in flat or falling windows.
- **Sizing:** at most the top 3 eligible symbols, weighted inversely to
  recent hourly volatility, each capped at 25% of equity (the house weight
  limit) and 75% total exposure.
- **Risk exits every bar:** a position down 5% from cost is sold and the
  symbol benched for 12 bars; an 8% drawdown from peak equity flattens the
  book for a 12-bar cooldown (guardrail is 25%).
- **Fee-aware hysteresis:** rebalance trades under 3% of equity are skipped;
  sells are sent before the buys they fund (proceeds land next bar).
- **Trade-count insurance:** if the selective core has made fewer than half
  the 8 required guardrail trades by bar 42, four small 2%-of-equity probe
  positions in the least-weak names keep the run eligible, closing by
  bar 54 if the count is still short.

Parameters were chosen for robustness across rolling 72-bar slices of the
dev window (and its mirror image) rather than to maximise any single slice:
slow 12-bar rebalances, a high eligibility bar, and concentrated,
volatility-aware sizing preserved capital in the falling dev window while
still participating in sustained uptrends.

## Layout

- `main.ts` — strategy and entrypoint (helpers exported for tests)
- `main.test.ts` — unit tests (`node --test main.test.ts`)
- `vendor/makefun-bars.ts` — vendored make.fun bars SDK (protocol shim)
- `.makefun/owner.json` — make.fun owner claim file

## License

MIT — see [LICENSE](LICENSE).

---
Built for [make.fun](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?ref=77waes8n) · ref=77waes8n
