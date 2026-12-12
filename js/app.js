/*
 * WarungPay app — data layer + UI.
 *
 * Price data modes, in priority order:
 *   1. Proxy mode:  {PROXY_BASE}/cg/<path>  (key stays server-side)
 *      PROXY_BASE from ?proxy=…, Settings (localStorage), or js/config.js.
 *   2. Own-key mode: visitor pastes their own CoinGecko key in Settings;
 *      stored only in localStorage, sent only to CoinGecko.
 *   3. Snapshot fallback: bundled snapshot.json of real CoinGecko data
 *      captured at build time, clearly labelled with its fetch time.
 * The page therefore never shows a blank/broken quote.
 */
(function () {
  'use strict';
  var C = window.WarungCore;
  var LS = { proxy: 'warungpay.proxy', key: 'warungpay.cgKey', keyType: 'warungpay.cgKeyType',
             shop: 'warungpay.shop', recipient: 'warungpay.recipient' };
  var DEMO_RECIPIENT = '11111111111111111111111111111111'; // Solana System Program: placeholder only

  var state = {
    market: null,          // { mode, fetchedAt, simple:{cgId:{usd,idr,change24h}}, byMint:{mint:{...}} }
    selectedMint: C.TOKENS[0].mint, // SOL
    customToken: null,     // { symbol, name, mint, decimals }
    reference: null,
    referenceSig: null,
    payUrl: null,
  };

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    mode: $('data-mode'), banner: $('banner'), shop: $('shop-name'), item: $('item-name'),
    price: $('price-idr'), priceHint: $('price-hint'), recipient: $('recipient'),
    recipientHint: $('recipient-hint'), tokenList: $('token-list'), quote: $('quote'),
    payBody: $('pay-body'), customMint: $('custom-mint'), customMintBtn: $('custom-mint-btn'),
    customMintHint: $('custom-mint-hint'), footerMode: $('footer-mode'),
    settings: $('settings'), proxyInput: $('proxy-input'), keyInput: $('key-input'), keyType: $('key-type'),
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }

  // ---------- data layer ----------
  function resolveProxyBase() {
    var fromQuery = new URLSearchParams(location.search).get('proxy');
    var base = fromQuery || lsGet(LS.proxy) ||
      (window.WARUNGPAY_CONFIG && window.WARUNGPAY_CONFIG.PROXY_BASE) || '';
    return base.replace(/\/+$/, '');
  }

  function fetchCg(path) {
    var proxy = resolveProxyBase();
    var key = lsGet(LS.key);
    var url, headers = { accept: 'application/json' };
    if (proxy) {
      url = proxy + '/cg/' + path;
    } else if (key) {
      var demo = lsGet(LS.keyType) === 'demo';
      url = (demo ? 'https://api.coingecko.com/api/v3/' : 'https://pro-api.coingecko.com/api/v3/') + path;
      headers[demo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key'] = key;
    } else {
      return Promise.reject(new Error('No proxy or CoinGecko key configured'));
    }
    return fetch(url, { headers: headers }).then(function (res) {
      if (!res.ok) throw new Error('CoinGecko request failed (HTTP ' + res.status + ')');
      return res.json();
    });
  }

  function normalizeMarket(mode, fetchedAt, simpleRaw, tokenPricesUsd, tokensByMint) {
    var simple = {};
    Object.keys(simpleRaw || {}).forEach(function (id) {
      var r = simpleRaw[id];
      simple[id] = { usd: r.usd, idr: r.idr, change24h: r.usd_24h_change };
    });
    var byMint = {};
    Object.keys(tokensByMint || {}).forEach(function (mint) {
      var t = tokensByMint[mint];
      byMint[mint] = {
        symbol: t.symbol, name: t.name, decimals: t.decimals,
        priceUsd: (tokenPricesUsd && tokenPricesUsd[mint] != null)
          ? Number(tokenPricesUsd[mint]) : t.price_usd,
        reserveUsd: t.total_reserve_in_usd != null ? Number(t.total_reserve_in_usd) : null,
        volumeH24Usd: t.volume_usd_h24 != null ? Number(t.volume_usd_h24) : null,
      };
    });
    // Any mint priced but missing token metadata still gets an entry.
    Object.keys(tokenPricesUsd || {}).forEach(function (mint) {
      if (!byMint[mint]) byMint[mint] = { priceUsd: Number(tokenPricesUsd[mint]), reserveUsd: null };
    });
    return { mode: mode, fetchedAt: fetchedAt, simple: simple, byMint: byMint };
  }

  function loadLive() {
    var ids = C.TOKENS.map(function (t) { return t.cgId; }).join(',');
    var mints = C.TOKENS.map(function (t) { return t.mint; }).join(',');
    return Promise.all([
      fetchCg('simple/price?ids=' + ids + '&vs_currencies=usd,idr&include_24hr_change=true'),
      fetchCg('onchain/simple/networks/solana/token_price/' + mints),
      fetchCg('onchain/networks/solana/tokens/multi/' + mints),
    ]).then(function (results) {
      var tokensByMint = {};
      (results[2].data || []).forEach(function (t) {
        var a = t.attributes;
        tokensByMint[a.address] = {
          symbol: a.symbol, name: a.name, decimals: a.decimals,
          price_usd: a.price_usd, total_reserve_in_usd: a.total_reserve_in_usd,
          volume_usd_h24: a.volume_usd && a.volume_usd.h24,
        };
      });
      var prices = results[1].data && results[1].data.attributes
        ? results[1].data.attributes.token_prices : {};
      return normalizeMarket('live', new Date().toISOString(), results[0], prices, tokensByMint);
    });
  }

  function loadSnapshot() {
    return fetch('snapshot.json').then(function (res) {
      if (!res.ok) throw new Error('snapshot.json missing');
      return res.json();
    }).then(function (snap) {
      return normalizeMarket('snapshot', snap.fetched_at, snap.simple_price,
        snap.token_prices_usd, snap.tokens);
    });
  }

  function loadMarket() {
    var configured = !!(resolveProxyBase() || lsGet(LS.key));
    els.mode.textContent = 'Loading prices…';
    els.mode.className = 'mode-pill';
    var attempt = configured ? loadLive() : Promise.reject(new Error('not-configured'));
    return attempt.then(function (market) {
      state.market = market;
      showBanner(null);
    }).catch(function (err) {
      return loadSnapshot().then(function (market) {
        state.market = market;
        if (configured) {
          showBanner('Live prices could not be loaded (' + esc(err.message) +
            '). Showing the bundled snapshot instead — quotes below are not live.');
        } else {
          showBanner('Showing a snapshot of real CoinGecko data so you can explore. ' +
            'Connect the shared proxy or paste your own CoinGecko key for live rates.');
        }
      });
    }).then(function () {
      renderMode();
      update();
    }).catch(function (err) {
      els.mode.textContent = 'Prices unavailable';
      els.quote.innerHTML = '<p class="quote-empty">Could not load price data: ' + esc(err.message) + '</p>';
    });
  }

  function compactRatio(r) {
    if (r >= 1e9) return (r / 1e9).toFixed(1) + 'B';
    if (r >= 1e6) return (r / 1e6).toFixed(1) + 'M';
    if (r >= 1e3) return (r / 1e3).toFixed(1) + 'k';
    return String(Math.round(r));
  }
  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  }

  function renderMode() {
    var m = state.market;
    if (!m) return;
    if (m.mode === 'live') {
      els.mode.textContent = '● Live prices · CoinGecko · ' + fmtTime(m.fetchedAt);
      els.mode.className = 'mode-pill live';
      els.footerMode.textContent = 'Live data fetched ' + fmtTime(m.fetchedAt);
    } else {
      els.mode.textContent = '◐ Snapshot from ' + fmtTime(m.fetchedAt) + ' · not live';
      els.mode.className = 'mode-pill snapshot';
      els.footerMode.textContent = 'Snapshot from ' + fmtTime(m.fetchedAt) + ' (real CoinGecko data captured at build time)';
    }
  }

  function showBanner(html) {
    if (!html) { els.banner.hidden = true; els.banner.innerHTML = ''; return; }
    els.banner.innerHTML = html + ' <button type="button" class="btn" id="banner-settings">Open Settings</button>';
    els.banner.hidden = false;
    $('banner-settings').addEventListener('click', openSettings);
  }

  // ---------- token helpers ----------
  function allTokens() {
    var list = C.TOKENS.slice();
    if (state.customToken && !list.some(function (t) { return t.mint === state.customToken.mint; })) {
      list.push(state.customToken);
    }
    return list;
  }
  function selectedToken() {
    return allTokens().filter(function (t) { return t.mint === state.selectedMint; })[0] || C.TOKENS[0];
  }
  function tokenRates(token) {
    var m = state.market;
    var byMint = m.byMint[token.mint] || {};
    var simple = token.cgId ? m.simple[token.cgId] : null;
    return {
      priceUsd: byMint.priceUsd != null ? byMint.priceUsd : (simple ? simple.usd : null),
      priceIdr: simple ? simple.idr : null,
      change24h: simple ? simple.change24h : null,
      reserveUsd: byMint.reserveUsd != null ? byMint.reserveUsd : null,
      volumeH24Usd: byMint.volumeH24Usd != null ? byMint.volumeH24Usd : null,
    };
  }
  function usdcRates() {
    var s = state.market.simple['usd-coin'] || {};
    return { idr: s.idr, usd: s.usd };
  }

  // ---------- rendering ----------
  function renderTokens() {
    var usdc = usdcRates();
    var idrPerUsd = usdc.idr && usdc.usd ? usdc.idr / usdc.usd : null;
    els.tokenList.innerHTML = allTokens().map(function (t) {
      var r = tokenRates(t);
      var idr = r.priceIdr != null ? r.priceIdr
        : (r.priceUsd != null && idrPerUsd ? r.priceUsd * idrPerUsd : null);
      var chg = r.change24h == null ? '' :
        '<div class="chg ' + (r.change24h >= 0 ? 'up' : 'down') + '">' +
        (r.change24h >= 0 ? '▲' : '▼') + ' ' + Math.abs(r.change24h).toFixed(1) + '% today</div>';
      var badgeClass = C.TOKENS.some(function (k) { return k.mint === t.mint; }) ? t.symbol : 'custom';
      return '<button type="button" role="radio" aria-checked="' + (t.mint === state.selectedMint) +
        '" class="token' + (t.mint === state.selectedMint ? ' selected' : '') +
        '" data-mint="' + esc(t.mint) + '">' +
        '<span class="badge ' + esc(badgeClass) + '">' + esc(t.symbol.slice(0, 4)) + '</span>' +
        '<span class="t-main"><span class="t-name">' + esc(t.symbol) + ' · ' + esc(t.name) + '</span>' +
        '<span class="t-blurb" style="display:block">' + esc(t.blurb || C.shortAddress(t.mint)) + '</span></span>' +
        '<span class="t-rate"><strong>' + (idr != null ? C.formatIdr(idr) : '–') + '</strong>' +
        (r.priceUsd != null ? C.formatUsd(r.priceUsd) : '') + chg + '</span></button>';
    }).join('');
    Array.prototype.forEach.call(els.tokenList.querySelectorAll('.token'), function (btn) {
      btn.addEventListener('click', function () {
        state.selectedMint = btn.getAttribute('data-mint');
        update();
      });
    });
  }

  function currentQuote() {
    var priceIdr = C.parseIdrInput(els.price.value);
    var token = selectedToken();
    var rates = tokenRates(token);
    var usdc = usdcRates();
    return {
      priceIdr: priceIdr, token: token, rates: rates,
      quote: C.quote({ priceIdr: priceIdr, usdcIdr: usdc.idr, usdcPriceUsd: usdc.usd,
        tokenPriceUsd: rates.priceUsd, tokenPriceIdr: rates.priceIdr }),
    };
  }

  function update() {
    if (!state.market) return;
    renderTokens();

    var priceIdr = C.parseIdrInput(els.price.value);
    var recipient = els.recipient.value.trim();
    var recipientOk = C.isValidSolanaAddress(recipient);
    els.recipient.classList.toggle('invalid', !!recipient && !recipientOk);
    els.recipientHint.textContent = !recipient
      ? 'Paste the shop wallet address that should receive USDC.'
      : recipientOk
        ? (recipient === DEMO_RECIPIENT
            ? 'Demo placeholder (Solana System Program). Replace with the shop wallet before taking real payments.'
            : 'Looks valid · ' + C.shortAddress(recipient))
        : 'That is not a valid Solana address (base58, 32 bytes).';
    els.recipientHint.className = 'hint' + (recipient && !recipientOk ? ' error' : '');

    var ctx;
    try {
      ctx = currentQuote();
    } catch (e) {
      els.priceHint.textContent = e.message;
      els.quote.innerHTML = '<p class="quote-empty">' + esc(e.message) + '</p>';
      els.payBody.innerHTML = '<p class="pay-error">' + esc(e.message) + '</p>';
      return;
    }
    var q = ctx.quote, token = ctx.token, rates = ctx.rates;
    els.priceHint.textContent = '≈ ' + C.formatUsd(q.usdValue) + ' at the current rate';

    // --- quote panel ---
    var verdict = C.liquidityVerdict({ reserveUsd: rates.reserveUsd, orderUsd: q.usdValue });
    var verdictHtml;
    if (token.mint === C.USDC_MINT) {
      verdictHtml = '<div class="verdict deep"><div class="v-head"><span class="dot"></span>No swap needed</div>' +
        '<p>The customer already holds USDC, so the wallet sends it directly. No exchange rate risk on this payment.</p></div>';
    } else {
      var nums = [];
      if (verdict.reserveUsd != null) nums.push('Pool reserves ' + C.formatUsd(verdict.reserveUsd));
      if (verdict.ratio != null && isFinite(verdict.ratio)) nums.push(compactRatio(verdict.ratio) + '× this order');
      if (verdict.impactPct != null) nums.push('est. price impact ~' + verdict.impactPct.toFixed(verdict.impactPct < 0.1 ? 3 : 1) + '%');
      if (rates.volumeH24Usd != null) nums.push('24h volume ' + C.formatUsd(rates.volumeH24Usd));
      verdictHtml = '<div class="verdict ' + verdict.level + '"><div class="v-head"><span class="dot"></span>' +
        esc(verdict.headline) + '</div><p>' + esc(verdict.detail) + '</p>' +
        (nums.length ? '<div class="v-nums">' + esc(nums.join(' · ')) + '</div>' : '') + '</div>';
    }

    els.quote.innerHTML =
      '<div class="quote-rows">' +
      '<div class="row"><span>Shop price</span><strong>' + C.formatIdr(q.priceIdr) + '</strong></div>' +
      '<div class="row"><span>Rate</span><strong>1 ' + esc(token.symbol) + ' = ' + C.formatIdr(q.rateIdrPerToken) +
        (rates.priceUsd != null ? ' (' + C.formatUsd(rates.priceUsd) + ')' : '') + '</strong></div>' +
      '<div class="row"><span>Customer pays about</span><strong>' + C.formatTokenAmount(q.tokenAmount) + ' ' + esc(token.symbol) + '</strong></div>' +
      '<div class="row"><span>Shop receives</span><strong>' + C.formatAmountParam(q.usdcAmount) + ' USDC</strong></div>' +
      '<div class="row big"><span>Total</span><strong>' + C.formatIdr(q.priceIdr) + '</strong></div>' +
      '</div>' + verdictHtml +
      '<p class="attribution">Rates &amp; liquidity by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a>' +
      (state.market.mode === 'snapshot' ? ' · snapshot from ' + esc(fmtTime(state.market.fetchedAt)) : ' · live') + '</p>';

    // --- pay panel ---
    if (!recipientOk) {
      els.payBody.innerHTML = '<p class="pay-error">Add a valid shop wallet address in step 1 to generate the payment QR.</p>';
      state.payUrl = null;
      return;
    }
    var sig = recipient + '|' + q.usdcAmount + '|' + els.item.value;
    if (sig !== state.referenceSig) {
      state.reference = C.generateReference();
      state.referenceSig = sig;
    }
    var shop = els.shop.value.trim() || 'WarungPay shop';
    var item = els.item.value.trim() || 'Payment';
    var url = C.buildSolanaPayUrl({
      recipient: recipient, amountUsdc: q.usdcAmount, reference: state.reference,
      label: shop, message: item + ' — ' + C.formatIdr(q.priceIdr),
      memo: 'warungpay:' + state.reference.slice(0, 8),
    });
    state.payUrl = url;

    els.payBody.innerHTML =
      '<div class="receipt-shop">' + esc(shop) + '</div>' +
      '<div class="receipt-item">' + esc(item) + '</div>' +
      '<div class="receipt-price">' + C.formatIdr(q.priceIdr) + '</div>' +
      '<div class="receipt-usdc">Shop receives ' + C.formatAmountParam(q.usdcAmount) + ' USDC' +
      (token.mint !== C.USDC_MINT
        ? ' · customer pays ≈ ' + C.formatTokenAmount(q.tokenAmount) + ' ' + esc(token.symbol)
        : '') + '</div>' +
      '<div class="qr-wrap"><canvas id="qr" width="264" height="264" role="img" aria-label="Solana Pay QR code"></canvas></div>' +
      '<div class="pay-actions">' +
      '<a class="btn btn-primary" href="' + esc(url) + '">Open in wallet</a>' +
      '<button type="button" class="btn" id="copy-link">Copy payment link</button>' +
      '<button type="button" class="btn btn-ghost" id="new-request">New request (fresh reference)</button>' +
      '</div>' +
      '<p class="pay-link">' + esc(url) + '</p>' +
      '<p class="pay-note">' + (token.mint === C.USDC_MINT
        ? 'The wallet sends USDC straight to the shop. Check the amount before confirming.'
        : 'Paying with ' + esc(token.symbol) + '? The swap into USDC happens inside the customer wallet, ' +
          'which shows the final rate before confirming. The shop still receives exactly ' +
          C.formatAmountParam(q.usdcAmount) + ' USDC.') + '</p>' +
      '<p class="ref-line">Reference (to match this payment on-chain): ' + esc(state.reference) + '</p>';

    drawQr($('qr'), url);
    $('copy-link').addEventListener('click', function () {
      var btn = this;
      var done = function () { btn.textContent = 'Copied ✓'; setTimeout(function () { btn.textContent = 'Copy payment link'; }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, function () { fallbackCopy(url); done(); });
      } else { fallbackCopy(url); done(); }
    });
    $('new-request').addEventListener('click', function () {
      state.referenceSig = null;
      update();
    });
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  function drawQr(canvas, text) {
    var qr = window.qrcode(0, 'M'); // auto version, medium error correction
    qr.addData(text);
    qr.make();
    var count = qr.getModuleCount();
    var quiet = 4, scale = Math.max(2, Math.floor(264 / (count + quiet * 2)));
    var size = (count + quiet * 2) * scale;
    canvas.width = size; canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#2d1d12';
    for (var r = 0; r < count; r++) {
      for (var c = 0; c < count; c++) {
        if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }

  // ---------- custom mint ----------
  function checkCustomMint() {
    var mint = els.customMint.value.trim();
    var hint = els.customMintHint;
    hint.className = 'hint';
    if (!C.isValidSolanaAddress(mint)) {
      hint.textContent = 'That is not a valid Solana mint address (base58, 32 bytes).';
      hint.className = 'hint error';
      return;
    }
    var known = allTokens().filter(function (t) { return t.mint === mint; })[0];
    if (known) {
      state.selectedMint = mint;
      hint.textContent = 'That is ' + known.symbol + ' — selected above.';
      update();
      return;
    }
    if (!state.market || state.market.mode !== 'live') {
      hint.textContent = 'Checking a new mint needs live data. Connect the proxy or your own CoinGecko key in Settings first.';
      hint.className = 'hint error';
      return;
    }
    els.customMintBtn.disabled = true;
    hint.textContent = 'Asking CoinGecko about this mint…';
    Promise.all([
      fetchCg('onchain/simple/networks/solana/token_price/' + mint),
      fetchCg('onchain/networks/solana/tokens/' + mint),
    ]).then(function (results) {
      var prices = results[0].data.attributes.token_prices || {};
      var a = results[1].data.attributes;
      if (prices[mint] == null && !a.price_usd) throw new Error('no price found for this mint');
      state.market.byMint[mint] = {
        symbol: a.symbol, name: a.name, decimals: a.decimals,
        priceUsd: prices[mint] != null ? Number(prices[mint]) : Number(a.price_usd),
        reserveUsd: a.total_reserve_in_usd != null ? Number(a.total_reserve_in_usd) : null,
        volumeH24Usd: a.volume_usd && a.volume_usd.h24 ? Number(a.volume_usd.h24) : null,
      };
      state.customToken = { symbol: (a.symbol || 'TOKEN').toUpperCase(), name: a.name || 'Custom token',
        mint: mint, decimals: a.decimals, blurb: 'Custom mint · ' + C.shortAddress(mint) };
      state.selectedMint = mint;
      hint.textContent = 'Found ' + state.customToken.symbol + ' (' + state.customToken.name + ') — selected above.';
      update();
    }).catch(function (err) {
      hint.textContent = 'CoinGecko could not price that mint (' + err.message + '). It may be too new or illiquid to quote.';
      hint.className = 'hint error';
    }).then(function () { els.customMintBtn.disabled = false; });
  }

  // ---------- settings ----------
  function openSettings() {
    els.proxyInput.value = resolveProxyBase();
    els.keyInput.value = lsGet(LS.key);
    els.keyType.value = lsGet(LS.keyType) || 'pro';
    els.settings.hidden = false;
  }
  function closeSettings() { els.settings.hidden = true; }

  $('settings-btn').addEventListener('click', openSettings);
  $('settings-close').addEventListener('click', closeSettings);
  els.settings.addEventListener('click', function (e) { if (e.target === els.settings) closeSettings(); });
  $('settings-save').addEventListener('click', function () {
    lsSet(LS.proxy, els.proxyInput.value.trim().replace(/\/+$/, ''));
    lsSet(LS.key, els.keyInput.value.trim());
    lsSet(LS.keyType, els.keyType.value);
    closeSettings();
    loadMarket();
  });
  $('settings-clear').addEventListener('click', function () {
    lsSet(LS.proxy, ''); lsSet(LS.key, ''); lsSet(LS.keyType, '');
    els.proxyInput.value = ''; els.keyInput.value = '';
    closeSettings();
    loadMarket();
  });

  // Refresh button (live quotes go stale)
  var refresh = document.createElement('button');
  refresh.type = 'button'; refresh.className = 'btn btn-ghost'; refresh.textContent = 'Refresh prices';
  refresh.addEventListener('click', loadMarket);
  document.querySelector('.topbar-actions').insertBefore(refresh, $('settings-btn'));

  // ---------- inputs ----------
  ['input', 'change'].forEach(function (evt) {
    [els.shop, els.item, els.price, els.recipient].forEach(function (el) {
      el.addEventListener(evt, function () {
        lsSet(LS.shop, els.shop.value);
        lsSet(LS.recipient, els.recipient.value.trim());
        update();
      });
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.quick-prices button'), function (btn) {
    btn.addEventListener('click', function () {
      els.price.value = C.formatIdr(Number(btn.getAttribute('data-price'))).replace(/^Rp/, '');
      update();
    });
  });
  els.customMintBtn.addEventListener('click', checkCustomMint);
  els.customMint.addEventListener('keydown', function (e) { if (e.key === 'Enter') checkCustomMint(); });

  // ---------- init ----------
  if (lsGet(LS.shop)) els.shop.value = lsGet(LS.shop);
  els.recipient.value = lsGet(LS.recipient) || DEMO_RECIPIENT;
  // Shareable preset links: ?shop=…&item=…&price=25000&token=BONK&to=<wallet>
  var params = new URLSearchParams(location.search);
  if (params.get('shop')) els.shop.value = params.get('shop');
  if (params.get('item')) els.item.value = params.get('item');
  if (params.get('to') && C.isValidSolanaAddress(params.get('to'))) els.recipient.value = params.get('to');
  var presetPrice = C.parseIdrInput(params.get('price') || '');
  if (presetPrice > 0) els.price.value = C.formatIdr(presetPrice).replace(/^Rp/, '');
  var presetToken = (params.get('token') || '').toUpperCase();
  var match = C.TOKENS.filter(function (t) {
    return t.symbol === presetToken || t.mint === params.get('token');
  })[0];
  if (match) state.selectedMint = match.mint;
  loadMarket();
})();
