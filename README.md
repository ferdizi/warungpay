# WarungPay — Solana Pay checkout for Indonesian merchants

**Harga rupiah · bayar pakai token · terima USDC**
(Price in rupiah, pay with a token, receive USDC.)

A warung, café, or online seller in Indonesia prices in **rupiah (IDR)** like
always. The customer pays with a **Solana token they already hold** (SOL,
USDC, BONK, JUP, PYTH, or any mint they paste). WarungPay quotes the live
rate, checks whether there is enough liquidity to swap that token into USDC
without a bad price, and generates a standard **Solana Pay** QR / payment
link that settles the shop in **USDC** — so the rupiah price is not exposed
to token swings after payment.

Built for the **Superteam × CoinGecko Long Tail Hackathon** (Consumer Apps track).

**Live demo:** <!-- DEMO_LINK -->_link to be filled in after GitHub Pages deploy_<!-- /DEMO_LINK -->

![WarungPay checkout on desktop](docs/screenshots/01-checkout-desktop.png)

| Mobile | Liquidity warning on a large BONK order |
|---|---|
| ![WarungPay on mobile](docs/screenshots/02-checkout-mobile.png) | ![Thin-liquidity warning](docs/screenshots/03-liquidity-warning.png) |

Screenshots show the bundled snapshot data (labelled in the UI); with a proxy
or your own key connected, the same screen shows live CoinGecko prices.

## Run it (no build step, no dependencies)

```bash
git clone https://github.com/ferdizi/warungpay.git
cd warungpay
python3 -m http.server 8000
# open http://localhost:8000
```

Any static file server works. There is no `npm install`: the app is vanilla
HTML/CSS/JS. Node is only needed for the test suite:

```bash
node --test        # 15 tests: quote math, liquidity thresholds, Solana Pay URLs
```

## Connecting live CoinGecko data

The app works out of the box with a **labelled snapshot** of real CoinGecko
data captured at build time (`snapshot.json`, fetch time shown in the UI), so
it never shows a blank quote. For **live** rates, pick one (see
`.env.example`):

1. **Shared proxy (recommended for a public demo).** Deploy a small proxy
   that holds the CoinGecko key server-side and forwards
   `{PROXY_BASE}/cg/<path>` to `https://pro-api.coingecko.com/api/v3/<path>`.
   Then set `PROXY_BASE` in `js/config.js`, or append
   `?proxy=https://your-proxy.example` to the demo URL, or paste it in
   **Settings**. The key never reaches the browser.
2. **Your own CoinGecko key.** Click **Settings**, paste your key (Pro/Analyst
   or Demo). It is stored only in your browser's `localStorage` and sent only
   to CoinGecko. Never commit a key to this repo.

## How CoinGecko API is used

All price and liquidity data comes from CoinGecko; attribution ("Data by
CoinGecko") is shown wherever data is displayed.

| Endpoint | What it powers |
|---|---|
| `simple/price?ids=solana,usd-coin,bonk,jupiter-exchange-solana,pyth-network&vs_currencies=usd,idr&include_24hr_change=true` | Direct **IDR rates** for the listed pay tokens (no FX math needed), USDC/IDR settlement rate, 24h change |
| `onchain/simple/networks/solana/token_price/{mints}` | Batch USD price by mint for the pay-token list, and pricing **any pasted mint** |
| `onchain/networks/solana/tokens/multi/{mints}` | Token metadata + `total_reserve_in_usd` + 24h volume for the **liquidity check** |
| `onchain/networks/solana/tokens/{mint}` | Same, for a single pasted mint |

Quote math: `USDC amount = price_IDR / USDC_IDR`, rounded **up** to 6
decimals so the merchant never receives less than quoted. Token amount uses
the direct IDR rate when CoinGecko lists the coin, otherwise it derives IDR
from the token's USD price via the USDC IDR/USD rate.

Liquidity verdict: pool reserves (`total_reserve_in_usd`) are compared with
the order size — deep (≥1000×), ok (≥100×), thin (≥20×), very thin (<20× or
reserves under $5,000) — with a rough constant-product price-impact estimate,
labelled as an estimate in the UI.

## How Solana is used

- **Solana Pay transfer requests.** The QR encodes a spec-compliant URL:
  `solana:<recipient>?amount=<usdc>&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&reference=<ref>&label=<shop>&message=<item>&memo=<memo>`
  (`spl-token` is the USDC mint, so settlement is in USDC). It also works as a
  copyable link and an "Open in wallet" link (Phantom, Solflare, Backpack…).
- **Reference key.** Each request carries a fresh random 32-byte public key
  as the Solana Pay `reference`, generated client-side with WebCrypto, so the
  merchant can match the on-chain payment to the order.
- **Address validation.** Recipient and mint inputs are validated as base58
  decoding to exactly 32 bytes before any QR is generated.
- **Honest swap story.** WarungPay never holds funds and never executes a
  swap. If the customer pays with a non-USDC token, the swap into USDC
  happens **inside the customer's own wallet**, which shows the final rate
  before they confirm. The UI says this plainly, next to the QR.
- **QR rendering** is fully offline: `js/qrcode.js` is the MIT-licensed
  qrcode-generator 2.0.4 by Kazuhiko Arase, vendored unmodified (no CDN).

Shareable preset links work too:
`?shop=Warung%20Kopi%20Senja&item=Kopi%20susu&price=25000&token=BONK&to=<wallet>`

## Project layout

```
index.html          page structure
css/style.css       warm merchant/POS styling
js/core.js          pure logic: quote math, liquidity verdicts, base58,
                    Solana Pay URL building (tested with node --test)
js/app.js           data layer (proxy / own-key / snapshot) + UI
js/config.js        PROXY_BASE deployment config (never put a key here)
js/qrcode.js        vendored QR encoder (MIT, Kazuhiko Arase)
snapshot.json       real CoinGecko data captured at build time, timestamped
test/core.test.js   node --test suite
docs/screenshots/   README screenshots
```

## Notes & limits

- The prefilled shop wallet is the Solana System Program address, a clearly
  labelled demo placeholder. Replace it with the shop's wallet before taking
  real payments.
- Quotes are estimates at fetch time; the wallet shows the final swap rate.
- Snapshot mode cannot price a pasted mint (that needs live data) and says so
  instead of guessing.

## Attribution & license

Price and liquidity data by [CoinGecko](https://www.coingecko.com).
Payments via [Solana Pay](https://docs.solanapay.com).
MIT licensed (see `LICENSE`); `js/qrcode.js` © 2009 Kazuhiko Arase, MIT.
