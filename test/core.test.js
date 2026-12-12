'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const qrcode = require('../js/qrcode.js');

// Real rates from snapshot.json (CoinGecko, fetched 2026-12-12).
const USDC_IDR = 18404.8, USDC_USD = 0.999856;
const SOL_USD = 58.0161792477, SOL_IDR = 1067902;

test('quote: IDR -> USDC settlement, rounded up to 6 decimals', () => {
  const q = C.quote({ priceIdr: 25000, usdcIdr: USDC_IDR, usdcPriceUsd: USDC_USD, tokenPriceUsd: SOL_USD, tokenPriceIdr: SOL_IDR });
  assert.ok(Math.abs(q.usdcAmountRaw - 25000 / USDC_IDR) < 1e-12);
  assert.equal(q.usdcAmount, Math.ceil(q.usdcAmountRaw * 1e6) / 1e6);
  assert.ok(q.usdcAmount >= q.usdcAmountRaw, 'merchant never receives less than quoted');
  assert.ok(q.usdcAmount - q.usdcAmountRaw < 1e-6);
  // 25.000 / 18.404,8 ≈ 1.358341 USDC
  assert.ok(Math.abs(q.usdcAmount - 1.358341) < 1e-6);
});

test('quote: token amount via direct IDR rate', () => {
  const q = C.quote({ priceIdr: 25000, usdcIdr: USDC_IDR, usdcPriceUsd: USDC_USD, tokenPriceUsd: SOL_USD, tokenPriceIdr: SOL_IDR });
  assert.ok(Math.abs(q.tokenAmount - 25000 / SOL_IDR) < 1e-12);
  assert.ok(Math.abs(q.tokenAmount - 0.02341) < 0.0001);
});

test('quote: token amount via USD-derived IDR rate (arbitrary mint)', () => {
  // BONK: USD-only price from onchain token_price.
  const bonkUsd = 0.000001894582415;
  const q = C.quote({ priceIdr: 25000, usdcIdr: USDC_IDR, usdcPriceUsd: USDC_USD, tokenPriceUsd: bonkUsd });
  const expectedIdr = bonkUsd * (USDC_IDR / USDC_USD);
  assert.ok(Math.abs(q.rateIdrPerToken - expectedIdr) < 1e-12);
  assert.ok(Math.abs(q.tokenAmount * q.rateIdrPerToken - 25000) < 1e-6);
  assert.ok(q.tokenAmount > 700000 && q.tokenAmount < 750000, `BONK amount sane: ${q.tokenAmount}`);
});

test('quote: paying in USDC itself is 1:1 with settlement', () => {
  const q = C.quote({ priceIdr: 100000, usdcIdr: USDC_IDR, usdcPriceUsd: USDC_USD, tokenPriceUsd: USDC_USD, tokenPriceIdr: USDC_IDR });
  assert.ok(Math.abs(q.tokenAmount - q.usdcAmountRaw) < 1e-9);
});

test('quote: rejects bad inputs', () => {
  assert.throws(() => C.quote({ priceIdr: 0, usdcIdr: USDC_IDR, usdcPriceUsd: 1, tokenPriceUsd: 1 }), /more than Rp0/);
  assert.throws(() => C.quote({ priceIdr: 1000, usdcIdr: 0, usdcPriceUsd: 1, tokenPriceUsd: 1 }), /USDC\/IDR/);
  assert.throws(() => C.quote({ priceIdr: 1000, usdcIdr: USDC_IDR, usdcPriceUsd: 1, tokenPriceUsd: 0 }), /token price/);
});

test('liquidity: deep for SOL-sized reserves vs a coffee order', () => {
  const v = C.liquidityVerdict({ reserveUsd: 15665668189, orderUsd: 1.36 });
  assert.equal(v.level, 'deep');
  assert.ok(v.impactPct < 0.001);
});

test('liquidity: thresholds', () => {
  assert.equal(C.liquidityVerdict({ reserveUsd: 500000, orderUsd: 1000 }).level, 'ok');       // ratio 500
  assert.equal(C.liquidityVerdict({ reserveUsd: 50000, orderUsd: 1000 }).level, 'thin');      // ratio 50
  assert.equal(C.liquidityVerdict({ reserveUsd: 10000, orderUsd: 1000 }).level, 'very-thin'); // ratio 10
  assert.equal(C.liquidityVerdict({ reserveUsd: 4000, orderUsd: 1 }).level, 'very-thin');     // absolute floor
  assert.equal(C.liquidityVerdict({ reserveUsd: 0, orderUsd: 10 }).level, 'very-thin');
  assert.equal(C.liquidityVerdict({ reserveUsd: null, orderUsd: 10 }).level, 'unknown');
  // boundary ratios
  assert.equal(C.liquidityVerdict({ reserveUsd: 100000, orderUsd: 1000 }).level, 'ok');       // ratio 100
  assert.equal(C.liquidityVerdict({ reserveUsd: 1000000, orderUsd: 1000 }).level, 'deep');    // ratio 1000
  assert.equal(C.liquidityVerdict({ reserveUsd: 20000, orderUsd: 1000 }).level, 'thin');      // ratio 20
});

