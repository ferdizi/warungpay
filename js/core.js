/*
 * WarungPay core logic — pure functions, no DOM, no network.
 * Loaded as a browser global (window.WarungCore) and as a CommonJS
 * module for `node --test`.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WarungCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  // Pay-with tokens offered by default. Mints verified against the
  // CoinGecko onchain tokens/multi response during build (see snapshot.json).
  var TOKENS = [
    { symbol: 'SOL', name: 'Solana', mint: 'So11111111111111111111111111111111111111112', cgId: 'solana', decimals: 9, blurb: 'The main Solana coin' },
    { symbol: 'USDC', name: 'USD Coin', mint: USDC_MINT, cgId: 'usd-coin', decimals: 6, blurb: 'Dollar stablecoin, no swap needed' },
    { symbol: 'BONK', name: 'Bonk', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', cgId: 'bonk', decimals: 5, blurb: 'Popular Solana memecoin' },
    { symbol: 'JUP', name: 'Jupiter', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', cgId: 'jupiter-exchange-solana', decimals: 6, blurb: 'Jupiter exchange token' },
    { symbol: 'PYTH', name: 'Pyth Network', mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3', cgId: 'pyth-network', decimals: 6, blurb: 'Pyth oracle network token' },
  ];

  // ---------- base58 (Bitcoin/Solana alphabet) ----------
  var B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  var B58_INDEX = {};
  for (var i = 0; i < B58.length; i++) B58_INDEX[B58[i]] = i;

  function base58Encode(bytes) {
    var zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
    var digits = [0];
    for (var b = zeros; b < bytes.length; b++) {
      var carry = bytes[b];
      for (var d = 0; d < digits.length; d++) {
        carry += digits[d] << 8;
        digits[d] = carry % 58;
        carry = (carry / 58) | 0;
      }
      while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
    }
    var out = '';
    for (var z = 0; z < zeros; z++) out += '1';
    if (bytes.length === zeros) return out;
    for (var k = digits.length - 1; k >= 0; k--) out += B58[digits[k]];
    return out;
  }

  function base58Decode(str) {
    if (typeof str !== 'string' || str.length === 0) return null;
    var zeros = 0;
    while (zeros < str.length && str[zeros] === '1') zeros++;
    var bytes = [0];
    for (var c = zeros; c < str.length; c++) {
      var val = B58_INDEX[str[c]];
      if (val === undefined) return null;
      var carry = val;
      for (var d = 0; d < bytes.length; d++) {
        carry += bytes[d] * 58;
        bytes[d] = carry & 0xff;
        carry >>= 8;
      }
      while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
    }
    var out = new Uint8Array(zeros + (str.length === zeros ? 0 : bytes.length));
    for (var j = 0; j < bytes.length && str.length !== zeros; j++) {
      out[zeros + bytes.length - 1 - j] = bytes[j];
    }
    return out;
  }

  /** A Solana address / mint is base58 that decodes to exactly 32 bytes. */
  function isValidSolanaAddress(str) {
    if (typeof str !== 'string') return false;
    var trimmed = str.trim();
    if (trimmed.length < 32 || trimmed.length > 44) return false;
    var decoded = base58Decode(trimmed);
    return !!decoded && decoded.length === 32;
  }

  /**
   * Fresh Solana Pay `reference`: a random 32-byte public key (base58).
   * The merchant can find the payment on-chain by searching for this key.
   * randomBytes is injectable for tests; defaults to WebCrypto.
   */
  function generateReference(randomBytes) {
    var bytes;
    if (randomBytes) bytes = randomBytes(32);
    else if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
    } else throw new Error('No secure random source available');
    if (!bytes || bytes.length !== 32) throw new Error('Reference needs 32 random bytes');
    return base58Encode(bytes);
  }

  // ---------- quote math ----------
  /**
   * Quote one order.
   * priceIdr: merchant price in rupiah.
   * usdcIdr / usdcPriceUsd: live USDC rates (CoinGecko simple/price).
   * tokenPriceUsd: live pay-token price in USD (CoinGecko onchain token_price).
   * tokenPriceIdr: optional direct IDR rate (simple/price); when present it
   *   is preferred for the token amount, otherwise IDR is derived via USDC.
   * Settlement amount is rounded UP to 6 decimals (USDC decimals) so the
   * merchant never receives less than the quoted rupiah price.
   */
  function quote(input) {
    var priceIdr = Number(input.priceIdr);
    var usdcIdr = Number(input.usdcIdr);
    var usdcPriceUsd = Number(input.usdcPriceUsd);
    var tokenPriceUsd = Number(input.tokenPriceUsd);
    var tokenPriceIdr = input.tokenPriceIdr == null ? null : Number(input.tokenPriceIdr);
    if (!(priceIdr > 0)) throw new Error('Price must be more than Rp0');
    if (!(usdcIdr > 0)) throw new Error('Missing USDC/IDR rate');
    if (!(usdcPriceUsd > 0)) throw new Error('Missing USDC/USD rate');
    if (!(tokenPriceUsd > 0) && !(tokenPriceIdr > 0)) throw new Error('Missing token price');

    var idrPerUsd = usdcIdr / usdcPriceUsd;
    var usdValue = priceIdr / idrPerUsd;
    var usdcAmountRaw = priceIdr / usdcIdr;
    var usdcAmount = Math.ceil(usdcAmountRaw * 1e6) / 1e6;
    var rateIdrPerToken = tokenPriceIdr > 0 ? tokenPriceIdr : tokenPriceUsd * idrPerUsd;
    var tokenAmount = priceIdr / rateIdrPerToken;
    return {
      priceIdr: priceIdr,
      idrPerUsd: idrPerUsd,
      usdValue: usdValue,
      usdcAmountRaw: usdcAmountRaw,
      usdcAmount: usdcAmount,
      rateIdrPerToken: rateIdrPerToken,
      tokenAmount: tokenAmount,
    };
  }

  // ---------- liquidity verdict ----------
  /**
   * Judge whether swapping the pay-token into USDC is likely to move the
   * price, from CoinGecko `total_reserve_in_usd` for the token's pools.
   * Thresholds (reserve relative to order size, plus an absolute floor):
   *   reserve < $5,000 or ratio < 20   -> very-thin (strong warning)
   *   ratio < 100                      -> thin (warning)
   *   ratio < 1,000                    -> ok
   *   otherwise                        -> deep
   * impactPct is a rough constant-product estimate, labelled as such in UI.
   */
  function liquidityVerdict(input) {
    var reserveUsd = input.reserveUsd == null ? null : Number(input.reserveUsd);
    var orderUsd = Number(input.orderUsd);
    if (reserveUsd == null || !isFinite(reserveUsd)) {
      return { level: 'unknown', reserveUsd: null, ratio: null, impactPct: null,
        headline: 'Liquidity unknown',
        detail: 'CoinGecko has no pool reserve data for this token. Treat with care.' };
    }
    if (!(orderUsd > 0)) throw new Error('Order value must be positive');
    if (reserveUsd <= 0) {
      return { level: 'very-thin', reserveUsd: reserveUsd, ratio: 0, impactPct: 100,
        headline: 'No liquidity found',
        detail: 'No pool reserves reported. A swap may fail or move the price a lot.' };
    }
    var ratio = reserveUsd / orderUsd;
    var impactPct = (100 * orderUsd) / (reserveUsd / 2 + orderUsd);
    var level, headline, detail;
    if (reserveUsd < 5000 || ratio < 20) {
      level = 'very-thin'; headline = 'Very thin liquidity';
      detail = 'Pools hold little value next to this order. The swap in the customer wallet may get a much worse rate or fail.';
    } else if (ratio < 100) {
      level = 'thin'; headline = 'Thin liquidity';
      detail = 'This order is sizeable next to the pools. Expect some price movement on the swap.';
    } else if (ratio < 1000) {
      level = 'ok'; headline = 'Liquidity looks fine';
      detail = 'Pools are comfortably larger than this order.';
    } else {
      level = 'deep'; headline = 'Deep liquidity';
      detail = 'Pools dwarf this order. Price movement should be negligible.';
    }
    return { level: level, reserveUsd: reserveUsd, ratio: ratio, impactPct: impactPct, headline: headline, detail: detail };
  }

  // ---------- Solana Pay URL ----------
  /**
   * Build a spec-compliant Solana Pay transfer-request URL settling in USDC:
   * solana:<recipient>?amount=<usdc>&spl-token=<usdc mint>&reference=<ref>
   *   &label=<shop>&message=<item>&memo=<memo>
   * See https://docs.solanapay.com/spec#transfer-request
   */
  function buildSolanaPayUrl(input) {
    var recipient = String(input.recipient || '').trim();
    if (!isValidSolanaAddress(recipient)) throw new Error('Recipient is not a valid Solana wallet address');
    var amount = Number(input.amountUsdc);
    if (!(amount > 0)) throw new Error('Amount must be more than 0 USDC');
    // USDC has 6 decimals; refuse amounts a wallet would reject/round.
    if (Math.abs(amount * 1e6 - Math.round(amount * 1e6)) > 1e-6) {
      throw new Error('USDC amount has more than 6 decimal places');
    }
    var reference = input.reference ? String(input.reference).trim() : null;
    if (reference && !isValidSolanaAddress(reference)) throw new Error('Reference is not a valid Solana public key');

    var params = [];
    params.push(['amount', formatAmountParam(amount)]);
    params.push(['spl-token', USDC_MINT]);
    if (reference) params.push(['reference', reference]);
    if (input.label) params.push(['label', String(input.label)]);
    if (input.message) params.push(['message', String(input.message)]);
    if (input.memo) params.push(['memo', String(input.memo)]);
    var query = params.map(function (p) { return p[0] + '=' + encodeURIComponent(p[1]); }).join('&');
    return 'solana:' + recipient + '?' + query;
  }

  function formatAmountParam(amount) {
    // Plain decimal, no exponent, no trailing zeros: 1.500000 -> "1.5"
    var s = amount.toFixed(6);
    if (s.indexOf('.') !== -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }

  // ---------- input parsing & formatting ----------
  /** Parse a rupiah amount typed Indonesian-style: "25.000", "Rp 25.000", "25000". */
  function parseIdrInput(str) {
    if (typeof str === 'number') return str;
    if (!str) return NaN;
    var s = String(str).trim().replace(/rp\.?/i, '').replace(/\s+/g, '');
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(',', '.');
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  function groupThousands(intPart) {
    return String(intPart).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  /** Rp25.000 (Indonesian grouping), decimals only when needed. */
  function formatIdr(n) {
    if (!isFinite(n)) return 'Rp–';
    if (n !== 0 && Math.abs(n) < 10) {
      // Sub-rupiah token rates (e.g. BONK): keep meaningful digits.
      return (n < 0 ? '-Rp' : 'Rp') + trimZeros(Math.abs(n).toPrecision(4)).replace('.', ',');
    }
    var rounded = Math.round(n * 100) / 100;
    var parts = Math.abs(rounded).toFixed(2).split('.');
    var out = groupThousands(parts[0]);
    if (parts[1] !== '00') out += ',' + parts[1].replace(/0$/, '');
    return (rounded < 0 ? '-Rp' : 'Rp') + out;
  }

  function formatUsd(n) {
    if (!isFinite(n)) return '$–';
    if (n !== 0 && Math.abs(n) < 0.01) return '$' + n.toPrecision(3);
    if (Math.abs(n) >= 10000) {
      return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
    }
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /** Token amount with sensible precision: 0.0234 SOL, 1.357 USDC, 12.345.678 BONK */
  function formatTokenAmount(n) {
    if (!isFinite(n)) return '–';
    if (n === 0) return '0';
    if (Math.abs(n) >= 1000) return groupThousands(Math.round(n).toString());
    if (Math.abs(n) >= 1) return trimZeros(n.toFixed(4));
    return trimZeros(n.toPrecision(4));
  }

  function trimZeros(s) {
    if (s.indexOf('.') === -1) return s;
    return s.replace(/0+$/, '').replace(/\.$/, '');
  }

  function shortAddress(addr) {
    if (!addr || addr.length <= 12) return addr || '';
    return addr.slice(0, 4) + '…' + addr.slice(-4);
  }

  return {
    USDC_MINT: USDC_MINT,
    TOKENS: TOKENS,
    base58Encode: base58Encode,
    base58Decode: base58Decode,
    isValidSolanaAddress: isValidSolanaAddress,
    generateReference: generateReference,
    quote: quote,
    liquidityVerdict: liquidityVerdict,
    buildSolanaPayUrl: buildSolanaPayUrl,
    formatAmountParam: formatAmountParam,
    parseIdrInput: parseIdrInput,
    formatIdr: formatIdr,
    formatUsd: formatUsd,
    formatTokenAmount: formatTokenAmount,
    shortAddress: shortAddress,
  };
});
