// Cascade — Solana Perps Risk Radar
// Fetches every Drift PerpMarket account straight from Solana mainnet via
// public JSON-RPC, decodes the raw bytes in-browser (decoder.js + layout.js),
// and renders funding / open-interest / basis risk. No backend, no API keys.

import { decodePerpMarket } from './decoder.js';
import { PERP_MARKET_DISCRIMINATOR } from './layout.js';

const DRIFT_PROGRAM = 'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH';
const RPCS = [
  'https://api.mainnet-beta.solana.com',
  'https://api.mainnet.solana.com',
  'https://solana-mainnet.g.alchemy.com/v2/demo',
  'https://solana.drpc.org',
];
const PRICE = 1e6;        // prices and funding-rate percents are stored x1e6
const BASE = 1e9;         // base asset amounts are stored x1e9
const QUOTE = 1e6;        // quote amounts / volumes are stored x1e6
const MARGIN_PRECISION = 10000;

const $ = (id) => document.getElementById(id);
const fmtUsd = (n) => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B'
  : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M'
  : n >= 1e3 ? '$' + (n / 1e3).toFixed(1) + 'K'
  : '$' + n.toFixed(2);
const fmtPrice = (n) => n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toFixed(6);
const fmtPct = (n, digits = 4) => (n > 0 ? '+' : '') + n.toFixed(digits) + '%';
const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58Encode = (bytes) => {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      const v = digits[j] * 256 + carry;
      digits[j] = v % 58;
      carry = Math.floor(v / 58);
    }
    while (carry > 0) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  return '1'.repeat(zeros) + digits.reverse().map((d) => B58_ALPHABET[d]).join('');
};
// Public RPC endpoints reject base64 memcmp filters (HTTP 400); the canonical
// form is a base58 memcmp with no encoding field (verified: returns 86 markets).
const discB58 = b58Encode(Uint8Array.from(PERP_MARKET_DISCRIMINATOR));

let markets = [];
let sortKey = 'oiUsd';
let sortDir = -1;
let rpcUsed = '';

async function rpcFetchMarkets() {
  const body = JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'getProgramAccounts',
    params: [DRIFT_PROGRAM, {
      encoding: 'base64', commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: discB58 } }],
    }],
  });
  let lastErr;
  for (const rpc of RPCS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      const res = await fetch(rpc, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || 'RPC error');
      rpcUsed = new URL(rpc).host;
      return json.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('all RPC endpoints failed');
}

function toMarket(acct) {
  const d = decodePerpMarket(b64ToBytes(acct.account.data[0]));
  const amm = d.amm;
  const name = new TextDecoder().decode(d.name).replace(/[\0 ]+$/g, '');
  const oracle = Number(amm.historicalOracleData.lastOraclePrice) / PRICE;
  const oracleTwap = Number(amm.historicalOracleData.lastOraclePriceTwap) / PRICE;
  const mark = Number(amm.lastMarkPriceTwap) / PRICE;
  const basis = oracleTwap > 0 ? (mark - oracleTwap) / oracleTwap * 100 : 0;
  // Stored funding is a price-denominated rate (quote per base asset per hour,
  // x1e6). Converted to an hourly percent with the oracle price, mirroring the
  // Drift program's own conversion (see getLastFundingBasis in the SDK):
  //   pct/hr = raw / (oracleUsd x 1e7). Positive: longs pay shorts.
  const oracleRef = Number(amm.lastFundingOracleTwap) > 0
    ? Number(amm.lastFundingOracleTwap) / PRICE : oracle;
  const toPct = (raw) => oracleRef > 0 ? Number(raw) / (oracleRef * 1e7) : 0;
  const rate = toPct(amm.lastFundingRateLong);
  const rateShort = toPct(amm.lastFundingRateShort);
  const avg24 = toPct(amm.last24hAvgFundingRate);
  const oiLongBase = Math.abs(Number(amm.baseAssetAmountLong)) / BASE;
  const oiShortBase = Math.abs(Number(amm.baseAssetAmountShort)) / BASE;
  const oiUsd = (oiLongBase + oiShortBase) * oracle;
  const skew = oiLongBase + oiShortBase > 0 ? oiLongBase / (oiLongBase + oiShortBase) : 0.5;
  const crowdedIsLong = oiLongBase >= oiShortBase;
  const crowdedPayPct = crowdedIsLong ? rate : -rateShort; // %/hr the crowded side pays
  const aprCrowded = crowdedPayPct * 24 * 365;
  let risk = 0; // 0 normal, 1 elevated, 2 high, 3 extreme
  const a = Math.abs(crowdedPayPct), b = Math.abs(basis);
  if (a >= 0.1 || b >= 2) risk = 3;
  else if (a >= 0.04 || b >= 1) risk = 2;
  else if (a >= 0.01 || b >= 0.5) risk = 1;
  return {
    name, status: d.status, marketIndex: d.marketIndex,
    oracle, mark, basis,
    fundingLong: rate, fundingShort: -rateShort, avg24,
    oiLongBase, oiShortBase, oiUsd, skew, crowdedIsLong, aprCrowded,
    vol: Number(amm.volume24h) / QUOTE,
    maxLev: d.marginRatioInitial > 0 ? MARGIN_PRECISION / d.marginRatioInitial : 0,
    mmr: d.marginRatioMaintenance / MARGIN_PRECISION,
    users: d.numberOfUsers, risk,
  };
}

