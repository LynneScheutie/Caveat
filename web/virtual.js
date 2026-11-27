/* 虚拟标的：QuotOS Aurora
 *
 * 一家虚构的 AI 公司，走势参考 Anthropic 的真实融资估值轨迹：
 * 2023-05 C 轮 41 亿美元 → 2024-03 D 轮 184 亿 → 2025-03 E 轮 615 亿
 * → 2025-09 F 轮 1830 亿 → 2026-02 G 轮 3800 亿 → 2026-05 H 轮 9650 亿
 * → 2026-11-19 IPO（估值 1.5 万亿美元），随后四个交易日跌破发行价。
 *
 * 价格由估值 ÷ 累计股本折算，融资轮次之间用对数布朗桥插值，
 * 因此整条曲线完全确定（同一日期任何人看到同一根 K 线），只有当日盘中随秒数轻微跳动。
 */
(function (global) {
  'use strict';

  var META = {
    code: 'vqAURORA',
    name: 'QuotOS Aurora',
    pinyin: 'quotos aurora jiguang',
    shares: 1.8e10,             // 累计股本（股）
    ipo: { date: '2026-11-19', price: 600, valuation: 1.5e12 }  // 美元口径下的发行价折算
  };

  // 融资轮次锚点：(交易日, 收盘价, 该轮估值亿元)
  var ANCHORS = [
    ['2023-05-23', 9.84, 295],        // C 轮 41 亿美元
    ['2024-03-15', 33.10, 1325],      // D 轮 184 亿美元
    ['2025-03-10', 80.50, 4428],      // E 轮 615 亿美元
    ['2025-09-02', 175.70, 13176],    // F 轮 1830 亿美元
    ['2026-02-12', 273.60, 27360],    // G 轮 3800 亿美元
    ['2026-05-20', 534.50, 69480],    // H 轮 9650 亿美元
    ['2026-11-19', 700.00, 108000]    // IPO 当日收盘（发行价 600，开盘 800）
  ];

  // 上市后几个交易日的收盘价（对外口径：11-24 跌破 600 元发行价）
  var POST_IPO = {
    '2026-11-19': { o: 800, c: 700, h: 812, l: 726 },
    '2026-11-20': { c: 646 },
    '2026-11-23': { c: 621 },
    '2026-11-24': { c: 592 },
    '2026-11-25': { c: 606 },
    '2026-11-26': { c: 597 }
  };

  /* ── 确定性随机 ───────────────────────── */
  function seedOf(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function rngOf(str) {
    var a = seedOf(str);
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gauss(rnd) {
    var u = rnd() || 1e-9, v = rnd() || 1e-9;
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /* ── 交易日历 ─────────────────────────── */
  function dayKey(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
  }

  function parseDay(s) {
    var p = s.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }

  function isTrading(d) {
    var w = d.getDay();
    return w !== 0 && w !== 6;
  }

  function nextTrading(d) {
    var x = new Date(d.getTime());
    do { x.setDate(x.getDate() + 1); } while (!isTrading(x));
    return x;
  }

  function r2(n) { return Math.round(n * 100) / 100; }

  /* ── 日线生成 ─────────────────────────── */
  var cache = { bars: null, thru: null };

  function buildBars() {
    var start = parseDay(ANCHORS[0][0]);
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var last = today;

    var dates = [];
    var d = new Date(start.getTime());
    while (d <= last) {
      if (isTrading(d)) dates.push(dayKey(d));
      d.setDate(d.getDate() + 1);
    }

    var close = {};
    // 分段：每一段在锚点之间做对数插值 + 布朗桥噪声
    for (var s = 0; s < ANCHORS.length - 1; s++) {
      var a = ANCHORS[s], b = ANCHORS[s + 1];
      var seg = dates.filter(function (x) { return x > a[0] && x <= b[0]; });
      var n = seg.length;
      if (!n) continue;
      var rnd = rngOf('aurora-seg-' + a[0]);
      var spread = 0.010 + 0.004 * Math.sin(s);       // 每段波动率略有差异
      var drift = (Math.log(b[1]) - Math.log(a[1])) / n;
      var walk = 0, res = [0];
      for (var i = 1; i <= n; i++) {
        walk += gauss(rnd) * spread;
        res.push(walk);
      }
      var endRes = res[n];
      for (var j = 1; j <= n; j++) {
        var bridged = res[j] - (j / n) * endRes;
        var p = Math.exp(Math.log(a[1]) + drift * j + bridged);
        close[seg[j - 1]] = p;
      }
    }

    // 锚点当日按该轮估值精确落位
    ANCHORS.forEach(function (a) { close[a[0]] = a[1]; });

    // 上市后按既定剧情走
    Object.keys(POST_IPO).forEach(function (k) {
      if (POST_IPO[k].c) close[k] = POST_IPO[k].c;
    });

    // 上市后才有的日期（例如明天再打开）：温和随机游走
    var keys = Object.keys(close).sort();
    var lastKey = keys[keys.length - 1];
    var lastP = close[lastKey] || ANCHORS[ANCHORS.length - 1][1];
    var extra = dates.filter(function (x) { return x > lastKey; });
    var rnd2 = rngOf('aurora-extra-' + lastKey);
    extra.forEach(function (k) {
      lastP = lastP * (1 + gauss(rnd2) * 0.018 - 0.001);
      close[k] = Math.max(0.5, lastP);
    });

    // 组装 OHLC
    var bars = [];
    var prev = null;
    dates.forEach(function (k) {
      var c = close[k];
      if (!c) return;
      var ov = POST_IPO[k] || {};
      var rnd = rngOf('aurora-bar-' + k);
      var o = ov.o !== undefined ? ov.o : (prev === null ? c * 0.995 : prev * (1 + gauss(rnd) * 0.006));
      var hi = ov.h !== undefined ? ov.h : Math.max(o, c) * (1 + Math.abs(gauss(rnd)) * 0.008);
      var lo = ov.l !== undefined ? ov.l : Math.min(o, c) * (1 - Math.abs(gauss(rnd)) * 0.008);
      var ret = prev ? Math.abs(c / prev - 1) : 0.01;
      var v = (2.6e6 * (0.6 + 2.2 * ret) * (0.7 + rnd() * 0.9));
      bars.push({
        t: k,
        o: r2(o), c: r2(c),
        h: r2(Math.max(hi, o, c)),
        l: r2(Math.min(lo, o, c)),
        v: Math.round(v / 100) * 100
      });
      prev = c;
    });

    cache.bars = bars;
    cache.thru = bars.length ? bars[bars.length - 1].t : dayKey(new Date());
    return bars;
  }

  function bars() {
    var todayKey = dayKey(new Date());
    if (!cache.bars || cache.thru !== todayKey) return buildBars();
    return cache.bars;
  }

  /* ── 盘中路径 ─────────────────────────── */
  var SESSION = [[570, 690], [780, 900]];   // 09:30-11:30, 13:00-15:00

  function minuteIndex(d) {
    var m = d.getHours() * 60 + d.getMinutes();
    if (m < 570) return 0;
    if (m <= 690) return m - 570;
    if (m < 780) return 120;
    if (m <= 900) return 120 + (m - 780);
    return 240;
  }

  function currentBar() {
    var list = bars();
    var k = dayKey(new Date());
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].t === k) return list[i];
    }
    return null;
  }

  /** 当日 241 个分钟点（open → close 的布朗桥，限制在 high/low 之间） */
  function dayLine(bar) {
    if (!bar) return [];
    var rnd = rngOf('aurora-line-' + bar.t);
    var n = 240;
    var walk = 0, res = [0];
    for (var i = 1; i <= n; i++) {
      walk += gauss(rnd) * 1;
      res.push(walk);
    }
    var endRes = res[n];
    var pts = [];
    var mid = (bar.o + bar.c) / 2;
    for (var j = 0; j <= n; j++) {
      var bridged = res[j] - (j / n) * endRes;
      var base = bar.o + (bar.c - bar.o) * (j / n);
      var amp = Math.max(0.15, (bar.h - bar.l) * 0.30);
      var p = base + bridged * amp * 0.10 + Math.sin(j / 240 * Math.PI * 2 + rnd()) * (bar.h - bar.l) * 0.04;
      p = Math.min(bar.h, Math.max(bar.l, p));
      // 均价线用成交额加权近似：简单平滑
      pts.push({ p: r2(p) });
    }
    // 均价
    var sum = 0;
    for (var q = 0; q < pts.length; q++) {
      sum += pts[q].p;
      pts[q].avg = r2(sum / (q + 1) + (mid - bar.o) * 0.15);
    }
    return pts;
  }

  /* ── 对外接口 ─────────────────────────── */
  function has(code) { return code === META.code; }

  function quote(code) {
    var list = bars();
    var bar = currentBar();
    var prevClose = 0;
    if (bar) {
      var idx = list.indexOf(bar);
      prevClose = idx > 0 ? list[idx - 1].c : bar.o;
    } else if (list.length) {
      bar = list[list.length - 1];
      prevClose = list.length > 1 ? list[list.length - 2].c : bar.o;
    }
    if (!bar) {
      return {
        code: META.code, name: META.name, price: 0, prevClose: 0, open: 0,
        high: 0, low: 0, change: 0, changePct: 0, volume: 0, amount: 0,
        turnover: 0, pe: 0, pb: 0, marketCap: 0, limitUp: 0, limitDown: 0,
        bid1: 0, ask1: 0, time: ''
      };
    }

    var isToday = bar.t === dayKey(new Date());
    var price = bar.c;
    var open = bar.o, high = bar.h, low = bar.l;

    if (isToday) {
      var line = dayLine(bar);
      var now = new Date();
      var idxNow = minuteIndex(now);
      var tick = Math.floor((now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 3);
      var rnd = rngOf('aurora-tick-' + tick);
      var base = line[idxNow] ? line[idxNow].p : bar.c;
      price = r2(base * (1 + gauss(rnd) * 0.0009));
      var running = line.slice(0, idxNow + 1).map(function (x) { return x.p; });
      running.push(price);
      high = r2(Math.max.apply(null, running));
      low = r2(Math.min.apply(null, running));
      open = bar.o;
      // 盘中成交按时间比例累计
      var dayV = bar.v;
      var frac = Math.min(1, Math.max(0.02, (now.getHours() * 60 + now.getMinutes() - 570) / 330));
      bar = {
        t: bar.t, o: bar.o, c: price, h: high, l: low,
        v: Math.round(dayV * frac)
      };
    }

    var vol = bar.v;
    var amt = vol * (price + open) / 2;

    return {
      code: META.code,
      name: META.name,
      price: price,
      prevClose: prevClose,
      open: open,
      high: high,
      low: low,
      change: r2(price - prevClose),
      changePct: prevClose > 0 ? r2((price - prevClose) / prevClose * 100) : 0,
      volume: Math.round(vol / 100),          // 手
      amount: Math.round(amt / 1e4),          // 万元
      turnover: r2(vol / META.shares * 100),
      pe: 0,
      pb: 0,
      marketCap: Math.round(price * META.shares / 1e8),   // 亿元
      limitUp: r2(prevClose * 1.1),
      limitDown: r2(prevClose * 0.9),
      bid1: r2(price - 0.01),
      ask1: r2(price + 0.01),
      time: (function () {
        var d = new Date();
        var p = function (x) { return x < 10 ? '0' + x : x; };
        return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
      })(),
      virtual: true
    };
  }

  function kline(period, count) {
    var list = bars().slice();
    var cur = currentBar();
    // 今日用实时报价覆盖最后一根
    if (cur) {
      var q = quote();
      var i = list.length - 1;
      if (list[i] && list[i].t === cur.t) {
        list[i] = { t: cur.t, o: q.open, c: q.price, h: q.high, l: q.low, v: q.volume * 100 };
      }
    }
    if (period === 'week' || period === 'month') {
      var out = [], bucket = null;
      list.forEach(function (b) {
        var d = parseDay(b.t);
        var key;
        if (period === 'week') {
          var jan1 = new Date(d.getFullYear(), 0, 1);
          var w = Math.floor(((d - jan1) / 86400000 + jan1.getDay()) / 7);
          key = d.getFullYear() + '-W' + w;
        } else {
          key = b.t.slice(0, 7);
        }
        if (!bucket || bucket.key !== key) {
          bucket = { key: key, t: b.t, o: b.o, c: b.c, h: b.h, l: b.l, v: b.v };
          out.push(bucket);
        } else {
          bucket.c = b.c;
          bucket.h = Math.max(bucket.h, b.h);
          bucket.l = Math.min(bucket.l, b.l);
          bucket.v += b.v;
        }
      });
      list = out.map(function (x) { return { t: x.t, o: x.o, c: x.c, h: x.h, l: x.l, v: x.v }; });
    }
    return list.slice(-(count || 300));
  }

  function minute() {
    var bar = currentBar();
    if (!bar) return { points: [], prevClose: 0 };
    var list = bars();
    var idx = list.indexOf(bar);
    var prevClose = idx > 0 ? list[idx - 1].c : bar.o;
    var line = dayLine(bar);
    var now = new Date();
    var upto = Math.min(240, minuteIndex(now));
    var isToday = bar.t === dayKey(new Date());
    var n = isToday ? upto : 240;

    var points = [];
    for (var i = 0; i <= n; i++) {
      var t = i <= 120
        ? 570 + i
        : 780 + (i - 120);
      var hh = Math.floor(t / 60), mm = t % 60;
      points.push({
        t: (hh < 10 ? '0' + hh : hh) + ':' + (mm < 10 ? '0' + mm : mm),
        price: line[i] ? line[i].p : bar.c,
        avg: line[i] ? line[i].avg : bar.c
      });
    }
    return { points: points, prevClose: prevClose };
  }

  function search(kw) {
    var k = (kw || '').toLowerCase().trim();
    if (!k) return [];
    var hay = (META.name + ' ' + META.pinyin + ' ' + META.code + ' aurora quotos 极光 虚拟').toLowerCase();
    if (hay.indexOf(k) === -1) return [];
    return [{ code: META.code, name: META.name, type: 'VIRTUAL' }];
  }

  global.VirtualMarket = {
    META: META,
    has: has,
    quote: quote,
    kline: kline,
    minute: minute,
    search: search,
    allBars: bars
  };
})(typeof window !== 'undefined' ? window : globalThis);