test('liquidity: impact estimate grows with order size', () => {
  const small = C.liquidityVerdict({ reserveUsd: 10000, orderUsd: 10 });
  const big = C.liquidityVerdict({ reserveUsd: 10000, orderUsd: 1000 });
  assert.ok(big.impactPct > small.impactPct);
  assert.ok(big.impactPct > 10 && big.impactPct < 25);
});

test('base58: roundtrip and known vectors', () => {
  assert.equal(C.base58Encode(new Uint8Array(32)), '11111111111111111111111111111111');
  assert.deepEqual([...C.base58Decode('11111111111111111111111111111111')], [...new Uint8Array(32)]);
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256);
  assert.deepEqual([...C.base58Decode(C.base58Encode(bytes))], [...bytes]);
  assert.equal(C.base58Decode('0OIl'), null, 'non-alphabet chars rejected');
});

test('address validation: mints ok, junk rejected', () => {
  for (const t of C.TOKENS) assert.ok(C.isValidSolanaAddress(t.mint), t.symbol);
  assert.ok(C.isValidSolanaAddress(C.USDC_MINT));
  assert.ok(!C.isValidSolanaAddress(''));
  assert.ok(!C.isValidSolanaAddress('hello'));
  assert.ok(!C.isValidSolanaAddress('EPjFWdd5')); // far too short
  // Note: dropping one char from a mint can still decode to 32 bytes — it is
  // then simply a different address, which format validation cannot catch.
  assert.ok(!C.isValidSolanaAddress(C.USDC_MINT + 'x')); // too long / wrong length
  assert.ok(!C.isValidSolanaAddress('0x' + 'a'.repeat(40))); // EVM-style
});

test('reference: 32 random bytes as valid base58 pubkey', () => {
  const fixed = C.generateReference((n) => new Uint8Array(n).fill(7));
  assert.ok(C.isValidSolanaAddress(fixed));
  assert.equal(C.base58Decode(fixed).length, 32);
  assert.throws(() => C.generateReference(() => new Uint8Array(16)), /32/);
});

test('solana pay URL: spec shape, USDC settlement', () => {
  const recipient = '11111111111111111111111111111111';
  const reference = C.generateReference((n) => new Uint8Array(n).fill(9));
  const url = C.buildSolanaPayUrl({
    recipient, amountUsdc: 1.358341, reference,
    label: 'Warung Kopi Senja', message: 'Kopi susu gula aren — Rp25.000', memo: 'warungpay:abc123',
  });
  const u = new URL(url);
  assert.equal(u.protocol, 'solana:');
  assert.equal(u.pathname, recipient);
  assert.equal(u.searchParams.get('amount'), '1.358341');
  assert.equal(u.searchParams.get('spl-token'), C.USDC_MINT);
  assert.equal(u.searchParams.get('reference'), reference);
  assert.equal(u.searchParams.get('label'), 'Warung Kopi Senja');
  assert.equal(u.searchParams.get('message'), 'Kopi susu gula aren — Rp25.000');
  assert.equal(u.searchParams.get('memo'), 'warungpay:abc123');
  assert.ok(url.startsWith('solana:' + recipient + '?amount=1.358341&spl-token='));
});

test('solana pay URL: amount formatting and validation', () => {
  const recipient = '11111111111111111111111111111111';
  assert.ok(C.buildSolanaPayUrl({ recipient, amountUsdc: 1.5 }).includes('amount=1.5&'));
  assert.ok(C.buildSolanaPayUrl({ recipient, amountUsdc: 2 }).includes('amount=2&'));
  assert.throws(() => C.buildSolanaPayUrl({ recipient: 'nope', amountUsdc: 1 }), /valid Solana/);
  assert.throws(() => C.buildSolanaPayUrl({ recipient, amountUsdc: 0 }), /more than 0/);
  assert.throws(() => C.buildSolanaPayUrl({ recipient, amountUsdc: 1.1234567 }), /6 decimal/);
  assert.throws(() => C.buildSolanaPayUrl({ recipient, amountUsdc: 1, reference: 'bad' }), /Reference/);
});

test('QR: vendored encoder encodes a full payment URL', () => {
  const url = C.buildSolanaPayUrl({
    recipient: '11111111111111111111111111111111', amountUsdc: 1.358341,
    reference: C.generateReference((n) => new Uint8Array(n).fill(3)),
    label: 'Warung Kopi Senja', message: 'Kopi susu gula aren — Rp25.000', memo: 'warungpay:xyz',
  });
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  assert.ok(n >= 41 && n <= 177, `module count ${n}`);
  // finder pattern corner is dark
  assert.equal(qr.isDark(0, 0), true);
  assert.equal(qr.isDark(0, n - 1), true);
});

test('IDR parse/format (Indonesian grouping)', () => {
  assert.equal(C.parseIdrInput('25.000'), 25000);
  assert.equal(C.parseIdrInput('Rp 1.500.000'), 1500000);
  assert.equal(C.parseIdrInput('25000'), 25000);
  assert.equal(C.parseIdrInput('25.000,50'), 25000.5);
  assert.ok(Number.isNaN(C.parseIdrInput('abc')));
  assert.equal(C.formatIdr(25000), 'Rp25.000');
  assert.equal(C.formatIdr(1067902), 'Rp1.067.902');
  assert.equal(C.formatIdr(0.03493498), 'Rp0,03493');
  assert.equal(C.formatTokenAmount(716123.4), '716.123');
  assert.equal(C.formatTokenAmount(0.023410), '0.02341');
});