const RISK_LABEL = ['NORMAL', 'ELEVATED', 'HIGH', 'EXTREME'];
const RISK_CLASS = ['normal', 'elevated', 'high', 'extreme'];

function render() {
  // overview
  const act = markets;
  const totOi = act.reduce((s, m) => s + m.oiUsd, 0);
  const totVol = act.reduce((s, m) => s + m.vol, 0);
  const extreme = act.filter((m) => m.risk === 3).length;
  const netSkew = act.reduce((s, m) => s + (m.oiLongBase - m.oiShortBase) * m.oracle, 0);
  $('ov-oi').textContent = fmtUsd(totOi);
  $('ov-vol').textContent = fmtUsd(totVol);
  $('ov-markets').textContent = act.length;
  $('ov-extreme').textContent = extreme;
  $('ov-skew').textContent = (netSkew >= 0 ? '+' : '−') + fmtUsd(Math.abs(netSkew)).slice(0) + (netSkew >= 0 ? ' long' : ' short');

  // board
  const rows = [...act].sort((x, y) => {
    const xv = x[sortKey], yv = y[sortKey];
    return (typeof xv === 'string' ? xv.localeCompare(yv) : xv - yv) * sortDir;
  });
  $('board-body').innerHTML = rows.map((m) => `<tr>
    <td><strong>${m.name}</strong></td>
    <td>${fmtPrice(m.oracle)}</td>
    <td>${fmtPrice(m.mark)}</td>
    <td class="${m.basis >= 0 ? 'pos' : 'neg'}">${fmtPct(m.basis, 3)}</td>
    <td class="${m.fundingLong >= 0 ? 'neg' : 'pos'}">${fmtPct(m.fundingLong)}</td>
    <td class="${m.fundingShort >= 0 ? 'neg' : 'pos'}">${fmtPct(m.fundingShort)}</td>
    <td>${m.aprCrowded >= 0 ? '+' : ''}${m.aprCrowded.toFixed(1)}%</td>
    <td>${fmtUsd(m.oiUsd)}</td>
    <td><span class="skewbar"><div style="width:${(m.skew * 100).toFixed(1)}%"></div></span>${(m.skew * 100).toFixed(0)}%</td>
    <td>${fmtUsd(m.vol)}</td>
    <td>${m.maxLev ? m.maxLev.toFixed(0) + 'x' : '—'}</td>
    <td>${m.users.toLocaleString()}</td>
    <td><span class="badge ${RISK_CLASS[m.risk]}">${RISK_LABEL[m.risk]}</span></td>
  </tr>`).join('');

  // crowded lists
  const byLong = [...act].filter((m) => m.oiUsd > 0).sort((a, b) => b.fundingLong - a.fundingLong).slice(0, 5);
  const byShort = [...act].filter((m) => m.oiUsd > 0).sort((a, b) => a.fundingLong - b.fundingLong).slice(0, 5);
  $('crowded-longs').innerHTML = byLong.map((m) =>
    `<li><span class="m">${m.name}</span> — longs pay <span class="neg">${fmtPct(m.fundingLong)}</span>/hr (${(m.fundingLong * 24 * 365).toFixed(0)}% APR) on ${fmtUsd(m.oiUsd)} OI</li>`).join('');
  $('crowded-shorts').innerHTML = byShort.map((m) =>
    `<li><span class="m">${m.name}</span> — shorts pay <span class="neg">${fmtPct(-m.fundingLong)}</span>/hr (${(-m.fundingLong * 24 * 365).toFixed(0)}% APR) on ${fmtUsd(m.oiUsd)} OI</li>`).join('');

  // calculator market list (preserve selection)
  const sel = $('calc-market');
  const prev = sel.value;
  sel.innerHTML = act.map((m) => `<option value="${m.marketIndex}">${m.name}</option>`).join('');
  if (prev && act.some((m) => String(m.marketIndex) === prev)) sel.value = prev;
  updateCalcDefaults();
  runCalc();
}

function currentCalcMarket() {
  const idx = Number($('calc-market').value);
  return markets.find((m) => m.marketIndex === idx);
}

