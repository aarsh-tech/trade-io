#!/usr/bin/env node
/**
 * Generates the complete Tradeio PDF documentation pack in docs/ using headless Edge/Chrome.
 * Produces:
 *   1. docs/Tradeio-Complete-Client-Handbook.pdf        (All-in-One Master Handbook)
 *   2. docs/Tradeio-Subscription-Pricing-and-Deliverables.pdf
 *   3. docs/Tradeio-Complete-User-Manual.pdf
 *   4. docs/Tradeio-Risk-Disclosure-and-Terms-Policy.pdf
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const TMP_DIR = path.join(DOCS_DIR, '.pdf-tmp');

function findBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('Could not find Chrome or Edge executable to render PDFs.');
}

const CSS = `
  @page {
    size: A4;
    margin: 16mm 15mm 18mm 15mm;
  }
  * { box-sizing: border-box; }
  body {
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    color: #0f172a;
    line-height: 1.5;
    font-size: 10pt;
    margin: 0;
    padding: 0;
  }
  .cover {
    border: 1px solid #cbd5e1;
    border-top: 6px solid #2563eb;
    border-radius: 10px;
    padding: 26px 28px;
    background: linear-gradient(135deg, #f8fafc 0%, #eff6ff 100%);
    margin-bottom: 20px;
  }
  .badge {
    display: inline-block;
    font-size: 8pt;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    padding: 3px 9px;
    border-radius: 999px;
    background: #dbeafe;
    color: #1d4ed8;
    border: 1px solid #93c5fd;
    margin-bottom: 10px;
  }
  .badge-warn {
    background: #fef3c7;
    color: #92400e;
    border-color: #fcd34d;
  }
  h1 {
    font-size: 20pt;
    line-height: 1.2;
    margin: 4px 0 8px 0;
    color: #0f172a;
  }
  .subtitle {
    font-size: 10.5pt;
    color: #475569;
    margin: 0;
  }
  .meta-row {
    margin-top: 14px;
    padding-top: 10px;
    border-top: 1px solid #cbd5e1;
    font-size: 8.5pt;
    color: #475569;
    display: flex;
    justify-content: space-between;
  }
  h2 {
    font-size: 13pt;
    color: #1e3a8a;
    border-bottom: 2px solid #e2e8f0;
    padding-bottom: 4px;
    margin: 20px 0 10px 0;
    page-break-after: avoid;
  }
  h3 {
    font-size: 10.8pt;
    color: #0f172a;
    margin: 14px 0 6px 0;
    page-break-after: avoid;
  }
  p { margin: 6px 0; }
  ul, ol { margin: 6px 0 10px 0; padding-left: 18px; }
  li { margin: 3px 0; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0 14px 0;
    font-size: 9pt;
    page-break-inside: avoid;
  }
  th, td {
    border: 1px solid #cbd5e1;
    padding: 7px 9px;
    text-align: left;
    vertical-align: top;
  }
  th {
    background: #f1f5f9;
    font-weight: 700;
    color: #0f172a;
  }
  tr:nth-child(even) td { background: #fafafa; }
  .callout {
    border: 1px solid #cbd5e1;
    border-left: 4px solid #2563eb;
    background: #f8fafc;
    border-radius: 6px;
    padding: 10px 13px;
    margin: 10px 0;
    page-break-inside: avoid;
  }
  .callout-warn {
    border-color: #f59e0b;
    border-left-color: #d97706;
    background: #fffbeb;
  }
  .callout-danger {
    border-color: #fca5a5;
    border-left-color: #dc2626;
    background: #fef2f2;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin: 8px 0 12px 0;
  }
  .card {
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    padding: 11px 13px;
    background: #ffffff;
    page-break-inside: avoid;
  }
  .mono {
    font-family: Consolas, 'Courier New', monospace;
    background: #f1f5f9;
    padding: 1px 4px;
    border-radius: 3px;
    font-size: 8.8pt;
  }
  .page-break { page-break-before: always; }
  .footer-note {
    margin-top: 22px;
    padding-top: 8px;
    border-top: 1px solid #cbd5e1;
    font-size: 8pt;
    color: #64748b;
    text-align: center;
  }
`;

const SECTION_PRICING = `
  <h2>1. Subscription Plans, Strategy Access &amp; Charges Breakdown</h2>
  <p>Tradeio uses modular monthly software subscriptions. Access can be licensed per single strategy (for example, <strong>15-Min Index Breakout only</strong>), as a multi-strategy bundle, or for scanners &amp; paper trading only. Owner/Admin accounts remain unrestricted across all modules.</p>

  <table>
    <thead>
      <tr>
        <th>Plan Tier</th>
        <th>Monthly Fee (INR)</th>
        <th>Live Slots</th>
        <th>Included Strategies &amp; Features</th>
        <th>Best For</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>Free Trial</strong></td>
        <td>₹0 / month</td>
        <td>0 Live</td>
        <td>Paper trading evaluation, RMS safety limits preview, zero live broker orders.</td>
        <td>Initial onboarding walkthrough</td>
      </tr>
      <tr>
        <td><strong>Starter Paper &amp; Scanners</strong></td>
        <td><strong>₹499 / month</strong></td>
        <td>0 Live</td>
        <td>Unlimited paper trading + all live scanners (OHL, In-Play Radar, OI Build-up, Order Blocks, Swing VCP).</td>
        <td>Testing &amp; manual scanner-assisted trading</td>
      </tr>
      <tr>
        <td><strong>Single Strategy Live</strong></td>
        <td><strong>₹999 / month</strong></td>
        <td>1 Live Slot</td>
        <td>1 live automated strategy (e.g. <code>BREAKOUT_15MIN</code> OR <code>STOCKS_IN_PLAY</code>), 09:15 auto-start, 15:05 EOD square-off, Static IP server routing, RMS Kill Switch, Telegram alerts, all scanners.</td>
        <td>₹25,000–₹75,000 capital running 1 strategy (1–2 lots)</td>
      </tr>
      <tr>
        <td><strong>Pro Multi-Strategy</strong></td>
        <td><strong>₹1,499 / month</strong></td>
        <td>2 Live Slots</td>
        <td>Up to 2 simultaneous live strategies across all supported engines, 1-click Radar bracket orders, full scanners &amp; P&amp;L Ledger.</td>
        <td>₹75,000–₹2,00,000 capital diversifying Index + Equity</td>
      </tr>
      <tr>
        <td><strong>Elite Scale</strong></td>
        <td><strong>₹2,499 / month</strong></td>
        <td>5 Live Slots</td>
        <td>Up to 5 concurrent live strategies across all 5 engines, custom RMS ceilings, priority onboarding &amp; alert support.</td>
        <td>₹2,00,000+ active F&amp;O portfolios</td>
      </tr>
    </tbody>
  </table>

  <h3>Additional Third-Party Broker &amp; Statutory Charges (Paid Directly by Client)</h3>
  <table>
    <thead>
      <tr>
        <th>Charge Head</th>
        <th>Who Charges It</th>
        <th>Typical Amount</th>
        <th>Notes for Client</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Zerodha Kite Connect API</td>
        <td>Zerodha</td>
        <td>Per Zerodha’s active API tariff</td>
        <td>Paid directly in <code>developers.kite.trade</code> on the client's Zerodha account (historically ₹500/mo + GST or waived above brokerage thresholds; check Zerodha's current tariff).</td>
      </tr>
      <tr>
        <td>Brokerage &amp; Statutory Taxes</td>
        <td>Zerodha / Exchange / Govt</td>
        <td>₹20/order (F&amp;O) or 0.03% equity intraday + STT, Exchange Txn, SEBI, Stamp Duty &amp; 18% GST</td>
        <td>Tradeio’s P&amp;L Ledger deducts actual charges from contract-note calculations (<code>charges.ts</code>) so displayed Net P&amp;L reflects real post-cost numbers.</td>
      </tr>
      <tr>
        <td>Dedicated Private VPS (Optional)</td>
        <td>Cloud Host / Retainer</td>
        <td>₹1,500–₹2,500/mo (infra) + Retainer</td>
        <td>Only needed if a client insists on an isolated single-tenant server with their own private Elastic IP instead of shared SaaS hosting.</td>
      </tr>
    </tbody>
  </table>

  <h3>Strategy Sizing Economics &amp; Realistic Expectations</h3>
  <div class="grid-2">
    <div class="card">
      <strong>15-Min Index Breakout (<code>BREAKOUT_15MIN</code>)</strong>
      <ul>
        <li>Recommended Capital: <strong>₹25,000–₹50,000</strong> (1 NIFTY or SENSEX lot).</li>
        <li>2-Yr Real-Engine Replay (<code>2024-09-17</code> to <code>2026-09-25</code>, 502 sessions on synthetic Black-76 options @ ₹1,500 risk): <strong>226 trades, 42% win rate, +₹31,969.50 net</strong> after estimated charges (~₹1,280/mo average on 1 lot).</li>
        <li>With <code>₹999/mo</code> Single-Strategy fee, 1 lot targets modest net growth while 2+ lots or multi-strategy setups improve fee-to-capital ratio.</li>
      </ul>
    </div>
    <div class="card">
      <strong>In-Play Fade (<code>STOCKS_IN_PLAY</code>)</strong>
      <ul>
        <li>Recommended Capital: <strong>₹25,000–₹75,000</strong> cash (4x–5x intraday MIS equity margin).</li>
        <li>1.2% SL, 3R target, 1 trade/day, BE +0.2R @ 1R: 2-year 1-minute backtest scaled from +₹75,914 (@ ₹500 risk) to +₹1,57,871 (@ ₹1,000 risk) before subscription fees.</li>
        <li>Keep <code>maxDailyLoss</code> at least 1.5× <code>stopLossRs</code> so normal stop slippage does not prematurely lock the day.</li>
      </ul>
    </div>
  </div>
`;

const SECTION_STATIC_IP = `
  <h2>2. Static IP Architecture — Handling Zerodha’s 1-IP-Per-App Rule</h2>
  <p>Under exchange/SEBI static IP norms for retail algo APIs, Zerodha enforces static IP whitelisting on each <strong>Kite Connect App</strong> (1 primary static IP, optionally 1 backup IP). Here is the exact workflow for client delivery:</p>

  <div class="callout">
    <strong>Key Principle: Clients Do NOT Need a Home Static IP.</strong><br/>
    Zerodha’s limit applies <em>per Kite Connect App</em>, not 1 client per server IP. Multiple clients create their own Kite Connect App under their own Zerodha login and <strong>all whitelist Tradeio’s Cloud Server Static IP</strong> (e.g., <span class="mono">15.135.45.92</span>). Orders run 24×7 from the cloud server without keeping any client PC turned on.
  </div>

  <table>
    <thead>
      <tr>
        <th>Deployment Model</th>
        <th>How Static IP Works</th>
        <th>Client Effort</th>
        <th>Recommended Use</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>Standard Cloud SaaS (Recommended)</strong></td>
        <td>Every client whitelists Tradeio’s Cloud VPS Static IP inside their own Kite Connect App on <code>developers.kite.trade</code>.</td>
        <td>Copy-paste 1 IP once + daily 10-second morning login.</td>
        <td>All ₹499–₹2,499/mo SaaS subscribers.</td>
      </tr>
      <tr>
        <td><strong>Dedicated Single-Client VPS</strong></td>
        <td>Client gets their own cloud VPS + Elastic IP; only their account uses that IP.</td>
        <td>Zero home hardware; pays dedicated VPS cost.</td>
        <td>Custom / high-capital white-label delivery.</td>
      </tr>
      <tr>
        <td><strong>Home-PC Relay (Edge Case Only)</strong></td>
        <td>Optional HTTPS CONNECT proxy (<code>tools/kite-relay</code>) on user's home static-IP PC (requires wiring per-account relay routing).</td>
        <td>Home PC + router port-forward must stay awake 09:00–15:30 IST.</td>
        <td>Only if client already locked Kite to a fixed home IP and cannot change it.</td>
      </tr>
    </tbody>
  </table>

  <h3>Client Step-by-Step Broker &amp; Static IP Onboarding</h3>
  <ol>
    <li>Log into <strong>developers.kite.trade</strong> with your Zerodha credentials and create a Kite Connect App.</li>
    <li>In App Settings → <strong>Static IP Whitelist</strong>, paste Tradeio’s Server Static IP shown on the <strong>Brokers</strong> / <strong>Plan &amp; Access</strong> page.</li>
    <li>Set Redirect / Callback URL to <span class="mono">https://&lt;your-domain&gt;/brokers/callback</span> (or the URL shown inside the Connect Broker modal).</li>
    <li>In Tradeio → <strong>Brokers → Connect Zerodha</strong>, enter your Client ID, API Key, and API Secret (stored AES-256-GCM encrypted).</li>
    <li><strong>Daily Morning Routine (08:30–09:10 IST):</strong> Because Zerodha invalidates tokens around 06:00 AM IST daily, click <strong>Renew Token / Login Zerodha</strong> before 09:15 IST so Auto-Start runs smoothly.</li>
  </ol>
`;

const SECTION_USER_MANUAL = `
  <h2>3. Complete Platform User Manual</h2>

  <h3>3.1 Daily Operating Schedule (IST)</h3>
  <table>
    <thead>
      <tr>
        <th>Time (IST)</th>
        <th>Automated / User Action</th>
        <th>What Happens</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>08:30 – 09:10</td>
        <td><strong>User:</strong> Renew Kite Token</td>
        <td>Click <strong>Connect / Renew Broker</strong> in Tradeio and complete Zerodha 2FA OAuth. Server pre-warms Stocks-in-Play 500-stock volume baselines from 08:30.</td>
      </tr>
      <tr>
        <td>08:50 – 09:07</td>
        <td><strong>Auto:</strong> Pre-Open OI Setup</td>
        <td>If Stocks-in-Play (OI setup) has <code>autoStart</code> enabled, pre-open pipeline arms automatically.</td>
      </tr>
      <tr>
        <td>09:15:01</td>
        <td><strong>Auto:</strong> Market Open Start</td>
        <td><code>MarketSchedulerService</code> starts every armed strategy whose subscription slot &amp; broker session are active.</td>
      </tr>
      <tr>
        <td>09:15 – 15:05</td>
        <td><strong>Auto:</strong> Live Execution &amp; RMS</td>
        <td>Engines scan candles/ticks, place LIMIT entries + server-side <code>SL-M</code> orders, trail profits, and enforce 15s RMS daily loss checks.</td>
      </tr>
      <tr>
        <td>15:05 – 15:25</td>
        <td><strong>Auto:</strong> EOD Safety Square-Off</td>
        <td>All intraday MIS positions (except positional Stock Iron Condor) are flattened automatically before broker auto-square-off penalties.</td>
      </tr>
      <tr>
        <td>15:30 – 15:35</td>
        <td><strong>Auto:</strong> Auto-Stop &amp; Summary</td>
        <td>Engines stop cleanly and post end-of-day signal summary to configured Telegram/Alert webhooks.</td>
      </tr>
    </tbody>
  </table>

  <h3>3.2 Supported Algorithmic Strategies</h3>
  <table>
    <thead>
      <tr>
        <th>Strategy</th>
        <th>Segment &amp; Timing</th>
        <th>Core Logic &amp; Risk Rules</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>15-Min Index Breakout</strong><br/><code>BREAKOUT_15MIN</code></td>
        <td>NIFTY / BANKNIFTY / SENSEX Options (MIS)<br/>From 09:30 IST</td>
        <td>Captures 09:15–09:30 Opening Range on Index Futures. Enters on 2-bar confirmed 5m breakout (ADX &gt; 18, 15-EMA trend, RSI confirmation) or failed-breakout Trap Reclaim (ADX &lt; 25). Skips 12:00–13:00 chop dead-zone and expiry day by default. Risk-sizes option lots to <code>stopLossRs</code>, enforces 5-level depth/spread gate, locks +0.2R at +1.2R and +0.5R at +1.5R, exits flat trades after 45m stagnation, and stops day after 1 loss (1-Loss Shield).</td>
      </tr>
      <tr>
        <td><strong>Stocks-in-Play</strong><br/><code>STOCKS_IN_PLAY</code></td>
        <td>NSE F&amp;O Equities (MIS)<br/>Fade 09:20–10:00 / ORB until 15:00</td>
        <td>Finds stocks trading 10× unusual opening volume. Fade mode shorts overextended gap-ups on MFI/Stochastic/CMF turn (with &gt;4.5% delay guard and +1R trail) with 1.2% SL &amp; 3R target. ORB mode trades opening range breaks.</td>
      </tr>
      <tr>
        <td><strong>Intraday Stock Picker</strong><br/><code>EMA_VWAP_CROSSOVER</code></td>
        <td>NSE Stocks (MIS)<br/>From 09:15 IST</td>
        <td>Selects strongest liquid F&amp;O stock dynamically using EMA + VWAP alignment with fixed rupee stop-loss and rupee target.</td>
      </tr>
      <tr>
        <td><strong>Index Option Chain Scalper</strong><br/><code>NIFTY_OPTIONS_SCALPER</code></td>
        <td>NIFTY / SENSEX Options (MIS)<br/>Intraday</td>
        <td>Combines Futures price structure with live Kite Option Chain ΔOI, ATM straddle check, and 5-level bid-ask depth filtering. Skips unclear or sideways days.</td>
      </tr>
      <tr>
        <td><strong>Stock Iron Condor</strong><br/><code>STOCK_IRON_CONDOR</code></td>
        <td>Stock F&amp;O Credit Spreads (NRML)<br/>Positional</td>
        <td>Defined-risk short strangle + protective wings sized to risk budget, managed cleanly through T-5 expiry rules.</td>
      </tr>
    </tbody>
  </table>

  <h3>3.3 Market Scanners, Discovery Boards &amp; Ledger</h3>
  <ul>
    <li><strong>OHL Screener (<code>/live-screener</code>):</strong> Live Open=High / Open=Low scanner across F&amp;O or Nifty stocks.</li>
    <li><strong>In-Play Radar (<code>/in-play-radar</code>):</strong> Real-time ORB + OI confluence setups plus 1-Click bracket order execution with server-armed SL &amp; target.</li>
    <li><strong>OI Build-up (<code>/oi-buildup</code>):</strong> Futures Long/Short build-up vs yesterday and trailing 15 minutes across the F&amp;O universe.</li>
    <li><strong>Order Blocks (<code>/order-blocks</code>):</strong> Detects stocks sitting at unbroken 5m, 15m, or Daily institutional order blocks with interactive charts.</li>
    <li><strong>Swing Scanner (<code>/swing-scanner</code>):</strong> VCP / Rocket Base / Tight Area multi-day breakout setups with RS Rating and daily charts.</li>
    <li><strong>P&amp;L Ledger (<code>/ledger</code>):</strong> Monthly/daily realized net P&amp;L calendar matched from persisted broker fills and Zerodha charge models.</li>
  </ul>

  <h3>3.4 Safety Controls &amp; 5-Day Paper-to-Live Checklist</h3>
  <ul>
    <li><strong>RMS Kill Switch (Strategies / Settings):</strong> Immediately halts strategy starts and squares off active exposure if daily loss exceeds your <code>maxDailyLoss</code>.</li>
    <li><strong>Emergency Square-Off:</strong> Click <strong>Square Off</strong> on any running strategy card to immediately cancel pending SL orders and market-close open positions.</li>
    <li><strong>Mandatory Paper Trial First:</strong> Keep <code>isPaperTrade = ON</code> for 3–5 trading days so the client sees real-time logs, simulated fills, and Telegram alerts before switching to Live mode.</li>
    <li><strong>Subscription Expiry Rule:</strong> If a client’s subscription expires, new live entries are blocked, while existing open positions remain manageable via Square Off / Stop.</li>
  </ul>
`;

const SECTION_POLICY = `
  <h2>4. Mandatory Compliance: No Guaranteed Returns Policy, Terms &amp; Refunds</h2>

  <div class="callout callout-danger">
    <strong>EXPLICIT NO GUARANTEED RETURNS NOTICE</strong><br/>
    Tradeio provides automated trade-execution and analytical software <strong>only</strong>. There are <strong>NO guaranteed returns, NO assured monthly profits, and NO capital protection guarantees</strong>. Historical backtests, Black-76 synthetic replays, and paper-trading results do not guarantee future performance. Real trading is subject to slippage, market gaps, illiquid spreads, and losing streaks.
  </div>

  <h3>4.1 SEBI Mandatory Derivatives Risk Disclosure</h3>
  <ul>
    <li><strong>9 out of 10 individual traders</strong> in Equity Futures &amp; Options (F&amp;O) segment incurred net losses (SEBI study on individual F&amp;O traders).</li>
    <li>On average, loss makers registered net trading losses close to ₹50,000 (and over ₹1,10,000 in 3-year aggregated data).</li>
    <li>Loss makers expended an additional <strong>~28% of net losses</strong> on transaction costs (brokerage, STT, exchange turnover charges, GST, stamp duty), while profitable traders paid 15%–50% of profits in costs.</li>
  </ul>

  <h3>4.2 Software-Only Positioning &amp; Client Ownership</h3>
  <ul>
    <li><strong>Not RIA / PMS:</strong> Tradeio is not a SEBI-registered Investment Adviser, Research Analyst, or Portfolio Manager. We do not manage pooled funds or operate profit-sharing schemes.</li>
    <li><strong>Client-Controlled Capital &amp; Risk:</strong> Clients use their own Zerodha account, connect their own API keys, retain 100% custody of funds, configure their own rupee risk (<code>stopLossRs</code>, <code>maxDailyLoss</code>), and acknowledge the Risk Disclosure modal on login.</li>
    <li><strong>Security:</strong> API keys/secrets are encrypted at rest with AES-256-GCM; Kite API provides order routing &amp; data only (no withdrawal capability).</li>
  </ul>

  <h3>4.3 Subscription Billing, Access &amp; Refund Policy</h3>
  <ul>
    <li>Monthly plans (₹499 / ₹999 / ₹1,499 / ₹2,499) cover software licensing, scanner feeds, and server execution runtime only — completely independent of trading profit or loss.</li>
    <li><strong>Open-Trade Protection on Expiry:</strong> Expired accounts cannot open new live trades or auto-start strategies, but always retain Stop / Square-Off controls for open positions.</li>
    <li><strong>Refund Policy:</strong> Renewals may be cancelled anytime prior to the next billing date. Once a monthly cycle is provisioned, partial-month refunds are not granted based on market outcomes; duplicate charges or technical activation errors are refunded within 5–7 business days.</li>
  </ul>
`;

function wrapHtml(title, badge, subtitle, bodyHtml) {
  const dateStr = 'December 2026';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>${CSS}</style>
</head>
<body>
  <div class="cover">
    <span class="badge">${badge}</span>
    <h1>${title}</h1>
    <p class="subtitle">${subtitle}</p>
    <div class="meta-row">
      <span><strong>Platform:</strong> Tradeio.site (NSE / BSE / Zerodha Kite)</span>
      <span><strong>Version:</strong> 2026.12 &middot; ${dateStr}</span>
    </div>
  </div>
  ${bodyHtml}
  <div class="footer-note">
    Tradeio Algorithmic Execution Software &middot; Software Tooling Only — Past Performance Does Not Guarantee Future Returns &middot; Trade with Disciplined Risk Limits
  </div>
</body>
</html>`;
}

function renderPdf(browser, htmlName, pdfName, htmlContent) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const htmlPath = path.join(TMP_DIR, htmlName);
  const pdfPath = path.join(DOCS_DIR, pdfName);
  fs.writeFileSync(htmlPath, htmlContent, 'utf8');
  const fileUrl = 'file:///' + htmlPath.replace(/\\/g, '/');
  execFileSync(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-pdf-header-footer',
    `--print-to-pdf=${pdfPath}`,
    fileUrl,
  ], { stdio: 'inherit' });
  const bytes = fs.statSync(pdfPath).size;
  console.log(`Generated ${pdfName} (${Math.round(bytes / 1024)} KB)`);
}

function main() {
  const browser = findBrowser();
  console.log('Using headless browser:', browser);

  renderPdf(
    browser,
    'handbook.html',
    'Tradeio-Complete-Client-Handbook.pdf',
    wrapHtml(
      'Tradeio — Complete Client Handbook, Pricing, Static IP & Risk Policy',
      'Complete Client Delivery Packet',
      'Everything required for onboarding: Monthly Subscription Plans & Charges, Zerodha 1-IP Static IP Guide, Complete Strategy & Platform User Manual, and Mandatory No-Guaranteed-Returns Policy.',
      SECTION_PRICING + '<div class="page-break"></div>' + SECTION_STATIC_IP + SECTION_USER_MANUAL + '<div class="page-break"></div>' + SECTION_POLICY,
    ),
  );

  renderPdf(
    browser,
    'pricing.html',
    'Tradeio-Subscription-Pricing-and-Deliverables.pdf',
    wrapHtml(
      'Tradeio — Subscription Charges, Strategy Economics & Static IP Guide',
      'Commercial & Onboarding Guide',
      'Single-Strategy vs Multi-Strategy Monthly Pricing, Zerodha Kite API & Brokerage Fees, Sizing Economics, and 1-IP-Per-App Static IP Architecture.',
      SECTION_PRICING + '<div class="page-break"></div>' + SECTION_STATIC_IP,
    ),
  );

  renderPdf(
    browser,
    'manual.html',
    'Tradeio-Complete-User-Manual.pdf',
    wrapHtml(
      'Tradeio — Complete Platform & Strategy User Manual',
      'User Operations Manual',
      'Daily 08:30–15:35 IST Operating Routine, Static IP & Broker Setup, Strategy Mechanics, Live Scanners, RMS Kill Switch, and Paper-to-Live Checklist.',
      SECTION_STATIC_IP + '<div class="page-break"></div>' + SECTION_USER_MANUAL,
    ),
  );

  renderPdf(
    browser,
    'policy.html',
    'Tradeio-Risk-Disclosure-and-Terms-Policy.pdf',
    wrapHtml(
      'Tradeio — No Guaranteed Returns Policy, SEBI Risk Disclosure & Terms',
      'Compliance & Terms',
      'Mandatory Risk Disclosures for F&O & Algorithmic Software Execution, Terms of Software Service, Privacy, and Subscription Refund Policy.',
      SECTION_POLICY,
    ),
  );

  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}

main();
