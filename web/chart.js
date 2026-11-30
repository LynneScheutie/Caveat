/* 自绘 K 线 / 分时 / 资金曲线（Canvas 2D，无第三方依赖） */
(function () {
  'use strict';

  var C = {
    up: '#e5484d',
    down: '#2fa36b',
    flat: '#9aa4b2',
    grid: 'rgba(255,255,255,0.055)',
    axis: '#6b7480',
    ma5: '#e7c14a',
    ma10: '#5aa9f7',
    ma20: '#b981f2',
    cross: 'rgba(255,255,255,0.35)'
  };

  var PAD = { l: 6, r: 58, t: 10, b: 18 };
  var VOL_H = 52, VOL_GAP = 12;

  function fmt(n, d) {
    if (n === null || n === undefined || isNaN(n)) return '--';
    return Number(n).toFixed(d === undefined ? 2 : d);
  }

  function fmtVol(v) {
    if (!(v > 0)) return '--';
    if (v >= 1e12) return (v / 1e12).toFixed(2) + '万亿';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (v >= 1e4) return (v / 1e4).toFixed(2) + '万';
    return v.toFixed(0);
  }

  function ma(arr, n) {
    var out = new Array(arr.length).fill(null), sum = 0;
    for (var i = 0; i < arr.length; i++) {
      sum += arr[i].c;
      if (i >= n) sum -= arr[i - n].c;
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }

  function Chart(canvas, legendEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.legendEl = legendEl;
    this.mode = 'candle';
    this.candles = [];
    this.minute = null;
    this.prevClose = 0;
    this.view = { count: 110, offset: 0 };
    this.hover = -1;
    this.overlay = null;
    this.drag = null;
    this.dpr = window.devicePixelRatio || 1;
    this._bind();
    var self = this;
    window.addEventListener('resize', function () { self.render(); });
  }

  Chart.prototype._bind = function () {
    var self = this;
    var el = this.canvas;

    el.addEventListener('mousemove', function (e) {
      var r = el.getBoundingClientRect();
      var x = e.clientX - r.left, y = e.clientY - r.top;
      if (self.drag) {
        var step = self._step();
        var dBars = Math.round((x - self.drag.x) / step);
        var vis = self._visible();
        var newOffset = Math.max(0, Math.min(self.candles.length - vis, self.drag.offset + dBars));
        self.view.offset = newOffset;
        self.render();
        return;
      }
      self._hoverAt(x, y);
    });

    el.addEventListener('mouseleave', function () {
      self.hover = -1;
      self.render();
    });

    el.addEventListener('mousedown', function (e) {
      if (self.mode !== 'candle') return;
      var r = el.getBoundingClientRect();
      self.drag = { x: e.clientX - r.left, offset: self.view.offset };
      el.style.cursor = 'grabbing';
    });

    window.addEventListener('mouseup', function () {
      if (self.drag) { self.drag = null; el.style.cursor = 'crosshair'; }
    });

    el.addEventListener('wheel', function (e) {
      if (self.mode !== 'candle' || !self.candles.length) return;
      e.preventDefault();
      var dir = e.deltaY > 0 ? 1 : -1;
      var next = Math.round(self.view.count * (dir > 0 ? 1.18 : 0.85));
      var maxCount = Math.min(400, self.candles.length);
      next = Math.max(30, Math.min(maxCount, next));
      // 缩放时尽量保持右端锚定
      var vis = self._visible();
      var right = self.view.offset;
      self.view.count = next;
      self.view.offset = Math.max(0, Math.min(self.candles.length - next, right));
      self.render();
    }, { passive: false });
  };

  Chart.prototype.setSize = function () {
    var r = this.canvas.getBoundingClientRect();
    var w = Math.max(1, Math.floor(r.width));
    var h = Math.max(1, Math.floor(r.height));
    this.dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== w * this.dpr || this.canvas.height !== h * this.dpr) {
      this.canvas.width = w * this.dpr;
      this.canvas.height = h * this.dpr;
    }
    this.W = w; this.H = h;
  };

  Chart.prototype.setCandles = function (candles) {
    this.mode = 'candle';
    this.candles = candles || [];
    this.minute = null;
    this.hover = -1;
    this.view.count = Math.min(110, Math.max(30, this.candles.length));
    this.view.offset = 0;
    this.render();
  };

  Chart.prototype.setMinute = function (m) {
    this.mode = 'minute';
    this.minute = m;
    this.hover = -1;
    this.render();
  };

  Chart.prototype._visible = function () {
    var n = Math.min(this.view.count, this.candles.length);
    var end = this.candles.length - this.view.offset;
    return Math.max(1, Math.min(n, end));
  };

  Chart.prototype._step = function () {
    var w = this.W - PAD.l - PAD.r;
    return w / this._visible();
  };

  Chart.prototype._hoverAt = function (x, y) {
    var idx = -1;
    if (this.mode === 'candle' && this.candles.length) {
      var vis = this._visible();
      var step = this._step();
      var start = this.candles.length - this.view.offset - vis;
      var i = Math.floor((x - PAD.l) / step);
      if (i >= 0 && i < vis) idx = start + i;
    } else if (this.mode === 'minute' && this.minute && this.minute.points.length) {
      var pts = this.minute.points;
      var pw = this.W - PAD.l - PAD.r;
      var j = Math.round(((x - PAD.l) / pw) * 240);
      idx = Math.max(0, Math.min(pts.length - 1, j));
      if (x < PAD.l - 4 || x > this.W - PAD.r + 4) idx = -1;
    }
    this.hover = idx;
    this.render();
  };

  Chart.prototype.render = function () {
    if (!this.W) this.setSize();
    var ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (this.mode === 'candle') this._drawCandles();
    else if (this.minute) this._drawMinute();
    else this._drawPlaceholder('加载行情…');
    this._updateLegend();
  };


  /** 叠加层：持仓成本线 + 成交点（买卖标记） */
  Chart.prototype.setOverlay = function (o) {
    this.overlay = o || null;
    this.render();
  };

  /** 把成交时间折算成分时图的第几个点（0~240，跳过午休） */
  function minuteIndex(iso) {
    var d = new Date(iso);
    var mins = d.getHours() * 60 + d.getMinutes();
    if (mins < 570 || mins > 900) return -1;
    var m = mins >= 780 ? mins - 90 : mins;
    return Math.max(0, Math.min(240, m - 570));
  }

  function sameDay(iso, ymd) {
    var d = new Date(iso);
    var p2 = function (x) { return x < 10 ? '0' + x : x; };
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) === ymd;
  }

  /** 画成本虚线（带标签） */
  function costLine(ctx, rect, y, cost, qty) {
    if (!(cost > 0) || y < rect.y - 1 || y > rect.y + rect.h + 1) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(231,193,74,0.85)';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rect.x, y); ctx.lineTo(rect.x + rect.w, y);
    ctx.stroke();
    ctx.setLineDash([]);
    var label = '成本 ' + fmt(cost, 3);
    ctx.font = '10px -apple-system, "PingFang SC"';
    var w = ctx.measureText(label).width + 10;
    var lx = rect.x + 8;
    ctx.fillStyle = 'rgba(231,193,74,0.16)';
    ctx.fillRect(lx, y - 8, w, 15);
    ctx.fillStyle = 'rgba(231,193,74,0.95)';
    ctx.textAlign = 'left';
    ctx.fillText(label, lx + 5, y + 3.5);
    ctx.restore();
  }

  /** 画买卖标记：买入红色上三角，卖出绿色下三角 */
  function tradeMark(ctx, x, y, side) {
    ctx.save();
    ctx.fillStyle = side === 'buy' ? '#e5484d' : '#2fa36b';
    ctx.beginPath();
    if (side === 'buy') {
      ctx.moveTo(x, y - 4); ctx.lineTo(x - 4.5, y + 4); ctx.lineTo(x + 4.5, y + 4);
    } else {
      ctx.moveTo(x, y + 4); ctx.lineTo(x - 4.5, y - 4); ctx.lineTo(x + 4.5, y - 4);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  Chart.prototype._drawPlaceholder = function (text) {
    var ctx = this.ctx;
    ctx.fillStyle = C.axis;
    ctx.font = '12px -apple-system, "PingFang SC"';
    ctx.textAlign = 'center';
    ctx.fillText(text, this.W / 2, this.H / 2);
    ctx.textAlign = 'left';
  };

  Chart.prototype._drawCandles = function () {
    var ctx = this.ctx, W = this.W, H = this.H;
    var cs = this.candles;
    if (!cs.length) { this._drawPlaceholder('暂无行情'); return; }

    var priceRect = {
      x: PAD.l, y: PAD.t,
      w: W - PAD.l - PAD.r,
      h: H - PAD.t - PAD.b - VOL_H - VOL_GAP
    };
    var volRect = {
      x: priceRect.x, y: priceRect.y + priceRect.h + VOL_GAP,
      w: priceRect.w, h: VOL_H
    };

    var vis = this._visible();
    var start = cs.length - this.view.offset - vis;
    var end = start + vis;
    var step = priceRect.w / vis;
    var body = Math.max(1, Math.min(13, step * 0.62));

    var m5 = this._m5 || (this._m5 = ma(cs, 5));
    var m10 = this._m10 || (this._m10 = ma(cs, 10));
    var m20 = this._m20 || (this._m20 = ma(cs, 20));

    var min = Infinity, max = -Infinity, vmax = 0;
    for (var i = start; i < end; i++) {
      var c = cs[i];
      if (c.l < min) min = c.l;
      if (c.h > max) max = c.h;
      if (c.v > vmax) vmax = c.v;
      [m5[i], m10[i], m20[i]].forEach(function (v) {
        if (v !== null && v !== undefined) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      });
    }
    if (!isFinite(min) || !isFinite(max)) { this._drawPlaceholder('暂无行情'); return; }
    var padY = (max - min) * 0.08 || 0.01;
    min -= padY; max += padY;

    var yOf = function (p) { return priceRect.y + (max - p) / (max - min) * priceRect.h; };
    var xOf = function (idx) { return priceRect.x + (idx - start) * step + step / 2; };

    // 网格 + 价格轴
    ctx.font = '10px -apple-system, "PingFang SC"';
    ctx.textAlign = 'left';
    for (var g = 0; g <= 4; g++) {
      var yy = priceRect.y + priceRect.h * g / 4;
      ctx.strokeStyle = C.grid;
      ctx.beginPath(); ctx.moveTo(priceRect.x, yy); ctx.lineTo(priceRect.x + priceRect.w, yy); ctx.stroke();
      ctx.fillStyle = C.axis;
      ctx.fillText(fmt(max - (max - min) * g / 4), priceRect.x + priceRect.w + 6, yy + 3.5);
    }

    // 时间轴
    var labelEvery = Math.max(1, Math.ceil(vis / 6));
    ctx.textAlign = 'center';
    for (var k = start; k < end; k++) {
      if ((k - start) % labelEvery !== 0) continue;
      var d = cs[k].t || '';
      var tx = Math.max(priceRect.x + 22, Math.min(priceRect.x + priceRect.w - 22, xOf(k)));
      ctx.fillStyle = C.axis;
      ctx.fillText(d.slice(5), tx, priceRect.y + priceRect.h + VOL_H + VOL_GAP + 12);
    }

    // 成交量
    ctx.strokeStyle = C.grid;
    ctx.beginPath();
    ctx.moveTo(volRect.x, volRect.y); ctx.lineTo(volRect.x + volRect.w, volRect.y); ctx.stroke();
    for (var j = start; j < end; j++) {
      var cc = cs[j];
      var vh = vmax > 0 ? Math.max(1, cc.v / vmax * volRect.h) : 1;
      ctx.fillStyle = cc.c >= cc.o ? 'rgba(229,72,77,0.55)' : 'rgba(47,163,107,0.55)';
      ctx.fillRect(xOf(j) - body / 2, volRect.y + volRect.h - vh, body, vh);
    }

    // K 线
    for (var m = start; m < end; m++) {
      var bar = cs[m];
      var rise = bar.c >= bar.o;
      ctx.strokeStyle = rise ? C.up : C.down;
      ctx.fillStyle = rise ? C.up : C.down;
      var x = xOf(m);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yOf(bar.h));
      ctx.lineTo(Math.round(x) + 0.5, yOf(bar.l));
      ctx.stroke();
      var yo = yOf(bar.o), yc = yOf(bar.c);
      var top = Math.min(yo, yc), hgt = Math.max(1, Math.abs(yc - yo));
      ctx.fillRect(x - body / 2, top, body, hgt);
    }

    // 均线
    var self = this;
    function line(arr, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      var started = false;
      for (var i2 = start; i2 < end; i2++) {
        var v = arr[i2];
        if (v === null || v === undefined) { started = false; continue; }
        var px = xOf(i2), py = yOf(v);
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    line(m5, C.ma5); line(m10, C.ma10); line(m20, C.ma20);

    // 叠加层：成本线 + 成交点（日 K 按日期对位，周/月不画标记）
    if (this.overlay) {
      var ov2 = this.overlay;
      if (ov2.cost > 0) costLine(ctx, priceRect, yOf(ov2.cost), ov2.cost, ov2.qty);
      var byDate = {};
      (ov2.trades || []).forEach(function (t) {
        var d = new Date(t.time);
        var pad2 = function (x) { return x < 10 ? '0' + x : x; };
        var key = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
        (byDate[key] = byDate[key] || []).push(t);
      });
      for (var mk = start; mk < end; mk++) {
        var list = byDate[cs[mk].t];
        if (!list) continue;
        var bx = xOf(mk);
        list.slice(-4).forEach(function (t, ix) {
          var my = yOf(t.price) + (t.side === 'buy' ? -8 - ix * 8 : 8 + ix * 8);
          tradeMark(ctx, bx, Math.max(priceRect.y + 4, Math.min(priceRect.y + priceRect.h - 4, my)), t.side);
        });
      }
    }

    // 十字光标
    if (this.hover >= start && this.hover < end) {
      var hb = cs[this.hover];
      var hx = xOf(this.hover), hy = yOf(hb.c);
      ctx.strokeStyle = C.cross;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, priceRect.y); ctx.lineTo(hx, volRect.y + volRect.h);
      ctx.moveTo(priceRect.x, hy); ctx.lineTo(priceRect.x + priceRect.w, hy);
      ctx.stroke();
      ctx.setLineDash([]);
      var label = fmt(hb.c);
      ctx.fillStyle = '#2b3239';
      var tw = ctx.measureText(label).width + 10;
      ctx.fillRect(priceRect.x + priceRect.w + 2, hy - 8, tw, 16);
      ctx.fillStyle = '#dfe3e8';
      ctx.textAlign = 'left';
      ctx.fillText(label, priceRect.x + priceRect.w + 7, hy + 3.5);

      var pct = this.prevClose > 0 ? ((hb.c - this.prevClose) / this.prevClose * 100) : 0;
      var rows = [
        hb.t,
        '开 ' + fmt(hb.o) + '   高 ' + fmt(hb.h),
        '低 ' + fmt(hb.l) + '   收 ' + fmt(hb.c),
        (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%   量 ' + fmtVol(hb.v)
      ];
      this._tip(rows, 12, 14);
    }
  };

  Chart.prototype._tip = function (rows, x, y) {
    var ctx = this.ctx;
    ctx.font = '11px -apple-system, "PingFang SC"';
    var w = 0;
    rows.forEach(function (r) { w = Math.max(w, ctx.measureText(r).width); });
    w += 20;
    var lh = 16, h = rows.length * lh + 10;
    ctx.fillStyle = 'rgba(18,21,26,0.92)';
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 6); else ctx.rect(x, y, w, h);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#c3cad3';
    ctx.textAlign = 'left';
    rows.forEach(function (r, i) { ctx.fillText(r, x + 10, y + 18 + i * lh); });
  };

  Chart.prototype._drawMinute = function () {
    var ctx = this.ctx, W = this.W, H = this.H;
    var pts = this.minute.points || [];
    if (!pts.length) { this._drawPlaceholder('暂无分时数据'); return; }

    var priceRect = {
      x: PAD.l, y: PAD.t,
      w: W - PAD.l - PAD.r,
      h: H - PAD.t - PAD.b - 6
    };
    var prev = this.minute.prevClose || this.prevClose || pts[0].price;
    var min = prev, max = prev;
    pts.forEach(function (p) {
      var hi = Math.max(p.price, p.avg || p.price), lo = Math.min(p.price, p.avg || p.price);
      if (hi > max) max = hi;
      if (lo < min) min = lo;
    });
    var span = Math.max(Math.abs(max - prev), Math.abs(prev - min), prev * 0.005);
    max = prev + span * 1.08; min = prev - span * 1.08;

    var yOf = function (p) { return priceRect.y + (max - p) / (max - min) * priceRect.h; };
    var xOf = function (i) { return priceRect.x + (i / 240) * priceRect.w; };

    ctx.font = '10px -apple-system, "PingFang SC"';
    for (var g = 0; g <= 4; g++) {
      var pl = max - (max - min) * g / 4;
      var yy = yOf(pl);
      ctx.strokeStyle = Math.abs(pl - prev) < 1e-9 ? 'rgba(255,255,255,0.16)' : C.grid;
      ctx.setLineDash(Math.abs(pl - prev) < 1e-9 ? [4, 4] : []);
      ctx.beginPath(); ctx.moveTo(priceRect.x, yy); ctx.lineTo(priceRect.x + priceRect.w, yy); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = pl > prev ? 'rgba(229,72,77,0.85)' : pl < prev ? 'rgba(47,163,107,0.85)' : C.axis;
      ctx.textAlign = 'left';
      ctx.fillText(fmt(pl), priceRect.x + priceRect.w + 6, yy + 3.5);
      var pct = (pl - prev) / prev * 100;
      if (Math.abs(pct) > 1e-9) {
        ctx.fillText((pct > 0 ? '+' : '') + pct.toFixed(2) + '%', priceRect.x + priceRect.w + 6, yy + 14);
      }
    }

    // 时间刻度
    var marks = [0, 60, 120, 180, 240];
    var labels = ['09:30', '10:30', '11:30/13:00', '14:00', '15:00'];
    ctx.textAlign = 'center';
    marks.forEach(function (mk, i) {
      ctx.fillStyle = C.axis;
      var tx = Math.max(priceRect.x + 24, Math.min(priceRect.x + priceRect.w - 24, xOf(mk)));
      ctx.fillText(labels[i], tx, priceRect.y + priceRect.h + 13);
    });

    // 面积
    var grad = ctx.createLinearGradient(0, priceRect.y, 0, priceRect.y + priceRect.h);
    grad.addColorStop(0, 'rgba(90,169,247,0.22)');
    grad.addColorStop(1, 'rgba(90,169,247,0.01)');
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(pts[0].price));
    pts.forEach(function (p, i) { ctx.lineTo(xOf(i), yOf(p.price)); });
    ctx.lineTo(xOf(pts.length - 1), priceRect.y + priceRect.h);
    ctx.lineTo(xOf(0), priceRect.y + priceRect.h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.strokeStyle = '#5aa9f7';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    pts.forEach(function (p, i) {
      if (i === 0) ctx.moveTo(xOf(i), yOf(p.price)); else ctx.lineTo(xOf(i), yOf(p.price));
    });
    ctx.stroke();
    ctx.lineWidth = 1;

    ctx.strokeStyle = C.ma5;
    ctx.beginPath();
    var on = false;
    pts.forEach(function (p, i) {
      if (!(p.avg > 0)) return;
      if (!on) { ctx.moveTo(xOf(i), yOf(p.avg)); on = true; } else ctx.lineTo(xOf(i), yOf(p.avg));
    });
    ctx.stroke();

    // 叠加层：成本线 + 今日成交点
    if (this.overlay) {
      var ov = this.overlay;
      if (ov.cost > 0) costLine(ctx, priceRect, yOf(ov.cost), ov.cost, ov.qty);
      var today = new Date();
      var todayKey2 = today.getFullYear() + '-' +
        (today.getMonth() + 1 < 10 ? '0' : '') + (today.getMonth() + 1) + '-' +
        (today.getDate() < 10 ? '0' : '') + today.getDate();
      (ov.trades || []).forEach(function (t) {
        if (!sameDay(t.time, todayKey2)) return;
        var idx = minuteIndex(t.time);
        if (idx < 0) return;
        tradeMark(ctx, xOf(idx), yOf(t.price), t.side);
      });
    }

    if (this.hover >= 0 && this.hover < pts.length) {
      var p = pts[this.hover];
      var hx = xOf(this.hover), hy = yOf(p.price);
      ctx.strokeStyle = C.cross;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, priceRect.y); ctx.lineTo(hx, priceRect.y + priceRect.h);
      ctx.moveTo(priceRect.x, hy); ctx.lineTo(priceRect.x + priceRect.w, hy);
      ctx.stroke();
      ctx.setLineDash([]);
      var pct2 = (p.price - prev) / prev * 100;
      this._tip([
        p.t,
        '价格 ' + fmt(p.price) + '   ' + (pct2 >= 0 ? '+' : '') + pct2.toFixed(2) + '%',
        '均价 ' + fmt(p.avg)
      ], 12, 14);
    }
  };

  Chart.prototype._updateLegend = function () {
    if (!this.legendEl) return;
    if (this.mode === 'candle') {
      var i = this.hover >= 0 ? this.hover : this.candles.length - 1;
      if (i < 0 || !this.candles[i]) { this.legendEl.innerHTML = ''; return; }
      var m5 = this._m5 ? this._m5[i] : null;
      var m10 = this._m10 ? this._m10[i] : null;
      var m20 = this._m20 ? this._m20[i] : null;
      this.legendEl.innerHTML =
        '<span>MA5 <em style="color:' + C.ma5 + '">' + fmt(m5) + '</em></span>' +
        '<span>MA10 <em style="color:' + C.ma10 + '">' + fmt(m10) + '</em></span>' +
        '<span>MA20 <em style="color:' + C.ma20 + '">' + fmt(m20) + '</em></span>' +
        '<span style="margin-left:auto;color:#6b7480">滚轮缩放 · 拖动平移</span>';
    } else if (this.minute) {
      var pts = this.minute.points || [];
      var p = this.hover >= 0 && pts[this.hover] ? pts[this.hover] : pts[pts.length - 1];
      this.legendEl.innerHTML = p
        ? '<span>分时 <em style="color:#5aa9f7">' + fmt(p.price) + '</em></span>' +
          '<span>均价 <em style="color:' + C.ma5 + '">' + fmt(p.avg) + '</em></span>' +
          '<span>昨收 <em>' + fmt(this.minute.prevClose) + '</em></span>'
        : '';
    }
  };

  /* ── 资金曲线 ─────────────────────────── */
  function drawEquity(canvas, points, initialCash) {
    var dpr = window.devicePixelRatio || 1;
    var r = canvas.getBoundingClientRect();
    var W = Math.max(1, Math.floor(r.width)), H = Math.max(1, Math.floor(r.height));
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width = W * dpr; canvas.height = H * dpr;
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var pad = { l: 6, r: 68, t: 12, b: 18 };
    var pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    if (!points || points.length < 2) {
      ctx.fillStyle = C.axis;
      ctx.font = '12px -apple-system, "PingFang SC"';
      ctx.textAlign = 'center';
      ctx.fillText('交易后开始记录资金曲线', W / 2, H / 2);
      ctx.textAlign = 'left';
      return;
    }

    var vals = points.map(function (p) { return p.v; });
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    if (initialCash) { min = Math.min(min, initialCash); max = Math.max(max, initialCash); }
    var span = Math.max(max - min, Math.abs(max) * 0.002, 1);
    min -= span * 0.15; max += span * 0.15;

    var axisFmt = function (v) {
      if (span >= 20000) return (v / 10000).toFixed(1) + '万';
      return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    };

    var yOf = function (v) { return pad.t + (max - v) / (max - min) * ph; };
    var xOf = function (i) { return pad.l + (i / (points.length - 1)) * pw; };

    ctx.font = '10px -apple-system, "PingFang SC"';
    for (var g = 0; g <= 3; g++) {
      var v = max - (max - min) * g / 3;
      var yy = yOf(v);
      ctx.strokeStyle = C.grid;
      ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(pad.l + pw, yy); ctx.stroke();
      ctx.fillStyle = C.axis;
      ctx.fillText(axisFmt(v), pad.l + pw + 6, yy + 3.5);
    }

    if (initialCash) {
      var by = yOf(initialCash);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(pad.l, by); ctx.lineTo(pad.l + pw, by); ctx.stroke();
      ctx.setLineDash([]);
    }

    var last = vals[vals.length - 1];
    var gain = last >= (initialCash || vals[0]);
    var color = gain ? C.up : C.down;
    var grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
    grad.addColorStop(0, gain ? 'rgba(229,72,77,0.22)' : 'rgba(47,163,107,0.22)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');

    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(vals[0]));
    for (var i = 1; i < vals.length; i++) ctx.lineTo(xOf(i), yOf(vals[i]));
    ctx.lineTo(xOf(vals.length - 1), pad.t + ph);
    ctx.lineTo(xOf(0), pad.t + ph);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(vals[0]));
    for (var j = 1; j < vals.length; j++) ctx.lineTo(xOf(j), yOf(vals[j]));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.lineWidth = 1;

    ctx.beginPath();
    ctx.arc(xOf(vals.length - 1), yOf(last), 2.6, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    // 左上角读数 + 底部时间
    ctx.textAlign = 'left';
    ctx.font = '11px -apple-system, "PingFang SC"';
    ctx.fillStyle = C.axis;
    ctx.fillText('当前总资产', pad.l + 2, pad.t + 4);
    ctx.font = '13px -apple-system, "PingFang SC"';
    ctx.fillStyle = color;
    var lastTxt = Math.round(last).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    var w0 = ctx.measureText(lastTxt).width;
    ctx.fillText(lastTxt, pad.l + 2, pad.t + 22);
    if (initialCash) {
      var diff = last - initialCash;
      ctx.font = '11px -apple-system, "PingFang SC"';
      ctx.fillText((diff >= 0 ? '+' : '') + Math.round(diff).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','),
                   pad.l + 8 + w0, pad.t + 22);
    }

    var fmtDay = function (iso) {
      var d = new Date(iso);
      var p2 = function (x) { return x < 10 ? '0' + x : x; };
      return p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
    };
    ctx.font = '10px -apple-system, "PingFang SC"';
    ctx.fillStyle = C.axis;
    ctx.textAlign = 'left';
    ctx.fillText(fmtDay(points[0].t), pad.l, pad.t + ph + 12);
    ctx.textAlign = 'right';
    ctx.fillText(fmtDay(points[points.length - 1].t), pad.l + pw, pad.t + ph + 12);
    ctx.textAlign = 'left';
  }

  window.SimChart = { Chart: Chart, drawEquity: drawEquity, fmt: fmt, fmtVol: fmtVol };
})();
