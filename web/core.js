/* 交易核心逻辑：纯函数，无 DOM 依赖，可在 node 下直接测试 */
(function (global) {
  'use strict';

  var CFG = {
    commissionRate: 0.00025,   // 佣金 万2.5
    commissionMin: 5,          // 单笔最低 5 元
    transferRate: 0.00001,     // 过户费 万0.1（双向）
    stampRate: 0.0005,         // 印花税 千0.5（仅卖出）
    lotSize: 100,              // 一手 100 股
    initialCash: 1000000,
    slippage: 0.001,           // 现价成交滑点 0.1%（买入向上、卖出向下，永远对你不利）
    fillRatio: 0.5,            // 限价单每轮最多成交剩余量的 50%（排队 / 部分成交）
    marginRateAnnual: 0.086,   // 配资年化利率 8.6%，按自然日计息
    marginWarn: 1.15,          // 维持担保比例低于 115% 预警
    marginCall: 1.05,          // 低于 105% 强制平仓（场外配资口径：总资产 / 配资）
    maxLeverage: 10,           // 杠杆上限
    forceCloseChunk: 10000     // 强平单笔最多卖出的股数
  };

  function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
  function round3(n) { return Math.round((n + Number.EPSILON) * 1000) / 1000; }

  /** A 股最小变动价位 0.01，向下/向上取整到分 */
  function tick(price, dir) {
    var p = Math.round(price * 100) / 100;
    if (dir > 0) p = Math.ceil(price * 100) / 100;
    if (dir < 0) p = Math.floor(price * 100) / 100;
    return Math.max(0.01, round2(p));
  }

  /** 手续费拆解 */
  function fees(side, price, qty) {
    var amount = round2(price * qty);
    if (qty <= 0 || amount <= 0) {
      return { amount: 0, commission: 0, transfer: 0, stamp: 0, total: 0 };
    }
    var commission = Math.max(amount * CFG.commissionRate, CFG.commissionMin);
    var transfer = amount * CFG.transferRate;
    var stamp = side === 'sell' ? amount * CFG.stampRate : 0;
    return {
      amount: amount,
      commission: round2(commission),
      transfer: round2(transfer),
      stamp: round2(stamp),
      total: round2(commission + transfer + stamp)
    };
  }

  /** 现价成交价：按最新价朝不利方向吃 0.1% 滑点，取整到分 */
  function marketFill(side, price) {
    if (!(price > 0)) return 0;
    var p = side === 'buy' ? price * (1 + CFG.slippage) : price * (1 - CFG.slippage);
    if (side === 'buy') return Math.max(0.01, Math.ceil(p * 100) / 100);
    return Math.max(0.01, Math.floor(p * 100) / 100);
  }

  function todayKey(d) {
    var x = d || new Date();
    var m = x.getMonth() + 1, day = x.getDate();
    return x.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
  }

  function newState(principal, leverage) {
    var p0 = Number(principal) > 0 ? Number(principal) : CFG.initialCash;
    var lev = Number(leverage) >= 1 ? Math.min(CFG.maxLeverage, Number(leverage)) : 1;
    var debt = round2(p0 * (lev - 1));
    var now = new Date().toISOString();
    return {
      version: 2,
      createdAt: now,
      principal: round2(p0),        // 自有本金（收益率的分母）
      leverage: lev,                // 杠杆倍数
      debt: debt,                   // 配资负债
      interest: 0,                  // 累计已计利息
      initialCash: round2(p0),      // 兼容字段：本金
      cash: round2(p0 + debt),
      positions: {},          // code -> {code,name,qty,available,cost,lastBuy}
      orders: [],             // 委托
      trades: [],             // 成交
      equity: [],             // 资金曲线 [{t,v}]
      watchlist: ['sh600519', 'sz000858', 'sz300750', 'sh601318', 'sz002594', 'sh510300'],
      tradeDate: todayKey(),      // 用于 T+1 滚动
      lastInterestDay: todayKey(),// 上次计息日
      seq: 1
    };
  }

  function nextId(state, prefix) {
    state.seq = (state.seq || 1) + 1;
    return prefix + Date.now().toString(36) + '-' + state.seq;
  }

  /** 旧存档补字段：没有 principal / leverage 的按无杠杆处理 */
  function migrate(state) {
    if (!state) return state;
    if (!(state.principal > 0)) state.principal = state.initialCash || CFG.initialCash;
    if (!(state.leverage >= 1)) state.leverage = 1;
    if (!(state.debt >= 0)) state.debt = 0;
    if (!(state.interest >= 0)) state.interest = 0;
    if (!state.lastInterestDay) state.lastInterestDay = state.tradeDate || todayKey();
    return state;
  }

  /** 按自然日计提配资利息，现金不够就滚进负债 */
  function accrueInterest(state, dayKey) {
    if (!(state.debt > 0)) { state.lastInterestDay = dayKey; return 0; }
    var from = state.lastInterestDay || dayKey;
    var days = Math.max(0, Math.round((Date.parse(dayKey) - Date.parse(from)) / 86400000));
    if (!days) return 0;
    var fee = round2(state.debt * CFG.marginRateAnnual / 365 * days);
    if (fee <= 0) { state.lastInterestDay = dayKey; return 0; }
    state.interest = round2((state.interest || 0) + fee);
    if (state.cash >= fee) {
      state.cash = round2(state.cash - fee);
    } else {
      state.debt = round2(state.debt + (fee - state.cash));
      state.cash = 0;
    }
    state.lastInterestDay = dayKey;
    return fee;
  }

  /** 跨交易日时把持仓全部置为可卖（T+1 解禁） */
  function rollDay(state, dayKey) {
    var k = dayKey || todayKey();
    migrate(state);
    if (state.tradeDate === k) return false;
    accrueInterest(state, k);
    Object.keys(state.positions).forEach(function (code) {
      var p = state.positions[code];
      p.available = p.qty;
    });
    state.tradeDate = k;
    return true;
  }

  /** 可买数量（按价格与手续费估算，整手） */
  function maxBuyQty(state, price) {
    if (!(price > 0)) return 0;
    var lots = Math.floor(state.cash / (price * CFG.lotSize * (1 + CFG.commissionRate + CFG.transferRate)));
    var qty = Math.max(0, lots) * CFG.lotSize;
    // 最低佣金 5 元会让小额订单额外吃钱，逐手回收
    while (qty > 0 && state.cash < round2(price * qty) + fees('buy', price, qty).total) {
      qty -= CFG.lotSize;
    }
    return qty;
  }

  function availableQty(state, code) {
    var p = state.positions[code];
    return p ? p.available : 0;
  }

  /** 下单前校验，返回 null 表示通过。opts 可带 limitUp / limitDown 做涨跌停校验 */
  function checkOrder(state, side, code, price, qty, opts) {
    var o = opts || {};
    if (state.over) return '账户已强制平仓，请重新开局';
    if (!(price > 0)) return '价格无效';
    if (!(qty > 0) || qty % CFG.lotSize !== 0) return '数量必须是 ' + CFG.lotSize + ' 的整数倍';
    if (o.limitUp > 0 && side === 'buy' && price > o.limitUp + 1e-9) {
      return '买入价不能高于涨停价 ' + round2(o.limitUp).toFixed(2) + ' 元';
    }
    if (o.limitDown > 0 && side === 'sell' && price < o.limitDown - 1e-9) {
      return '卖出价不能低于跌停价 ' + round2(o.limitDown).toFixed(2) + ' 元';
    }
    if (side === 'buy') {
      var need = round2(price * qty) + fees('buy', price, qty).total;
      if (need > state.cash + 1e-6) return '可用资金不足（需 ' + need.toFixed(2) + ' 元）';
    } else if (side === 'sell') {
      var avail = availableQty(state, code);
      if (qty > avail) return '可卖数量不足（可卖 ' + avail + ' 股，T+1 当日买入不可卖）';
    } else {
      return '方向错误';
    }
    return null;
  }

  /** 成交落账 */
  function execute(state, side, code, name, price, qty, meta) {
    var f = fees(side, price, qty);
    var now = new Date();
    var trade = {
      id: nextId(state, 't'),
      time: now.toISOString(),
      code: code, name: name || code, side: side,
      price: round2(price), qty: qty,
      amount: f.amount, fee: f.total,
      stamp: f.stamp, commission: f.commission
    };
    if (side === 'buy') {
      var p = state.positions[code];
      if (!p) {
        p = state.positions[code] = { code: code, name: name || code, qty: 0, available: 0, cost: 0, lastBuy: null };
      }
      p.name = name || p.name;
      var oldCost = p.cost * p.qty;
      p.qty += qty;
      p.cost = round3((oldCost + f.amount + f.total) / p.qty);   // 成本含费用
      p.lastBuy = todayKey(now);
      state.cash = round2(state.cash - f.amount - f.total);
    } else {
      var q = state.positions[code];
      if (!q) return null;
      q.qty -= qty;
      q.available -= qty;
      state.cash = round2(state.cash + f.amount - f.total);
      trade.realized = round2((price - q.cost) * qty - f.total);
      if (q.qty <= 0) delete state.positions[code];
    }
    state.trades.unshift(trade);
    if (state.trades.length > 500) state.trades.length = 500;
    return trade;
  }

  /** 挂单（限价） */
  function placeLimit(state, side, code, name, price, qty, meta) {
    var err = checkOrder(state, side, code, price, qty);
    if (err) return { error: err };
    var order = {
      id: nextId(state, 'o'),
      time: new Date().toISOString(),
      code: code, name: name || code, side: side,
      price: round2(price), qty: qty, filled: 0,
      status: 'pending'
    };
    state.orders.unshift(order);
    if (state.orders.length > 300) state.orders.length = 300;
    return { order: order };
  }

  /**
   * 用最新行情撮合未成交的限价单。
   * 排队模型：最新价必须「严格穿过」委托价才轮到成交（仅触及不算，前面还有人在排队），
   * 且每轮只成交剩余量的一半（不足一手按一手），剩下的下一轮再排队。
   */
  function matchOrders(state, quoteMap, opts) {
    var filled = [];
    var o = opts || {};
    for (var i = state.orders.length - 1; i >= 0; i--) {
      var ord = state.orders[i];
      if (ord.status !== 'pending' && ord.status !== 'partial') continue;
      var q = quoteMap && quoteMap[ord.code];
      if (!q || !(q.price > 0)) continue;
      var crossed = ord.side === 'buy'
        ? q.price < ord.price - 1e-9
        : q.price > ord.price + 1e-9;
      if (!crossed) continue;

      var remain = ord.qty - (ord.filled || 0);
      if (remain <= 0) continue;
      var step = Math.floor(remain * CFG.fillRatio / CFG.lotSize) * CFG.lotSize;
      if (step <= 0) step = Math.min(remain, CFG.lotSize);

      var err = checkOrder(state, ord.side, ord.code, ord.price, step);
      while (err && step > CFG.lotSize) {          // 资金 / 可卖不足时逐手缩小
        step -= CFG.lotSize;
        err = checkOrder(state, ord.side, ord.code, ord.price, step);
      }
      if (err) {
        ord.status = 'failed';
        ord.note = err;
        continue;
      }

      var t = execute(state, ord.side, ord.code, ord.name, ord.price, step, { fromOrder: ord.id });
      if (!t) continue;
      ord.filled = (ord.filled || 0) + step;
      ord.status = ord.filled >= ord.qty ? 'filled' : 'partial';
      ord.filledAt = new Date().toISOString();
      ord.tradeId = t.id;
      filled.push({ order: ord, trade: t });
    }
    return filled;
  }

  /**
   * 强制平仓：维持担保比例跌破追保线时，券商把持仓全部卖掉。
   * 强平时按担保品处置，忽略 T+1 与可卖数量；卖不完的部分按成本价折价处理。
   * 返回 { trades, gross, net, ratio, shortfall }，net <= 0 即穿仓。
   */
  function forceLiquidate(state, quoteMap, ratio) {
    var trades = [];
    var o = state.orders || [];
    for (var i = 0; i < o.length; i++) {
      if (o[i].status === 'pending' || o[i].status === 'partial') {
        o[i].status = 'cancelled';
        o[i].note = '强制平仓，委托作废';
      }
    }
    Object.keys(state.positions).forEach(function (code) {
      var p = state.positions[code];
      if (!p || !(p.qty > 0)) return;
      var q = quoteMap && quoteMap[code];
      var px = q && q.price > 0 ? marketFill('sell', q.price) : marketFill('sell', p.cost || 0);
      if (!(px > 0)) px = 0.01;
      p.available = p.qty;                       // 担保品处置，不受 T+1 限制
      var left = p.qty;
      var guard = 0;
      while (left > 0 && guard++ < 100) {
        var step = Math.min(left, CFG.forceCloseChunk);
        step = Math.floor(step / CFG.lotSize) * CFG.lotSize || Math.min(left, CFG.lotSize);
        var t = execute(state, 'sell', code, p.name, px, step, { forced: true });
        if (!t) break;
        t.note = '强制平仓';
        trades.push(t);
        left = state.positions[code] ? state.positions[code].qty : 0;
      }
      if (state.positions[code]) delete state.positions[code];
    });
    var gross = round2(state.cash);
    var net = round2(gross - (state.debt || 0));
    state.over = {
      at: new Date().toISOString(),
      ratio: ratio ? round2(ratio) : 0,
      gross: gross,
      net: net,
      shortfall: net < 0 ? round2(-net) : 0,
      principal: round2(state.principal || state.initialCash),
      initialCash: round2(state.principal || state.initialCash),
      since: state.createdAt || null,
      trades: trades.length
    };
    // 结算：配资方收走本息，剩下的净资产归用户；穿仓则归零（欠款仅记录，不再计入账户）
    state.cash = net > 0 ? net : 0;
    state.debt = 0;
    return { trades: trades, gross: gross, net: net, shortfall: state.over.shortfall, ratio: state.over.ratio };
  }

  function cancelOrder(state, id) {
    for (var i = 0; i < state.orders.length; i++) {
      if (state.orders[i].id === id && (state.orders[i].status === 'pending' || state.orders[i].status === 'partial')) {
        state.orders[i].status = 'cancelled';
        return true;
      }
    }
    return false;
  }

  /** 账户概览 */
  function portfolio(state, quoteMap) {
    var mv = 0, pnl = 0, rows = [];
    Object.keys(state.positions).forEach(function (code) {
      var p = state.positions[code];
      var q = quoteMap && quoteMap[code];
      var last = q && q.price > 0 ? q.price : p.cost;
      var value = round2(last * p.qty);
      var costValue = p.cost * p.qty;
      var floatPnl = round2(value - costValue);
      mv += value;
      pnl += floatPnl;
      rows.push({
        code: code, name: p.name, qty: p.qty, available: p.available,
        cost: round3(p.cost), price: last, value: value,
        pnl: floatPnl, pnlPct: costValue > 0 ? (floatPnl / costValue) * 100 : 0,
        dayPct: q ? q.changePct : 0,
        lastBuy: p.lastBuy || null
      });
    });
    rows.sort(function (a, b) { return b.value - a.value; });
    var gross = round2(state.cash + mv);
    var debt = round2(state.debt || 0);
    var total = round2(gross - debt);          // 净资产 = 总资产 − 负债
    var principal = state.principal > 0 ? state.principal : state.initialCash;
    return {
      cash: round2(state.cash),
      marketValue: round2(mv),
      gross: gross,                            // 含配资的总资产
      debt: debt,
      principal: round2(principal),
      leverage: state.leverage || 1,
      interest: round2(state.interest || 0),
      total: total,
      floatPnl: round2(pnl),
      totalPnl: round2(total - principal),
      returnPct: principal > 0 ? ((total - principal) / principal) * 100 : 0,
      marginRatio: debt > 0 ? gross / debt : 0,  // 维持担保比例
      positions: rows
    };
  }

  /** 资金曲线打点：间隔 60s 或强制 */
  function recordEquity(state, total, force) {
    var now = Date.now();
    var last = state.equity[state.equity.length - 1];
    if (!force && last && now - new Date(last.t).getTime() < 60 * 1000) return false;
    state.equity.push({ t: new Date(now).toISOString(), v: round2(total) });
    if (state.equity.length > 3000) state.equity.splice(0, state.equity.length - 3000);
    return true;
  }

  /** 交易时段判断（A 股：9:30-11:30 / 13:00-15:00，周末休市） */
  function marketPhase(d) {
    var x = d || new Date();
    var day = x.getDay();
    if (day === 0 || day === 6) return { open: false, label: '休市' };
    var mins = x.getHours() * 60 + x.getMinutes();
    if (mins >= 570 && mins <= 690) return { open: true, label: '交易中' };
    if (mins >= 780 && mins <= 900) return { open: true, label: '交易中' };
    if (mins < 570) return { open: false, label: '未开盘' };
    if (mins > 690 && mins < 780) return { open: false, label: '午间休市' };
    return { open: false, label: '已收盘' };
  }

  var Core = {
    CFG: CFG,
    round2: round2,
    tick: tick,
    marketFill: marketFill,
    fees: fees,
    todayKey: todayKey,
    newState: newState,
    migrate: migrate,
    accrueInterest: accrueInterest,
    rollDay: rollDay,
    maxBuyQty: maxBuyQty,
    availableQty: availableQty,
    checkOrder: checkOrder,
    execute: execute,
    placeLimit: placeLimit,
    matchOrders: matchOrders,
    cancelOrder: cancelOrder,
    forceLiquidate: forceLiquidate,
    portfolio: portfolio,
    recordEquity: recordEquity,
    marketPhase: marketPhase
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  global.SimCore = Core;
})(typeof window !== 'undefined' ? window : globalThis);
