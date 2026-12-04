# 📡 Cascade — Solana Perps Risk Radar

**Live liquidation-risk radar for Solana perpetual markets.**

Liquidations cascade when positioning gets crowded. Cascade watches every perpetual
market on [Drift Protocol](https://www.drift.trade) (Solana's largest perps venue) —
funding-rate extremes, open-interest skew, mark/oracle basis — and flags the markets
where a cascade is most likely to start.

🔗 **Live demo:** https://yuzhou69.github.io/cascade-risk-radar/
📹 Demo video: _(link added in the hackathon submission)_

Built for the Solana Foundation **Perps and Prediction Markets Hackathon**
(main track, Dec 1–8 2026).

## What it does

- **Market risk board** — every active Drift perp market with oracle price, mark price,
  basis, hourly funding for longs and shorts, funding APR for the crowded side, open
  interest, long/short skew, 24h volume, max leverage, user count, and a risk badge
  (NORMAL / ELEVATED / HIGH / EXTREME) computed from |funding| and |basis|.
- **Crowded-trade panels** — the five markets where longs pay the most funding
  (long-squeeze fuel) and where shorts pay the most (short-squeeze fuel).
- **Liquidation price calculator** — pick a market, side and leverage; get an estimated
  liquidation price using that market's own on-chain maintenance-margin ratio, plus the
  funding you would pay/receive per day at current rates.
- **Auto-refreshes every 30 seconds.** No backend, no accounts, no API keys.

## How it works — straight from the chain

There is no server and no indexer. The page itself:

1. Calls `getProgramAccounts` on a public Solana RPC for the Drift program
   (`dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH`), filtered by the `PerpMarket`
   account discriminator.
2. Downloads every `PerpMarket` account (~86 accounts, ~120 KB) and decodes the raw
   bytes **in your browser** with a small Borsh decoder (`decoder.js`) driven by a
   layout (`layout.js`) generated from the official Drift IDL
   (`@drift-labs/sdk` v2.156.0).
3. Converts protocol-fixed-point fields to human values:
   - prices: stored × 10⁶
   - funding: stored as a price-denominated rate (quote per base asset per hour);
     converted to an hourly percentage with the market's oracle price, mirroring the
     Drift program's own conversion (`getLastFundingBasis` in the official SDK):
     `pct/hr = raw / (oracleUsd × 10⁷)`
   - open interest: base-asset amounts × 10⁹, valued at the oracle price
   - max leverage: `10000 / marginRatioInitial` (the market's on-chain margin ratios)

**Decoder verification:** the in-browser decoder was checked field-by-field against
the official Drift SDK's account coder on all 86 mainnet `PerpMarket` accounts
(14 fields per market: status, oracle price, funding long/short, 24h-avg funding,
open interest long/short, 24h volume, mark TWAP, margin ratios, user count, name,
liquidation fees, max open interest) — **86/86 accounts, zero mismatches.**

### Why this is only practical on Solana

The entire risk state of every perp market on the venue fits in a single RPC call
that returns in about a second, and it settles on ~400 ms slots. That makes a
trustless risk tool like this possible as a *static web page*: the user's browser
is the indexer.

## Run it locally

No build step, no dependencies — just serve the folder:

```bash
npx serve .        # or: python3 -m http.server 8000
```

Then open the printed URL. (Opening `index.html` via `file://` will not work because
the page uses ES modules.)

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure and copy |
| `style.css` | Dark theme, no external assets |
| `app.js` | RPC fetching (with endpoint failover), derived risk metrics, rendering, calculator |
| `decoder.js` | Zero-dependency Borsh decoder |
| `layout.js` | `PerpMarket` account layout generated from the official Drift IDL |

## Notes & limitations

- Data freshness is bounded by the protocol's own on-chain update cadence (funding
  rates and TWAPs update when the protocol updates them, roughly hourly for funding).
- The liquidation calculator is a simplified single-position estimate using the
  market's maintenance-margin ratio; real liquidation prices depend on account-level
  health, position-size tiers and oracle movement.
- Non-active markets (settlement/delisted) are counted but hidden from the board.

## License

MIT — see `LICENSE`.
