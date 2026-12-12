/*
 * WarungPay deployment config.
 *
 * PROXY_BASE: base URL of the shared CoinGecko proxy (see the proxy README
 * in the Long Tail repo). The app calls {PROXY_BASE}/cg/<coingecko-path>.
 * Leave empty to run without a proxy: visitors can paste their own
 * CoinGecko API key in Settings (stored only in their browser), and the
 * bundled snapshot.json keeps the demo readable either way.
 *
 * Visitors can also override per-visit with ?proxy=https://your-proxy
 * or in Settings. Never put a CoinGecko API key in this file.
 */
window.WARUNGPAY_CONFIG = {
  PROXY_BASE: 'https://long-tail-coingecko-proxy.vercel.app',
};
