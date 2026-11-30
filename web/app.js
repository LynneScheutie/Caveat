/* Caveat · 炒股模拟器 · 界面与交互 */
(function () {
  'use strict';

  var Core = window.SimCore;
  var F = window.SimChart;
  var V = window.VirtualMarket;
  var $ = function (id) { return document.getElementById(id); };

  /* 把 JS 错误写进宿主日志，便于无控制台时排查 */
  function reportLog(msg) {
    try {
      if (window.webkit && window.webkit.messageHandlers.bridge) {
        window.webkit.messageHandlers.bridge.postMessage({ id: 'log' + Date.now(), op: 'log', args: { msg: String(msg) } });
      }
    } catch (e) {}
  }
  window.addEventListener('error', function (e) {
    reportLog('error: ' + e.message + ' @' + (e.filename || '') + ':' + e.lineno);
  });
  window.addEventListener('unhandledrejection', function (e) {
    reportLog('reject: ' + (e.reason && e.reason.message ? e.reason.message : e.reason));
  });

  /* ── 原生桥 ───────────────────────────── */
  var seq = 0;
  var pending = new Map();
  var hasNative = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge);

  window.__bridgeResolve = function (id, payload) {
    var p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (payload && payload.ok) p.resolve(payload.data);
    else p.reject(new Error((payload && payload.error) || 'native error'));
  };

  function callNative(op, args) {
    return new Promise(function (resolve, reject) {
      if (!hasNative) return reject(new Error('no-native'));
      var id = 'r' + (++seq);
      pending.set(id, { resolve: resolve, reject: reject });
      window.webkit.messageHandlers.bridge.postMessage({ id: id, op: op, args: args || {} });
      setTimeout(function () {
        if (pending.has(id)) { pending.delete(id); reject(new Error('timeout')); }
      }, 12000);
    });
  }

  /* ── 浏览器调试兜底 ────────────────────── */
  function guessPrefix(code) {
    if (/^6/.test(code)) return 'sh';
    if (/^(0|3|1)/.test(code)) return 'sz';
    if (/^(4|8)/.test(code)) return 'bj';
    if (/^5/.test(code)) return 'sh';
    return 'sh';
  }

  async function browserFetchQuotes(codes) {
    var list = codes.join(',');
    var res = await fetch('https://qt.gtimg.cn/q=' + list);
    var buf = await res.arrayBuffer();
    var text;
    try { text = new TextDecoder('gbk').decode(buf); }
    catch (e) { text = new TextDecoder('utf-8').decode(buf); }
    var out = [];
    text.split(';').forEach(function (line) {
      var m = line.match(/v_([a-z]{2}\d{6})="([^"]*)"/);
      if (!m) return;
      var f = m[2].split('~');
      out.push({
        code: m[1], name: f[1], price: +f[3], prevClose: +f[4], open: +f[5],
        volume: +f[6], change: +f[31], changePct: +f[32],
        high: +f[33], low: +f[34], amount: +f[37], turnover: +f[38],
        pe: +f[39], pb: +f[46], marketCap: +f[45],
        limitUp: +f[47], limitDown: +f[48], time: f[30]
      });
    });
    return out;
  }

  var api = {
    quotes: function (codes) {
      var vcodes = codes.filter(function (c) { return V.has(c); });
      var rcodes = codes.filter(function (c) { return !V.has(c); });
      var vquotes = vcodes.map(function (c) { return V.quote(c); });
      if (!rcodes.length) return Promise.resolve(vquotes);
      var real = hasNative
        ? callNative('quotes', { codes: rcodes })
        : browserFetchQuotes(rcodes);
      return real.then(function (arr) { return vquotes.concat(arr); })
        .catch(function (err) {
          if (vquotes.length) return vquotes;   // 真实行情挂了也不影响虚拟标的
          throw err;
        });
    },
    kline: function (code, period, count) {
      if (V.has(code)) return Promise.resolve(V.kline(period, count || 300));
      if (hasNative) return callNative('kline', { code: code, period: period, count: count || 260 });
      return browserFetchKline(code, period, count || 260);
    },
    minute: function (code) {
      if (V.has(code)) return Promise.resolve(V.minute());
      if (hasNative) return callNative('minute', { code: code });
      return browserFetchMinute(code);
    },
    search: function (kw) {
      var v = V.search(kw);
      var real = hasNative ? callNative('search', { kw: kw }) : browserSearch(kw);
      return real.then(function (list) { return v.concat(list); })
        .catch(function () { return v; });
    },
    load: function () {
      if (hasNative) return callNative('store.load', {});
      return Promise.resolve(localStorage.getItem('stocksim.state'));
    },
    save: function (json) {
      if (hasNative) return callNative('store.save', { data: json });
      localStorage.setItem('stocksim.state', json);
      return Promise.resolve(true);
    }
  };

  async function browserFetchKline(code, period, count) {
    var res = await fetch('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + code + ',' + period + ',,,' + count + ',qfq');
    var j = await res.json();
    var node = j.data && j.data[code];
    if (!node) return [];
    var arr = node['qfq' + period] || node[period] || [];
    return arr.map(function (r) {
      return { t: r[0], o: +r[1], c: +r[2], h: +r[3], l: +r[4], v: +r[5] };
    });
  }

  async function browserFetchMinute(code) {
    var res = await fetch('https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + code);
    var j = await res.json();
    var node = j.data && j.data[code] && j.data[code].data;
    if (!node) return null;
    var points = [];
    (node.data || []).forEach(function (s) {
      var p = s.split(' ');
      var t = p[0].slice(0, 2) + ':' + p[0].slice(2);
      var price = +p[1], vol = +p[2], amt = +p[3];
      points.push({ t: t, price: price, avg: vol > 0 ? amt / (vol * 100) : price });
    });
    var prevClose = 0;
    if (node.qt && node.qt[code]) prevClose = +node.qt[code][4];
    return { points: points, prevClose: prevClose };
  }

  async function browserSearch(kw) {
    var res = await fetch('https://smartbox.gtimg.cn/s3/?v=2&q=' + encodeURIComponent(kw) + '&t=all');
    var text = await res.text();
    var m = text.match(/="([\s\S]*)"/);
    if (!m) return [];
    return m[1].split('^').map(function (row) {
      var f = row.split('~');
      if (f.length < 4) return null;
      return { code: f[0] + f[1], name: f[2], type: f[4] };
    }).filter(Boolean);
  }

  /* ── 状态 ─────────────────────────────── */
  var state = null;
  var quoteMap = {};
  var current = null;
  var period = 'minute';
  var side = 'buy';
  var klineCache = {};
  var minuteCache = {};
  var saveTimer = null;
  var chart, equityDirty = true;

  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, 1800);
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try { api.save(JSON.stringify(state)); } catch (e) {}
    }, 400);
  }

  function CFG() { return Core.CFG; }

  function money(n, d) {
    if (n === null || n === undefined || isNaN(n)) return '--';
    var s = Number(n).toFixed(d === undefined ? 2 : d);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }

  /** 约数口径：本金与配资只给量级，不给精确数字 */
  function wan(n) {
    n = Number(n) || 0;
    if (n >= 1e8) return +(n / 1e8).toFixed(2) + ' 亿';
    if (n >= 1e4) {
      var v = n / 1e4;
      return (Math.abs(v - Math.round(v)) < 0.05 ? Math.round(v) : v.toFixed(1)) + ' 万';
    }
    return Math.round(n) + ' 元';
  }

  function pct(n) {
    if (n === null || n === undefined || isNaN(n)) return '--';
    return (n > 0 ? '+' : '') + Number(n).toFixed(2) + '%';
  }

  function cls(n) { return n > 0 ? 'up' : n < 0 ? 'down' : 'flat'; }

  function shortTime(iso) {
    var d = new Date(iso);
    var pad = function (x) { return x < 10 ? '0' + x : x; };
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* ── 顶部账户 ─────────────────────────── */
  function renderAccount() {
    var p = Core.portfolio(state, quoteMap);
    $('m-total').textContent = money(p.total);
    $('m-cash').textContent = state.over ? '已冻结' : money(p.cash);
    $('m-cash').className = 'num' + (state.over ? ' flat' : '');
    $('m-mv').textContent = money(p.marketValue);

    var fl = $('m-float');
    fl.textContent = (p.floatPnl > 0 ? '+' : '') + money(p.floatPnl);
    fl.className = 'num ' + cls(p.floatPnl);

    var pn = $('m-pnl');
    pn.textContent = (p.totalPnl > 0 ? '+' : '') + money(p.totalPnl);
    pn.className = 'num ' + cls(p.totalPnl);

    var rt = $('m-ret');
    rt.textContent = pct(p.returnPct);
    rt.className = 'num ' + cls(p.returnPct);

    var db = $('m-debt');
    db.textContent = p.debt > 0 ? money(p.debt, 0) : '无';
    db.className = 'num' + (p.debt > 0 ? ' flat' : '');

    var rk = $('m-risk');
    if (state.over) {
      rk.textContent = '已强平';
      rk.className = 'num down';
    } else if (p.debt > 0) {
      var ratio = p.marginRatio;
      rk.textContent = (ratio * 100).toFixed(0) + '%';
      rk.className = 'num ' + (ratio < CFG().marginCall ? 'down' : ratio < CFG().marginWarn ? 'warn' : 'flat');
    } else {
      rk.textContent = '--';
      rk.className = 'num flat';
    }

    var lev = $('brand-lev');
    lev.textContent = '×' + (p.leverage || 1);
    lev.className = 'tag lev' + ((p.leverage || 1) >= 3 ? ' hot' : '');

    $('cnt-pos').textContent = p.positions.length ? p.positions.length : '';
    $('cnt-ord').textContent = state.orders.filter(activeOrder).length || '';
    $('cnt-trd').textContent = state.trades.length ? state.trades.length : '';

    $('hold-code').textContent = '';
    return p;
  }

  /* ── 自选列表 ─────────────────────────── */
  function renderWatchlist() {
    var box = $('watchlist');
    var html = '';
    state.watchlist.forEach(function (code) {
      var q = quoteMap[code];
      var c = q ? cls(q.changePct) : 'flat';
      html += '<div class="wrow' + (code === current ? ' active' : '') + '" data-code="' + code + '">' +
        '<div class="nm">' + (q ? q.name : code) + (V.has(code) ? '<em class="vtag">虚拟</em>' : '') + '</div>' +
        '<div class="px num ' + c + '">' + (q ? q.price.toFixed(2) : '--') + '</div>' +
        '<div class="cd">' + (V.has(code) ? 'AURORA' : code) + '</div>' +
        '<div class="pct num ' + c + '">' + (q ? pct(q.changePct) : '--') + '</div>' +
        '<div class="del" data-del="' + code + '">×</div>' +
        '</div>';
    });
    if (!state.watchlist.length) html = '<div class="empty-state" style="height:120px">搜索并添加自选股</div>';
    box.innerHTML = html;
    $('watch-count').textContent = state.watchlist.length;
  }

  /* ── 行情头部 ─────────────────────────── */
  function renderQuoteHead() {
    var q = quoteMap[current];
    if (!q) {
      $('qh-title').textContent = current || '—';
      $('qh-code').textContent = '';
      $('qh-sub').textContent = '—';
      $('qh-badge').style.display = 'none';
      $('qh-price').textContent = '--';
      $('qh-delta').textContent = '--';
      return;
    }
    $('qh-title').textContent = q.name;
    $('qh-code').textContent = q.code.toUpperCase();
    var phase = Core.marketPhase();
    var stamp = q.time ? q.time.slice(8, 10) + ':' + q.time.slice(10, 12) + ':' + q.time.slice(12, 14) + ' · ' : '';
    var isV = V.has(current);
    var badge = $('qh-badge');
    badge.style.display = isV ? '' : 'none';
    if (isV) badge.title = '虚拟标的：不存在的公司，价格由 Anthropic 融资估值轨迹折算生成';
    $('qh-sub').textContent = (isV ? '参考 Anthropic 估值轨迹 · ' : '') + phase.label;

    var priceEl = $('qh-price');
    priceEl.textContent = q.price.toFixed(2);
    priceEl.className = 'p num ' + cls(q.change);
    var d = $('qh-delta');
    d.textContent = (q.change > 0 ? '+' : '') + q.change.toFixed(2) + '  ' + pct(q.changePct);
    d.className = 'd num ' + cls(q.change);

    $('qh-open').textContent = q.open.toFixed(2);
    $('qh-high').textContent = q.high.toFixed(2);
    $('qh-prev').textContent = q.prevClose.toFixed(2);
    $('qh-low').textContent = q.low.toFixed(2);
    $('qh-vol').textContent = F.fmtVol(q.volume * 100) + '股';
    $('qh-amt').textContent = F.fmtVol(q.amount * 10000);
    $('qh-turn').textContent = (q.turnover || 0).toFixed(2) + '%';
    $('qh-mcap').textContent = F.fmtVol(q.marketCap * 1e8);
  }

  /* ── 下单面板 ─────────────────────────── */
  function renderTradePanel() {
    var q = quoteMap[current];
    var code = current || '';
    $('trade-code').textContent = code.toUpperCase();

    var pos = state.positions[code];
    $('h-avail').textContent = pos ? pos.available : 0;
    $('h-qty').textContent = pos ? pos.qty : 0;
    $('h-cost').textContent = pos ? pos.cost.toFixed(3) : '--';
    if (pos && q) {
      var pnl = (q.price - pos.cost) * pos.qty;
      var el = $('h-pnl');
      el.textContent = (pnl > 0 ? '+' : '') + money(pnl);
      el.className = 'num ' + cls(pnl);
    } else {
      $('h-pnl').textContent = '--';
      $('h-pnl').className = 'num';
    }

    var priceInput = $('in-price');
    if (priceInput.dataset.auto !== '0') {
      priceInput.value = q ? q.price.toFixed(2) : '--';
    }

    updateQuick();
  }

  function updateQuick() {
    var price = parseFloat($('in-price').value);
    var qty = parseInt($('in-qty').value, 10) || 0;
    $('qty-lot').textContent = (qty / Core.CFG.lotSize).toFixed(0) + ' 手';

    var hint = '';
    if (side === 'buy') {
      var maxQ = isFinite(price) && price > 0 ? Core.maxBuyQty(state, price) : 0;
      var f = Core.fees('buy', price, qty);
      hint = '可买 <b>' + maxQ + '</b> 股 · 预估金额 <b>' + money(f.amount) + '</b> 元 · 费用约 <b>' + f.total.toFixed(2) + '</b> 元';
      if (isFinite(price) && price > 0 && qty > 0) {
        var total = f.amount + f.total;
        if (total > state.cash) hint += '<br><span class="down">资金不足</span>';
      }
    } else {
      var pos = state.positions[current];
      var avail = pos ? pos.available : 0;
      var fs = Core.fees('sell', price, qty);
      hint = '可卖 <b>' + avail + '</b> 股 · 预估金额 <b>' + money(fs.amount) + '</b> 元 · 费用约 <b>' + fs.total.toFixed(2) + '</b> 元（含印花税）';
      if (qty > avail) hint += '<br><span class="down">超过可卖数量（T+1 当日买入不可卖）</span>';
    }
    $('order-hint').innerHTML = hint;
  }

  function setSide(s) {
    side = s;
    $('side-buy').className = s === 'buy' ? 'on-buy' : '';
    $('side-sell').className = s === 'sell' ? 'on-sell' : '';
    var btn = $('btn-submit');
    btn.textContent = s === 'buy' ? '买入' : '卖出';
    btn.className = 'submit ' + s;
    $('in-qty').value = 0;
    renderTradePanel();
  }

  function fillRatio(r) {
    var price = parseFloat($('in-price').value);
    if (!(price > 0)) return;
    var qty = 0;
    if (side === 'buy') {
      var maxQ = Core.maxBuyQty(state, price);
      qty = Math.floor(maxQ * r / Core.CFG.lotSize) * Core.CFG.lotSize;
      if (r === 1) qty = maxQ;
    } else {
      var pos = state.positions[current];
      var avail = pos ? pos.available : 0;
      qty = Math.floor(avail * r / Core.CFG.lotSize) * Core.CFG.lotSize;
      if (r === 1) qty = avail;
    }
    $('in-qty').value = qty;
    updateQuick();
  }

  function submitOrder() {
    if (state.over) return toast('本局已强制平仓结束，点右上角「重置账户」重新开局');
    var q = quoteMap[current];
    if (!current) return toast('先选一只股票');
    var price = parseFloat($('in-price').value);
    var qty = parseInt($('in-qty').value, 10);
    if (!(price > 0)) return toast('请输入有效价格');
    if (!(qty > 0)) return toast('请输入数量');
    if (qty % Core.CFG.lotSize !== 0) return toast('数量必须是 ' + Core.CFG.lotSize + ' 股的整数倍');

    var name = q ? q.name : current;
    var limits = { limitUp: q && q.limitUp, limitDown: q && q.limitDown };
    var err = Core.checkOrder(state, side, current, price, qty, limits);
    if (err) return toast(err);

    Core.rollDay(state);

    var crossable = q && q.price > 0 &&
      ((side === 'buy' && price >= q.price - 1e-9) || (side === 'sell' && price <= q.price + 1e-9));

    if (crossable) {
      // 现价成交：按最新价朝不利方向吃 0.1% 滑点（买高卖低）
      var fillPrice = Core.marketFill(side, q.price);
      // 以滑点后的成交价再核一次（资金不够就退回挂单）
      var err2 = Core.checkOrder(state, side, current, fillPrice, qty, limits);
      if (err2) return toast(err2);
      var t = Core.execute(state, side, current, name, fillPrice, qty);
      if (!t) return toast('成交失败');
      Core.recordEquity(state, Core.portfolio(state, quoteMap).total, true);
      save(); equityDirty = true;
      renderAll();
      toast(side === 'buy'
        ? '买入成交 ' + qty + ' 股 @ ' + fillPrice.toFixed(2) + '（含 0.1% 滑点）'
        : '卖出成交 ' + qty + ' 股 @ ' + fillPrice.toFixed(2) + '（含 0.1% 滑点），盈亏 ' + (t.realized >= 0 ? '+' : '') + t.realized.toFixed(2));
    } else {
      var r = Core.placeLimit(state, side, current, name, price, qty);
      if (r.error) return toast(r.error);
      save();
      renderAll();
      toast('已挂单：' + (side === 'buy' ? '买入' : '卖出') + ' ' + qty + ' 股 @ ' + price.toFixed(2));
    }
  }

  function activeOrder(o) { return o.status === 'pending' || o.status === 'partial'; }

  /* ── 底部表格 ─────────────────────────── */
  function renderPositions(p) {
    var tb = $('tb-pos');
    if (!p.positions.length) {
      tb.innerHTML = '<tr><td colspan="10"><div class="empty-state" style="height:110px">暂无持仓，从左侧选择股票开始交易</div></td></tr>';
      return;
    }
    tb.innerHTML = p.positions.map(function (r) {
      return '<tr data-code="' + r.code + '">' +
        '<td class="l"><span class="nm">' + r.name + '</span><span class="cd">' + r.code + '</span></td>' +
        '<td>' + r.qty + '</td>' +
        '<td>' + r.available + '</td>' +
        '<td>' + r.cost.toFixed(3) + '</td>' +
        '<td>' + r.price.toFixed(2) + '</td>' +
        '<td>' + money(r.value) + '</td>' +
        '<td class="' + cls(r.pnl) + '">' + (r.pnl > 0 ? '+' : '') + money(r.pnl) + '</td>' +
        '<td class="' + cls(r.pnlPct) + '">' + pct(r.pnlPct) + '</td>' +
        '<td class="' + cls(r.dayPct) + '">' + pct(r.dayPct) + '</td>' +
        '<td><span class="link" data-sell="' + r.code + '">卖出</span></td>' +
        '</tr>';
    }).join('');
  }

  function renderOrders() {
    var tb = $('tb-ord');
    if (!state.orders.length) {
      tb.innerHTML = '<tr><td colspan="8"><div class="empty-state" style="height:110px">暂无委托记录</div></td></tr>';
      return;
    }
    var statusText = { pending: '待成交', partial: '部分成交', filled: '已成交', cancelled: '已撤单', failed: '废单' };
    tb.innerHTML = state.orders.slice(0, 120).map(function (o) {
      return '<tr>' +
        '<td class="l">' + shortTime(o.time) + '</td>' +
        '<td class="l"><span class="nm">' + o.name + '</span><span class="cd">' + o.code + '</span></td>' +
        '<td class="' + (o.side === 'buy' ? 'up' : 'down') + '">' + (o.side === 'buy' ? '买入' : '卖出') + '</td>' +
        '<td>' + o.price.toFixed(2) + '</td>' +
        '<td>' + o.qty + '</td>' +
        '<td><span class="pill ' + o.status + '">' + (statusText[o.status] || o.status) + '</span></td>' +
        '<td class="l" style="color:var(--text-3);font-size:11px">' + (o.note || '') + '</td>' +
        '<td>' + (activeOrder(o) ? '<span class="link" data-cancel="' + o.id + '">撤单</span>' : '') + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderTrades() {
    var tb = $('tb-trd');
    if (!state.trades.length) {
      tb.innerHTML = '<tr><td colspan="8"><div class="empty-state" style="height:110px">暂无成交记录</div></td></tr>';
      return;
    }
    tb.innerHTML = state.trades.slice(0, 120).map(function (t) {
      return '<tr>' +
        '<td class="l">' + shortTime(t.time) + '</td>' +
        '<td class="l"><span class="nm">' + t.name + '</span><span class="cd">' + t.code + '</span></td>' +
        '<td class="' + (t.side === 'buy' ? 'up' : 'down') + '">' + (t.side === 'buy' ? '买入' : '卖出') + '</td>' +
        '<td>' + t.price.toFixed(2) + '</td>' +
        '<td>' + t.qty + '</td>' +
        '<td>' + money(t.amount) + '</td>' +
        '<td style="color:var(--text-3)">' + t.fee.toFixed(2) + '</td>' +
        '<td class="' + (t.realized === undefined ? 'flat' : cls(t.realized)) + '">' +
        (t.realized === undefined ? '—' : (t.realized > 0 ? '+' : '') + money(t.realized)) + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderAll() {
    var p = renderAccount();
    renderWatchlist();
    renderQuoteHead();
    renderTradePanel();
    renderPositions(p);
    renderOrders();
    renderTrades();
    if ($('pane-equity').classList.contains('active')) drawEquityPane();
    var phase = Core.marketPhase();
    var st = $('market-status');
    st.className = 'status' + (phase.open ? ' live' : '');
    st.querySelector('span').textContent = phase.open ? '交易中' : phase.label;
    $('tab-sum').textContent = '本金 ' + wan(state.principal || state.initialCash) + ' · 杠杆 ×' + (state.leverage || 1) +
      (state.debt > 0 ? ' · 配资 ' + wan(state.debt) + '（年化 8.6% 计息）' : '') +
      ' · 费用：佣金万2.5(最低5元) + 印花税千0.5(卖出) + 滑点0.1%';
    chart.setOverlay(buildOverlay());
  }

  /* 图表叠加层：当前标的的持仓成本线与成交点 */
  function buildOverlay() {
    if (!current) return null;
    var pos = state.positions[current];
    var marks = state.trades
      .filter(function (t) { return t.code === current; })
      .slice(0, 60)
      .map(function (t) { return { time: t.time, price: t.price, side: t.side }; });
    if (!pos && !marks.length) return null;
    return { cost: pos ? pos.cost : 0, qty: pos ? pos.qty : 0, trades: marks };
  }

  /* ── 资金曲线 ─────────────────────────── */
  function drawEquityPane() {
    F.drawEquity($('equity-canvas'), state.equity, state.initialCash);
  }

  /* ── 强平与结算 ───────────────────────── */
  function showGameOver(res) {
    var ov = state.over || {};
    var days = 1;
    if (ov.since) days = Math.max(1, Math.ceil((Date.now() - Date.parse(ov.since)) / 86400000));
    $('ov-principal').textContent = '约 ' + wan(ov.principal);
    $('ov-ratio').textContent = ov.ratio ? (ov.ratio * 100).toFixed(1) + '%' : '--';
    $('ov-days').textContent = days + ' 天';
    var warnPct = (Core.CFG.marginCall * 100).toFixed(0);
    $('ov-reason').innerHTML = '维持担保比例跌到 <b class="down">' +
      (ov.ratio ? (ov.ratio * 100).toFixed(1) + '%' : '--') +
      '</b>，跌破 ' + warnPct + '% 的平仓线，配资方把持仓全部卖出，这一局到此为止。';

    var net = res.net;
    if (net > 0) {
      $('ov-net').textContent = '约 ' + wan(net);
      $('ov-net').className = 'down';
      $('ov-note').textContent = '本金亏掉 ' +
        Math.round((1 - net / (ov.principal || 1)) * 100) + '%。剩下的这点钱归你，但这一局结束了——' +
        '杠杆没有让你变富，只是把亏损压缩进了更短的时间。';
    } else {
      $('ov-net').textContent = '穿仓 约 ' + wan(ov.shortfall || 0);
      $('ov-net').className = 'down';
      $('ov-note').textContent = '本金全部亏光，还倒欠券商约 ' + wan(ov.shortfall || 0) +
        '。现实里这笔钱是要还的：券商强平不代表你的债消失。';
    }
    $('modal-over').classList.add('open');
  }

  function checkMarginCall() {
    if (state.over || !(state.debt > 0)) return false;
    var chk = Core.portfolio(state, quoteMap);
    if (!(chk.marginRatio > 0) || chk.marginRatio >= Core.CFG.marginCall) return false;
    var res = Core.forceLiquidate(state, quoteMap, chk.marginRatio);
    Core.recordEquity(state, Core.portfolio(state, quoteMap).total, true);
    save();
    renderAll();
    drawEquityPane();
    showGameOver(res);
    return true;
  }

  /* ── 行情轮询与撮合 ───────────────────── */
  var polling = false;

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      Core.rollDay(state);
      var codes = {};
      state.watchlist.forEach(function (c) { codes[c] = 1; });
      Object.keys(state.positions).forEach(function (c) { codes[c] = 1; });
      if (current) codes[current] = 1;
      var list = Object.keys(codes);
      if (state.orders.some(activeOrder)) {
        state.orders.forEach(function (o) { if (activeOrder(o)) codes[o.code] = 1; });
        list = Object.keys(codes);
      }
      if (!list.length) { polling = false; return; }
      var arr = await api.quotes(list);
      arr.forEach(function (q) { quoteMap[q.code] = q; });

      if (checkMarginCall()) { polling = false; return; }

      if (state.orders.some(activeOrder)) {
        var filled = Core.matchOrders(state, quoteMap, {});
        if (filled.length) {
          filled.forEach(function (f) {
            toast('委托成交：' + (f.trade.side === 'buy' ? '买入' : '卖出') + ' ' + f.trade.name + ' ' + f.trade.qty + ' 股 @ ' + f.trade.price.toFixed(2) + (f.order.status === 'partial' ? '（部分成交，剩余仍在排队）' : ''));
          });
          save();
          equityDirty = true;
        }
      }

      var p = Core.portfolio(state, quoteMap);
      if (Core.recordEquity(state, p.total)) save();

      renderAll();
      if (current && period === 'minute') refreshMinuteIfStale();
    } catch (e) {
      var st = $('market-status');
      st.className = 'status';
      st.querySelector('span').textContent = '行情连接失败';
    } finally {
      polling = false;
    }
  }

  var lastMinuteAt = 0;
  function refreshMinuteIfStale() {
    var now = Date.now();
    if (now - lastMinuteAt < 25000) return;
    lastMinuteAt = now;
    api.minute(current).then(function (m) {
      if (m && m.points && m.points.length >= 2) {
        minuteCache[current] = m;
        if (period === 'minute') chart.setMinute(m);
      }
    }).catch(function () {});
  }

  /* ── 选股与图表 ───────────────────────── */
  async function selectStock(code) {
    if (current === code) {
      renderWatchlist();
      return;
    }
    current = code;
    $('in-qty').value = 0;
    renderWatchlist();
    renderQuoteHead();
    renderTradePanel();

    if (!quoteMap[code]) {
      try {
        var arr = await api.quotes([code]);
        arr.forEach(function (q) { quoteMap[q.code] = q; });
        renderQuoteHead();
        renderTradePanel();
      } catch (e) {}
    }
    loadChart();
  }

  async function loadChart() {
    if (!current) return;
    if (period === 'minute') {
      if (minuteCache[current]) { chart.setMinute(minuteCache[current]); }
      else {
        chart.setMinute({ points: [], prevClose: 0 });
        try {
          var m = await api.minute(current);
          if (m && m.points && m.points.length >= 2) {
            minuteCache[current] = m;
            lastMinuteAt = Date.now();
            if (period === 'minute' && current) chart.setMinute(m);
          }
        } catch (e) {}
      }
    } else {
      var key = current + ':' + period;
      if (klineCache[key]) { chart.setCandles(klineCache[key]); return; }
      chart.setCandles([]);
      try {
        var c = await api.kline(current, period, 300);
        if (!c || !c.length) throw new Error('empty');
        klineCache[key] = c;
        if (period !== 'minute') chart.setCandles(c);
      } catch (e) {
        toast('K线加载失败');
      }
    }
  }

  function setPeriod(p) {
    period = p;
    document.querySelectorAll('.chip').forEach(function (b) {
      b.classList.toggle('active', b.dataset.period === p);
    });
    loadChart();
  }

  /* ── 搜索 ─────────────────────────────── */
  var searchTimer = null, searchIdx = -1, searchResults = [];

  function renderSuggest(list) {
    searchResults = list;
    searchIdx = -1;
    var box = $('suggest');
    if (!list.length) {
      box.innerHTML = '<div class="empty">没有找到匹配的股票</div>';
      box.classList.add('open');
      return;
    }
    box.innerHTML = list.map(function (r, i) {
      var tag = V.has(r.code) ? 'AURORA · 虚拟' : r.code.toUpperCase();
      return '<div class="item" data-i="' + i + '"><span class="nm">' + r.name + '</span><span class="cd">' + tag + '</span></div>';
    }).join('');
    box.classList.add('open');
  }

  function closeSuggest() {
    $('suggest').classList.remove('open');
    searchResults = [];
    searchIdx = -1;
  }

  function doSearch(kw) {
    if (!kw) return closeSuggest();
    api.search(kw).then(function (list) {
      if ($('search').value.trim() !== kw) return;
      renderSuggest(list.slice(0, 12));
    }).catch(function () {});
  }

  function addToWatchlist(code) {
    if (state.watchlist.indexOf(code) === -1) {
      state.watchlist.push(code);
      save();
    }
    selectStock(code);
    $('search').value = '';
    closeSuggest();
  }

  /* ── 事件绑定 ─────────────────────────── */
  function bind() {
    $('watchlist').addEventListener('click', function (e) {
      var del = e.target.closest('[data-del]');
      if (del) {
        var code = del.dataset.del;
        state.watchlist = state.watchlist.filter(function (c) { return c !== code; });
        save();
        renderWatchlist();
        return;
      }
      var row = e.target.closest('.wrow');
      if (row) selectStock(row.dataset.code);
    });

    $('search').addEventListener('input', function () {
      var kw = this.value.trim();
      clearTimeout(searchTimer);
      if (!kw) return closeSuggest();
      searchTimer = setTimeout(function () { doSearch(kw); }, 220);
    });

    $('search').addEventListener('keydown', function (e) {
      if (!searchResults.length) return;
      if (e.key === 'ArrowDown') { searchIdx = Math.min(searchResults.length - 1, searchIdx + 1); }
      else if (e.key === 'ArrowUp') { searchIdx = Math.max(0, searchIdx - 1); }
      else if (e.key === 'Enter') { addToWatchlist(searchResults[Math.max(0, searchIdx)].code); return; }
      else if (e.key === 'Escape') { closeSuggest(); return; }
      else return;
      e.preventDefault();
      document.querySelectorAll('#suggest .item').forEach(function (el, i) {
        el.classList.toggle('active', i === searchIdx);
      });
    });

    $('search').addEventListener('blur', function () { setTimeout(closeSuggest, 180); });

    $('suggest').addEventListener('mousedown', function (e) {
      var item = e.target.closest('.item');
      if (item) addToWatchlist(searchResults[+item.dataset.i].code);
    });

    document.querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function () { setPeriod(b.dataset.period); });
    });

    $('side-buy').addEventListener('click', function () { setSide('buy'); });
    $('side-sell').addEventListener('click', function () { setSide('sell'); });

    $('in-price').addEventListener('input', function () { this.dataset.auto = '0'; updateQuick(); });
    $('in-qty').addEventListener('input', updateQuick);
    $('in-qty').addEventListener('keydown', function (e) { if (e.key === 'Enter') submitOrder(); });

    document.querySelectorAll('.stepper button').forEach(function (b) {
      b.addEventListener('click', function () {
        var dir = +b.dataset.dir;
        if (b.dataset.step === 'qty') {
          var qty = parseInt($('in-qty').value, 10) || 0;
          qty = Math.max(0, qty + dir * Core.CFG.lotSize);
          $('in-qty').value = qty;
        } else {
          var p = parseFloat($('in-price').value);
          if (!(p > 0)) p = quoteMap[current] ? quoteMap[current].price : 0;
          $('in-price').value = Math.max(0.01, p + dir * 0.01).toFixed(2);
          $('in-price').dataset.auto = '0';
        }
        updateQuick();
      });
    });

    document.querySelectorAll('.quick button').forEach(function (b) {
      b.addEventListener('click', function () { fillRatio(parseFloat(b.dataset.ratio)); });
    });

    $('btn-submit').addEventListener('click', submitOrder);

    $('tb-pos').addEventListener('click', function (e) {
      var s = e.target.closest('[data-sell]');
      if (s) {
        selectStock(s.dataset.sell);
        setTimeout(function () { setSide('sell'); renderTradePanel(); }, 60);
        document.querySelector('[data-pane="trades"]');
        return;
      }
      var row = e.target.closest('tr[data-code]');
      if (row) selectStock(row.dataset.code);
    });

    $('tb-ord').addEventListener('click', function (e) {
      var c = e.target.closest('[data-cancel]');
      if (!c) return;
      if (Core.cancelOrder(state, c.dataset.cancel)) {
        save();
        renderAll();
        toast('已撤单');
      }
    });

    document.querySelectorAll('.tabbar .tab').forEach(function (t) {
      t.addEventListener('click', function () {
        document.querySelectorAll('.tabbar .tab').forEach(function (x) { x.classList.remove('active'); });
        document.querySelectorAll('.pane').forEach(function (p) { p.classList.remove('active'); });
        t.classList.add('active');
        $('pane-' + t.dataset.pane).classList.add('active');
        if (t.dataset.pane === 'equity') setTimeout(drawEquityPane, 10);
      });
    });

    // 开局设置
    var PRINCIPAL_STEPS = [10000, 50000, 100000, 500000, 1000000, 5000000, 10000000];
    var LEVERAGE_STEPS = [1, 1.5, 2, 3, 5, 8, 10];

    function paintRange(el) {
      var pctv = (el.value - el.min) / (el.max - el.min) * 100;
      el.style.background = 'linear-gradient(90deg, rgba(217,164,65,.85) 0%, rgba(217,164,65,.85) ' +
        pctv + '%, rgba(255,255,255,.10) ' + pctv + '%)';
    }

    function updateSetupPreview() {
      var idx = +$('rng-principal').value;
      var lidx = +$('rng-leverage').value;
      var p0 = PRINCIPAL_STEPS[idx];
      var lev = LEVERAGE_STEPS[lidx];
      var debt = p0 * (lev - 1);
      var daily = debt * Core.CFG.marginRateAnnual / 365;
      $('lbl-principal').textContent = '约 ' + wan(p0);
      $('lbl-leverage').textContent = '×' + lev + (lev === 1 ? ' 不借钱' : '');
      paintRange($('rng-principal'));
      paintRange($('rng-leverage'));

      var html = '可动用 <b>约 ' + wan(p0 + debt) + '</b>';
      if (debt > 0) {
        html += ' · 配资 <b>约 ' + wan(debt) + '</b><br>日息 <b>约 ' + Math.round(daily) + ' 元</b>' +
          ' · 满仓跌 10%，本金 <span class="danger">−' + (10 * lev).toFixed(0) + '%</span>';
      } else {
        html += '<br>不加杠杆：亏多少就是多少，也不会被追保。';
      }
      $('setup-preview').innerHTML = html;
    }

    $('rng-principal').addEventListener('input', updateSetupPreview);
    $('rng-leverage').addEventListener('input', updateSetupPreview);

    $('btn-reset').addEventListener('click', function () {
      var p0 = state ? (state.principal || state.initialCash) : 1000000;
      var lev = state ? (state.leverage || 1) : 1;
      var pi = PRINCIPAL_STEPS.indexOf(p0);
      var li = LEVERAGE_STEPS.indexOf(lev);
      $('rng-principal').value = pi >= 0 ? pi : 4;
      $('rng-leverage').value = li >= 0 ? li : 0;
      updateSetupPreview();
      $('modal-mask').classList.add('open');
    });
    $('btn-cancel-reset').addEventListener('click', function () { $('modal-mask').classList.remove('open'); });
    $('btn-over-restart').addEventListener('click', function () {
      $('modal-over').classList.remove('open');
      $('btn-reset').click();
    });
    $('btn-confirm-reset').addEventListener('click', function () {
      var p0 = PRINCIPAL_STEPS[+$('rng-principal').value];
      var lev = LEVERAGE_STEPS[+$('rng-leverage').value];
      state = Core.newState(p0, lev);
      if (state.watchlist.indexOf(V.META.code) === -1) state.watchlist.unshift(V.META.code);
      save();
      $('modal-mask').classList.remove('open');
      renderAll();
      drawEquityPane();
      toast('开局：本金 ' + wan(p0) + ' · 杠杆 ×' + lev + (lev > 1 ? '（配资 ' + wan(p0 * (lev - 1)) + '）' : ''));
    });

    window.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'r') { e.preventDefault(); poll(); }
    });
  }

  /* ── 启动 ─────────────────────────────── */
  async function boot() {
    chart = new F.Chart($('chart'), $('chart-legend'));

    var raw = null;
    try { raw = await api.load(); } catch (e) {}
    if (raw) {
      try {
        state = JSON.parse(raw);
        if (!state || !state.positions) state = Core.newState();
        else Core.migrate(state);
      } catch (e) { state = Core.newState(); }
    } else {
      state = Core.newState();
    }
    if (!Array.isArray(state.watchlist) || !state.watchlist.length) {
      state.watchlist = ['sh600519', 'sz000858', 'sz300750', 'sh601318', 'sz002594', 'sh510300'];
    }
    // 老账户补上虚拟标的（只补一次，用户手动删掉后不再强塞）
    if (!state.auroraAdded) {
      if (state.watchlist.indexOf(V.META.code) === -1) state.watchlist.unshift(V.META.code);
      state.auroraAdded = true;
      save();
    }
    Core.rollDay(state);

    bind();
    current = state.watchlist[0];
    setSide('buy');
    renderAll();
    await poll();
    loadChart();
    if (state.over) {
      showGameOver({ net: state.over.net, shortfall: state.over.shortfall || 0 });
    }
    setInterval(poll, 3000);
    setInterval(function () { renderAll(); }, 30000);
    // ⌘R / 菜单「刷新行情」：清缓存重拉行情与图表
    window.__refresh = function () {
      klineCache = {};
      minuteCache = {};
      lastMinuteAt = 0;
      poll();
      loadChart();
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