function updateCalcDefaults() {
  const m = currentCalcMarket();
  if (!m) return;
  const lev = $('calc-lev');
  lev.max = Math.max(1, Math.floor(m.maxLev));
  if (Number(lev.value) > Number(lev.max)) lev.value = lev.max;
  $('calc-lev-label').textContent = lev.value + 'x (max ' + Math.floor(m.maxLev) + 'x)';
  const entry = $('calc-entry');
  if (!entry.value || entry.dataset.market !== String(m.marketIndex)) {
    entry.value = m.mark > 0 ? m.mark.toFixed(4) : m.oracle.toFixed(4);
    entry.dataset.market = String(m.marketIndex);
  }
}

function runCalc() {
  const m = currentCalcMarket();
  const out = $('calc-out');
  if (!m) { out.textContent = 'No market data yet.'; return; }
  $('calc-lev-label').textContent = $('calc-lev').value + 'x (max ' + Math.floor(m.maxLev) + 'x)';
  const side = $('calc-side').value;
  const entry = Number($('calc-entry').value);
  const lev = Number($('calc-lev').value);
  const size = Number($('calc-size').value);
  if (!(entry > 0) || !(lev >= 1)) { out.textContent = 'Enter a valid entry price and leverage.'; return; }
  const mmr = m.mmr;
  let liq;
  if (side === 'long') liq = entry * (1 - 1 / lev + mmr);
  else liq = entry * (1 + 1 / lev - mmr);
  const dist = Math.abs(entry - liq) / entry * 100;
  const fundPctPerHr = side === 'long' ? m.fundingLong : m.fundingShort;
  const fundPerDay = size > 0 ? fundPctPerHr / 100 * 24 * size : 0;
  out.innerHTML =
    `<div>Estimated liquidation price (${side}, ${lev}x, maintenance margin ${(mmr * 100).toFixed(2)}%)</div>` +
    `<div class="big">${liq > 0 ? '$' + fmtPrice(liq) : '— position is under-margined at entry —'}</div>` +
    (liq > 0 ? `<div>Price can move <strong>${dist.toFixed(2)}%</strong> against you before liquidation.` +
      (size > 0 ? ` At current funding you ${fundPerDay >= 0 ? 'pay' : 'receive'} about <strong>$${Math.abs(fundPerDay).toFixed(2)}/day</strong> on a $${size.toLocaleString()} position.` : '') +
      `</div>` : '');
}

async function load() {
  const status = $('status-line');
  try {
    const accts = await rpcFetchMarkets();
    const decoded = accts.map(toMarket).filter((m) => m.oracle > 0);
    markets = decoded.filter((m) => m.status === 'Active');
    const others = decoded.length - markets.length;
    render();
    const t = new Date();
    status.innerHTML = `<span class="ok">● Live</span> — updated ${t.toLocaleTimeString()} · ` +
      `${markets.length} active markets${others ? ` · ${others} non-active hidden` : ''} · via ${rpcUsed} · refreshes every 30s`;
    $('rpc-note').textContent = `Served by public RPC (${rpcUsed}).`;
  } catch (e) {
    // Some networks block public RPC endpoints outright. Fall back to the
    // bundled on-chain snapshot (fallback.json, same account payload shape)
    // so the board still renders real decoded market data, clearly labeled.
    try {
      const res = await fetch('./fallback.json', { cache: 'no-store' });
      if (!res.ok) throw new Error('snapshot unavailable');
      const accts = await res.json();
      const decoded = accts.map(toMarket).filter((m) => m.oracle > 0);
      markets = decoded.filter((m) => m.status === 'Active');
      const others = decoded.length - markets.length;
      render();
      status.innerHTML = `<span class="warn">● Snapshot</span> — live RPC unreachable from this network (${e.message}); showing bundled on-chain snapshot · ` +
        `${markets.length} active markets${others ? ` · ${others} non-active hidden` : ''} · retrying live every 30s`;
      $('rpc-note').textContent = 'Snapshot mode: public RPC blocked on this network; figures are a captured on-chain snapshot and refresh automatically once a live endpoint answers.';
    } catch (e2) {
      status.innerHTML = `<span class="err">● Connection failed</span> — ${e.message}. Retrying in 30s…`;
    }
  }
}

document.querySelectorAll('#board th').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.key;
    if (sortKey === key) sortDir *= -1; else { sortKey = key; sortDir = key === 'name' ? 1 : -1; }
    render();
  });
});
['calc-market', 'calc-side', 'calc-entry', 'calc-lev', 'calc-size'].forEach((id) => {
  $(id).addEventListener('input', () => { if (id === 'calc-market') updateCalcDefaults(); runCalc(); });
  $(id).addEventListener('change', () => { if (id === 'calc-market') updateCalcDefaults(); runCalc(); });
});

load();
setInterval(load, 30000);
