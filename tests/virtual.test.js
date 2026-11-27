/* 虚拟标的（QuotOS Aurora）自检：node tests/virtual.test.js */
require('../web/virtual.js');
const V = globalThis.VirtualMarket;

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++; else { fail++; console.log('FAIL ' + label); }
}
function near(a, b, tol, label) {
  ok(Math.abs(a - b) <= tol, `${label} (got ${a}, expect ~${b})`);
}

const bars = V.allBars();
ok(bars.length > 800, '日线数量 > 800');
ok(bars[0].t === '2023-05-23', '首根 K 线为 C 轮当日');
ok(bars.every(b => b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c)), 'OHLC 关系合法');
ok(bars.every(b => b.c > 0 && b.v > 0), '价格与成交量为正');

// 锚点必须精确落位（融资轮次收盘价）
const byDate = {};
bars.forEach(b => { byDate[b.t] = b; });
near(byDate['2023-05-23'].c, 9.84, 0.001, 'C 轮锚点收盘');
near(byDate['2025-09-02'].c, 175.70, 0.001, 'F 轮锚点收盘');
near(byDate['2026-05-20'].c, 534.50, 0.001, 'H 轮锚点收盘');

// IPO 剧情
near(byDate['2026-11-19'].o, 800, 0.001, 'IPO 开盘价');
ok(byDate['2026-11-24'].c < 600, '11-24 跌破 600 元发行价');
ok(byDate['2026-11-19'].c > byDate['2026-05-20'].c, 'IPO 收盘高于 H 轮');

// 报价字段
const q = V.quote();
ok(q.code === 'vqAURORA' && q.name === 'QuotOS Aurora', '代码与名称');
ok(q.price > 0 && q.prevClose > 0, '报价有效');
near(q.change, q.price - q.prevClose, 0.011, '涨跌额 = 现价 - 昨收');
near(q.changePct, (q.price - q.prevClose) / q.prevClose * 100, 0.02, '涨跌幅一致');
ok(q.high >= q.price && q.low <= q.price, '现价落在当日高低之间');
ok(q.marketCap > 100000, '市值以亿元计（> 10 万亿）');

// K 线周期聚合
const day = V.kline('day', 300);
const week = V.kline('week', 300);
const month = V.kline('month', 300);
ok(day.length === 300, '日线取 300 根');
ok(week.length < day.length && week.length > 50, '周线数量少于日线');
ok(month.length < week.length, '月线数量少于周线');
ok(day[day.length - 1].t === q.time.slice(0, 4) + '-' + q.time.slice(4, 6) + '-' + q.time.slice(6, 8), '最后一根为今日');
near(day[day.length - 1].c, q.price, 0.02, '今日收盘同步实时价');

// 分时
const m = V.minute();
ok(m.points.length > 2, '分时点数');
ok(m.prevClose === q.prevClose, '分时昨收与报价一致');
ok(m.points.every(p => p.price > 0 && p.avg > 0), '分时价格有效');
ok(m.points[0].t === '09:30', '分时从 09:30 开始');

// 搜索
ok(V.search('aurora').length === 1, '英文搜索命中');
ok(V.search('极光').length === 1, '中文搜索命中');
ok(V.search('茅台').length === 0, '无关关键词不命中');

// 确定性：两次取同一根历史 K 线必须一致
const a1 = V.kline('day', 5).slice(0, 3).map(x => x.c).join(',');
V.allBars();
const a2 = V.kline('day', 5).slice(0, 3).map(x => x.c).join(',');
ok(a1 === a2, '历史 K 线可复现');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
